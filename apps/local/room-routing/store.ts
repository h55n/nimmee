import { isAbsolute } from 'node:path';
import { DatabaseSync,type SQLInputValue } from 'node:sqlite';

const application=0x4e525445;
const version=1;
const schema={
  route_head:`CREATE TABLE route_head (
    workspace TEXT NOT NULL,room TEXT NOT NULL,message TEXT NOT NULL,v INTEGER NOT NULL CHECK(v>0),
    PRIMARY KEY(workspace,room,message),FOREIGN KEY(workspace,room,message,v)
      REFERENCES route_version(workspace,room,message,v) DEFERRABLE INITIALLY DEFERRED
  ) STRICT`,
  route_version:`CREATE TABLE route_version (
    workspace TEXT NOT NULL,room TEXT NOT NULL,message TEXT NOT NULL,v INTEGER NOT NULL CHECK(v>0),
    evidence TEXT NOT NULL,requester TEXT NOT NULL,policy INTEGER NOT NULL CHECK(policy>=0),
    membership INTEGER NOT NULL CHECK(membership>=0),envelope INTEGER NOT NULL CHECK(envelope>=0),
    routing INTEGER NOT NULL CHECK(routing>=0),decision TEXT NOT NULL,
    PRIMARY KEY(workspace,room,message,v),FOREIGN KEY(workspace,room,message)
      REFERENCES route_head(workspace,room,message) DEFERRABLE INITIALLY DEFERRED
  ) STRICT`,
  receipt:`CREATE TABLE receipt (
    workspace TEXT NOT NULL,room TEXT NOT NULL,message TEXT NOT NULL,actor TEXT NOT NULL,key TEXT NOT NULL,digest TEXT NOT NULL,
    v INTEGER NOT NULL CHECK(v>0),PRIMARY KEY(workspace,room,message,actor,key),FOREIGN KEY(workspace,room,message,v)
      REFERENCES route_version(workspace,room,message,v)
  ) STRICT`,
  decision_no_update:`CREATE TRIGGER decision_no_update BEFORE UPDATE ON route_version
    BEGIN SELECT RAISE(ABORT,'immutable_route'); END`,
  decision_no_delete:`CREATE TRIGGER decision_no_delete BEFORE DELETE ON route_version
    BEGIN SELECT RAISE(ABORT,'immutable_route'); END`,
} as const;

export class RoutingDatabase {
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
        const ver=db.prepare('PRAGMA user_version').get()?.user_version;
        if(rows.length===0 && app===0 && ver===0){
          for(const sql of Object.values(schema))db.exec(sql);
          db.exec(`PRAGMA application_id=${application}; PRAGMA user_version=${version}`);
          return;
        }
        const exact=new Map(rows.filter(r=>r.sql!==null).map(r=>[r.name,r.sql]));
        if(app!==application || ver!==version || exact.size!==Object.keys(schema).length ||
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
    try{const v=fn();this.#db.exec('COMMIT');return v;}
    catch(e){if(this.#db.isTransaction)this.#db.exec('ROLLBACK');throw e;}
  }
  get(sql:string,...args:SQLInputValue[]){
    const stmt=this.#db.prepare(sql);stmt.setReadBigInts(true);return stmt.get(...args);
  }
  run(sql:string,...args:SQLInputValue[]):void{this.#db.prepare(sql).run(...args);}
}
