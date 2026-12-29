import { isAbsolute } from 'node:path';
import { DatabaseSync,type SQLInputValue } from 'node:sqlite';

const application=0x4e444c47;
const version=1;
const schema={
  root_anchor:`CREATE TABLE root_anchor (
    workspace TEXT NOT NULL,root TEXT NOT NULL,facts TEXT NOT NULL,accepted INTEGER NOT NULL CHECK(accepted BETWEEN 0 AND 64),
    last_ms INTEGER NOT NULL CHECK(last_ms>=0),PRIMARY KEY(workspace,root)
  ) STRICT`,
  plan:`CREATE TABLE plan (
    workspace TEXT NOT NULL,root TEXT NOT NULL,id TEXT NOT NULL,parent TEXT,agent TEXT NOT NULL,
    depth INTEGER NOT NULL CHECK(depth BETWEEN 0 AND 8),version INTEGER NOT NULL CHECK(version BETWEEN 0 AND 8),
    deadline_ms INTEGER NOT NULL CHECK(deadline_ms>=0),brief TEXT NOT NULL,reads TEXT NOT NULL,
    PRIMARY KEY(workspace,root,id),FOREIGN KEY(workspace,root) REFERENCES root_anchor(workspace,root),
    FOREIGN KEY(workspace,root,parent) REFERENCES plan(workspace,root,id),
    CHECK((depth=0 AND parent IS NULL AND id=root) OR (depth>0 AND parent IS NOT NULL AND id<>root))
  ) STRICT`,
  offer:`CREATE TABLE offer (
    workspace TEXT NOT NULL,root TEXT NOT NULL,id TEXT NOT NULL,recipient TEXT NOT NULL,created_ms INTEGER NOT NULL CHECK(created_ms>=0),
    PRIMARY KEY(workspace,root,id),FOREIGN KEY(workspace,root,id) REFERENCES plan(workspace,root,id)
  ) STRICT`,
  receipt:`CREATE TABLE receipt (
    workspace TEXT NOT NULL,root TEXT NOT NULL,parent TEXT NOT NULL,actor TEXT NOT NULL,key TEXT NOT NULL,
    digest TEXT NOT NULL,child TEXT NOT NULL,parent_version INTEGER NOT NULL CHECK(parent_version BETWEEN 1 AND 8),
    PRIMARY KEY(workspace,root,parent,actor,key),FOREIGN KEY(workspace,root,child) REFERENCES offer(workspace,root,id)
  ) STRICT`,
} as const;

export class DelegationDatabase {
  readonly #db:DatabaseSync;

  constructor(path:string){
    if(typeof path!=='string' || !isAbsolute(path) || path.includes('\0'))throw new TypeError('invalid_database');
    const db=new DatabaseSync(path);
    this.#db=db;
    try{
      db.exec('PRAGMA busy_timeout=3000; PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=ON');
      this.write(()=>{
        const rows=db.prepare('SELECT name,sql FROM main.sqlite_schema').all();
        const app=db.prepare('PRAGMA application_id').get()?.application_id;
        const v=db.prepare('PRAGMA user_version').get()?.user_version;
        if(rows.length===0 && app===0 && v===0){
          for(const sql of Object.values(schema))db.exec(sql);
          db.exec(`PRAGMA application_id=${application}; PRAGMA user_version=${version}`);
          return;
        }
        const exact=new Map(rows.filter(r=>r.sql!==null).map(r=>[r.name,r.sql]));
        if(app!==application || v!==version || exact.size!==Object.keys(schema).length ||
          Object.entries(schema).some(([name,sql])=>exact.get(name)!==sql))throw new Error('unrecognized_database');
      });
      if(db.prepare('PRAGMA journal_mode=WAL').get()?.journal_mode!=='wal')throw new Error('wal_unavailable');
      db.exec('PRAGMA synchronous=FULL');
    }catch(error){db.close();throw error;}
  }

  close():void{this.#db.close();}
  read<T>(fn:()=>T):T{return this.#transaction('BEGIN',fn);}
  write<T>(fn:()=>T):T{return this.#transaction('BEGIN IMMEDIATE',fn);}
  #transaction<T>(mode:'BEGIN'|'BEGIN IMMEDIATE',fn:()=>T):T{
    this.#db.exec(mode);
    try{const value=fn();this.#db.exec('COMMIT');return value;}
    catch(error){if(this.#db.isTransaction)this.#db.exec('ROLLBACK');throw error;}
  }
  get(sql:string,...args:SQLInputValue[]){return this.#db.prepare(sql).get(...args);}
  run(sql:string,...args:SQLInputValue[]){return this.#db.prepare(sql).run(...args).changes;}
}
