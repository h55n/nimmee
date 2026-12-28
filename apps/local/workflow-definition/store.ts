import { isAbsolute } from 'node:path';
import { DatabaseSync,type SQLInputValue } from 'node:sqlite';

const application=0x4e574647;
const version=1;
const schema={
  workflow_head:`CREATE TABLE workflow_head (
    workspace TEXT NOT NULL,workflow TEXT NOT NULL,owner TEXT NOT NULL,revision INTEGER NOT NULL CHECK(revision>0),
    PRIMARY KEY(workspace,workflow),FOREIGN KEY(workspace,workflow,revision)
      REFERENCES workflow_version(workspace,workflow,revision) DEFERRABLE INITIALLY DEFERRED
  ) STRICT`,
  workflow_version:`CREATE TABLE workflow_version (
    workspace TEXT NOT NULL,workflow TEXT NOT NULL,revision INTEGER NOT NULL CHECK(revision>0),
    graph TEXT NOT NULL,digest TEXT NOT NULL,kind TEXT NOT NULL CHECK(kind IN ('create','edit','undo')),
    from_revision INTEGER,CHECK((kind='undo' AND from_revision IS NOT NULL AND from_revision>0 AND from_revision<revision) OR
      (kind<>'undo' AND from_revision IS NULL)),PRIMARY KEY(workspace,workflow,revision),
    FOREIGN KEY(workspace,workflow) REFERENCES workflow_head(workspace,workflow) DEFERRABLE INITIALLY DEFERRED,
    FOREIGN KEY(workspace,workflow,from_revision) REFERENCES workflow_version(workspace,workflow,revision)
  ) STRICT`,
  receipt:`CREATE TABLE receipt (
    workspace TEXT NOT NULL,workflow TEXT NOT NULL,owner TEXT NOT NULL,key TEXT NOT NULL,
    digest TEXT NOT NULL,review_id TEXT NOT NULL,revision INTEGER NOT NULL CHECK(revision>0),
    PRIMARY KEY(workspace,workflow,owner,key),UNIQUE(workspace,owner,review_id),
    FOREIGN KEY(workspace,workflow,revision) REFERENCES workflow_version(workspace,workflow,revision)
  ) STRICT`,
  version_no_update:`CREATE TRIGGER version_no_update BEFORE UPDATE ON workflow_version
    BEGIN SELECT RAISE(ABORT,'immutable_workflow_version'); END`,
  version_no_delete:`CREATE TRIGGER version_no_delete BEFORE DELETE ON workflow_version
    BEGIN SELECT RAISE(ABORT,'immutable_workflow_version'); END`,
  receipt_no_update:`CREATE TRIGGER receipt_no_update BEFORE UPDATE ON receipt
    BEGIN SELECT RAISE(ABORT,'immutable_workflow_receipt'); END`,
  receipt_no_delete:`CREATE TRIGGER receipt_no_delete BEFORE DELETE ON receipt
    BEGIN SELECT RAISE(ABORT,'immutable_workflow_receipt'); END`,
} as const;

export class WorkflowDatabase{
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
        const existing=new Map(rows.filter(r=>r.sql!==null).map(r=>[r.name,r.sql]));
        if(app!==application || v!==version || existing.size!==Object.keys(schema).length ||
          Object.entries(schema).some(([name,sql])=>existing.get(name)!==sql))throw new Error('unrecognized_database');
      });
      if(db.prepare('PRAGMA journal_mode=WAL').get()?.journal_mode!=='wal')throw new Error('wal_unavailable');
      db.exec('PRAGMA synchronous=FULL');
    }catch(e){db.close();throw e;}
  }
  close():void{this.#db.close();}
  read<T>(f:()=>T):T{return this.#run('BEGIN',f);}
  write<T>(f:()=>T):T{return this.#run('BEGIN IMMEDIATE',f);}
  #run<T>(mode:'BEGIN'|'BEGIN IMMEDIATE',f:()=>T):T{
    this.#db.exec(mode);
    try{const result=f();this.#db.exec('COMMIT');return result;}
    catch(e){if(this.#db.isTransaction)this.#db.exec('ROLLBACK');throw e;}
  }
  get(sql:string,...args:SQLInputValue[]){return this.#db.prepare(sql).get(...args);}
  all(sql:string,...args:SQLInputValue[]){return this.#db.prepare(sql).all(...args);}
  run(sql:string,...args:SQLInputValue[]):void{this.#db.prepare(sql).run(...args);}
}
