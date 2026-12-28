import { isAbsolute } from 'node:path';
import { DatabaseSync,type SQLInputValue } from 'node:sqlite';

const application=0x4e48574b;
const version=1;
const schema={
  task_head:`CREATE TABLE task_head (
    workspace TEXT NOT NULL,task TEXT NOT NULL,anchor TEXT NOT NULL,v INTEGER NOT NULL CHECK(v>0),
    PRIMARY KEY(workspace,task),FOREIGN KEY(workspace,task,v)
      REFERENCES task_version(workspace,task,v) DEFERRABLE INITIALLY DEFERRED
  ) STRICT`,
  task_version:`CREATE TABLE task_version (
    workspace TEXT NOT NULL,task TEXT NOT NULL,v INTEGER NOT NULL CHECK(v>0),snapshot TEXT NOT NULL,
    PRIMARY KEY(workspace,task,v),FOREIGN KEY(workspace,task)
      REFERENCES task_head(workspace,task) DEFERRABLE INITIALLY DEFERRED
  ) STRICT`,
  receipt:`CREATE TABLE receipt (
    workspace TEXT NOT NULL,task TEXT NOT NULL,actor TEXT NOT NULL,key TEXT NOT NULL,digest TEXT NOT NULL,
    v INTEGER NOT NULL CHECK(v>0),PRIMARY KEY(workspace,task,actor,key),FOREIGN KEY(workspace,task,v)
      REFERENCES task_version(workspace,task,v)
  ) STRICT`,
  history_no_update:`CREATE TRIGGER history_no_update BEFORE UPDATE ON task_version
    BEGIN SELECT RAISE(ABORT,'immutable_assignment'); END`,
  history_no_delete:`CREATE TRIGGER history_no_delete BEFORE DELETE ON task_version
    BEGIN SELECT RAISE(ABORT,'immutable_assignment'); END`,
} as const;

export class WorkDatabase{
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
