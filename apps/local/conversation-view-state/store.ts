import { isAbsolute } from 'node:path';
import { DatabaseSync, type SQLInputValue, type StatementSync } from 'node:sqlite';

const application=0x4e564945;
const version=1;
const schema={
  view_fence:`CREATE TABLE view_fence (
    workspace TEXT NOT NULL,viewer TEXT NOT NULL,conversation TEXT NOT NULL,
    epoch INTEGER NOT NULL CHECK(epoch>=0), visibility INTEGER NOT NULL CHECK(visibility>=0),
    PRIMARY KEY(workspace,viewer,conversation)
  ) STRICT`,
  viewer_pref:`CREATE TABLE viewer_pref (
    workspace TEXT NOT NULL,viewer TEXT NOT NULL,conversation TEXT NOT NULL,v INTEGER NOT NULL CHECK(v>0),
    pinned INTEGER NOT NULL CHECK(pinned IN (0,1)), muted INTEGER NOT NULL CHECK(muted IN (0,1)),
    hidden INTEGER NOT NULL CHECK(hidden IN (0,1)), archived INTEGER NOT NULL CHECK(archived IN (0,1)),
    PRIMARY KEY(workspace,viewer,conversation)
  ) STRICT`,
  marker:`CREATE TABLE marker (
    workspace TEXT NOT NULL,viewer TEXT NOT NULL,conversation TEXT NOT NULL,epoch INTEGER NOT NULL CHECK(epoch>=0),
    visibility INTEGER NOT NULL CHECK(visibility>=0),through_no INTEGER NOT NULL CHECK(through_no>=0),
    manual_version INTEGER NOT NULL CHECK(manual_version>=0),manual_unread INTEGER NOT NULL CHECK(manual_unread IN (0,1)),
    PRIMARY KEY(workspace,viewer,conversation,epoch,visibility)
  ) STRICT`,
  receipt:`CREATE TABLE receipt (
    workspace TEXT NOT NULL,viewer TEXT NOT NULL,conversation TEXT NOT NULL,epoch INTEGER NOT NULL CHECK(epoch>=0),
    visibility INTEGER NOT NULL CHECK(visibility>=0),kind TEXT NOT NULL CHECK(kind IN ('read','manual-unread','preferences')),
    key TEXT NOT NULL,digest TEXT NOT NULL,outcome TEXT NOT NULL,
    PRIMARY KEY(workspace,viewer,conversation,epoch,visibility,kind,key)
  ) STRICT`,
  marker_monotone:`CREATE TRIGGER marker_monotone BEFORE UPDATE ON marker
    WHEN NEW.through_no<OLD.through_no OR NEW.manual_version<OLD.manual_version
    BEGIN SELECT RAISE(ABORT,'regression'); END`,
  fence_monotone:`CREATE TRIGGER fence_monotone BEFORE UPDATE ON view_fence
    WHEN NEW.epoch<OLD.epoch OR (NEW.epoch=OLD.epoch AND NEW.visibility<OLD.visibility)
    BEGIN SELECT RAISE(ABORT,'regression'); END`,
} as const;

export class StateDatabase {
  readonly #db:DatabaseSync;

  constructor(path:string){
    if(typeof path!=='string' || !isAbsolute(path) || path.includes('\0'))throw new TypeError('invalid_database');
    const db=new DatabaseSync(path);
    this.#db=db;
    try{
      db.exec('PRAGMA busy_timeout=3000; PRAGMA trusted_schema=OFF');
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
  #stmt(sql:string):StatementSync{
    const stmt=this.#db.prepare(sql);stmt.setReadBigInts(true);return stmt;
  }
  get(sql:string,...args:SQLInputValue[]){return this.#stmt(sql).get(...args);}
  run(sql:string,...args:SQLInputValue[]):void{this.#stmt(sql).run(...args);}
}
