import { isAbsolute } from 'node:path';
import { DatabaseSync,type SQLInputValue } from 'node:sqlite';

const application=0x4e4d5256;
const version=1;
const schema={
  note_head:`CREATE TABLE note_head (
    workspace TEXT NOT NULL,agent TEXT NOT NULL,owner TEXT NOT NULL,note TEXT NOT NULL,v INTEGER NOT NULL CHECK(v>0),
    PRIMARY KEY(workspace,agent,owner,note),FOREIGN KEY(workspace,agent,owner,note,v)
      REFERENCES note_revision(workspace,agent,owner,note,v) DEFERRABLE INITIALLY DEFERRED
  ) STRICT`,
  note_revision:`CREATE TABLE note_revision (
    workspace TEXT NOT NULL,agent TEXT NOT NULL,owner TEXT NOT NULL,note TEXT NOT NULL,v INTEGER NOT NULL CHECK(v>0),
    status TEXT NOT NULL CHECK(status IN ('candidate','reviewed','corrected','archived')),
    source TEXT NOT NULL,generation TEXT NOT NULL,sha256 TEXT NOT NULL,bytes INTEGER NOT NULL CHECK(bytes>=0),
    PRIMARY KEY(workspace,agent,owner,note,v),FOREIGN KEY(workspace,agent,owner,note)
      REFERENCES note_head(workspace,agent,owner,note) DEFERRABLE INITIALLY DEFERRED
  ) STRICT`,
  controls:`CREATE TABLE controls (
    workspace TEXT NOT NULL,agent TEXT NOT NULL,owner TEXT NOT NULL,v INTEGER NOT NULL CHECK(v>0),
    recall INTEGER NOT NULL CHECK(recall IN (0,1)),maintenance INTEGER NOT NULL CHECK(maintenance IN (0,1)),
    tools INTEGER NOT NULL CHECK(tools IN (0,1)),logging INTEGER NOT NULL CHECK(logging IN (0,1)),
    PRIMARY KEY(workspace,agent,owner)
  ) STRICT`,
  receipt:`CREATE TABLE receipt (
    workspace TEXT NOT NULL,agent TEXT NOT NULL,owner TEXT NOT NULL,note TEXT NOT NULL,key TEXT NOT NULL,
    digest TEXT NOT NULL,v INTEGER NOT NULL CHECK(v>0),status TEXT NOT NULL,approval TEXT,
    PRIMARY KEY(workspace,agent,owner,note,key),UNIQUE(workspace,agent,owner,approval),
    FOREIGN KEY(workspace,agent,owner,note,v) REFERENCES note_revision(workspace,agent,owner,note,v)
  ) STRICT`,
  revision_no_update:`CREATE TRIGGER revision_no_update BEFORE UPDATE ON note_revision
    BEGIN SELECT RAISE(ABORT,'immutable_review_revision'); END`,
  revision_no_delete:`CREATE TRIGGER revision_no_delete BEFORE DELETE ON note_revision
    BEGIN SELECT RAISE(ABORT,'immutable_review_revision'); END`,
} as const;

export class ReviewDatabase{
  readonly #db:DatabaseSync;
  constructor(path:string){
    if(typeof path!=='string' || !isAbsolute(path) || path.includes('\0'))throw new TypeError('invalid_database');
    this.#db=new DatabaseSync(path);
    const db=this.#db;
    try{
      db.exec('PRAGMA busy_timeout=3000; PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=ON');
      this.write(()=>{
        const rows=db.prepare('SELECT name,sql FROM main.sqlite_schema').all();
        const app=db.prepare('PRAGMA application_id').get()?.application_id;
        const v=db.prepare('PRAGMA user_version').get()?.user_version;
        if(rows.length===0 && app===0 && v===0){
          for(const sql of Object.values(schema))db.exec(sql);
          db.exec(`PRAGMA application_id=${application};PRAGMA user_version=${version}`);
          return;
        }
        const exact=new Map(rows.filter(r=>r.sql!==null).map(r=>[r.name,r.sql]));
        if(app!==application || v!==version || exact.size!==Object.keys(schema).length ||
          Object.entries(schema).some(([name,sql])=>exact.get(name)!==sql))throw new Error('unrecognized_database');
      });
      if(db.prepare('PRAGMA journal_mode=WAL').get()?.journal_mode!=='wal')throw new Error('wal_unavailable');
      db.exec('PRAGMA synchronous=FULL');
    }catch(e){db.close();throw e;}
  }
  close():void{this.#db.close();}
  read<T>(fn:()=>T):T{return this.#run('BEGIN',fn);}
  write<T>(fn:()=>T):T{return this.#run('BEGIN IMMEDIATE',fn);}
  #run<T>(begin:'BEGIN'|'BEGIN IMMEDIATE',fn:()=>T):T{
    this.#db.exec(begin);
    try{const x=fn();this.#db.exec('COMMIT');return x;}
    catch(e){if(this.#db.isTransaction)this.#db.exec('ROLLBACK');throw e;}
  }
  get(sql:string,...args:SQLInputValue[]){return this.#db.prepare(sql).get(...args);}
  run(sql:string,...args:SQLInputValue[]):void{this.#db.prepare(sql).run(...args);}
}
