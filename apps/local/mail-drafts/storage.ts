import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

export const APPLICATION_ID = 0x4e4d4d35;
const VERSION = 1;
const SCHEMA = `
CREATE TABLE main.mail_fence (
 workspace_id TEXT NOT NULL, host_id TEXT NOT NULL, actor_id TEXT NOT NULL, provider TEXT NOT NULL, account_id TEXT NOT NULL,
 authority_revision INTEGER NOT NULL CHECK(authority_revision BETWEEN 1 AND 2147483647),
 account_revision INTEGER NOT NULL CHECK(account_revision BETWEEN 1 AND 2147483647),
 state TEXT NOT NULL CHECK(state IN ('active','revoked')),
 PRIMARY KEY(workspace_id,host_id,actor_id,provider,account_id)
) STRICT, WITHOUT ROWID;
CREATE TABLE main.mail_draft (
 workspace_id TEXT NOT NULL, host_id TEXT NOT NULL, actor_id TEXT NOT NULL, provider TEXT NOT NULL, account_id TEXT NOT NULL,
 authority_revision INTEGER NOT NULL, account_revision INTEGER NOT NULL, draft_id TEXT NOT NULL,
 revision INTEGER NOT NULL CHECK(revision BETWEEN 1 AND 2147483647),
 content TEXT NOT NULL CHECK(length(CAST(content AS BLOB))<=262144),
 PRIMARY KEY(workspace_id,host_id,actor_id,provider,account_id,authority_revision,account_revision,draft_id),
 FOREIGN KEY(workspace_id,host_id,actor_id,provider,account_id) REFERENCES mail_fence(workspace_id,host_id,actor_id,provider,account_id)
) STRICT, WITHOUT ROWID;
CREATE TABLE main.mail_draft_receipt (
 workspace_id TEXT NOT NULL, host_id TEXT NOT NULL, actor_id TEXT NOT NULL, provider TEXT NOT NULL, account_id TEXT NOT NULL,
 authority_revision INTEGER NOT NULL, account_revision INTEGER NOT NULL, draft_id TEXT NOT NULL,
 operation TEXT NOT NULL CHECK(operation IN ('create','edit')), request_key TEXT NOT NULL,
 digest TEXT NOT NULL CHECK(length(digest)=64),
 revision INTEGER NOT NULL CHECK(revision BETWEEN 1 AND 2147483647),
 PRIMARY KEY(workspace_id,host_id,actor_id,provider,account_id,authority_revision,account_revision,draft_id,operation,request_key),
 FOREIGN KEY(workspace_id,host_id,actor_id,provider,account_id,authority_revision,account_revision,draft_id)
 REFERENCES mail_draft(workspace_id,host_id,actor_id,provider,account_id,authority_revision,account_revision,draft_id)
) STRICT, WITHOUT ROWID;
`;

function refuse(): never { throw new Error('Dedicated private mail draft database required'); }
function inventory(db:DatabaseSync):string {
  const entries=db.prepare(`SELECT type,name,tbl_name,
    CASE WHEN sql IS NULL OR length(sql)<=8192 THEN sql ELSE 'oversize' END AS sql
    FROM main.sqlite_schema ORDER BY type,name LIMIT 16`).all();
  return JSON.stringify(entries);
}
function expected():string {
  const db=new DatabaseSync(':memory:');
  try { db.exec(SCHEMA); return inventory(db); }
  finally { db.close(); }
}
const EXPECTED=expected();
function owned(db:DatabaseSync):void {
  const attached=db.prepare('PRAGMA database_list').all();
  if(attached.length!==1 || attached[0].name!=='main' ||
     db.prepare('PRAGMA main.application_id').get()?.application_id!==APPLICATION_ID ||
     db.prepare('PRAGMA main.user_version').get()?.user_version!==VERSION ||
     inventory(db)!==EXPECTED) refuse();
}
function privateFile(path:string, required:boolean):void {
  const item=lstatSync(path,{throwIfNoEntry:false});
  if (!item) { if(required) refuse(); return; }
  if (!item.isFile() || item.nlink!==1 || item.uid!==process.getuid?.() || (item.mode&0o077)!==0) refuse();
}
function privatePath(path:string):void {
  if(process.platform!=='linux' || typeof path!=='string' || !isAbsolute(path) ||
     path!==resolve(path) || path.length>1024 || path.includes('\u0000')) refuse();
  const parent=dirname(path);
  const d=lstatSync(parent);
  if (!d.isDirectory() || realpathSync(parent)!==parent || d.uid!==process.getuid?.() || (d.mode&0o077)!==0) refuse();
}
function header(path:string):void {
  const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW);
  try {
    const info=fstatSync(fd);
    const bytes=Buffer.alloc(100);
    if (!info.isFile() || info.nlink!==1 || info.uid!==process.getuid?.() || (info.mode&0o077)!==0 ||
       readSync(fd,bytes,0,100,0)!==100 || bytes.subarray(0,16).toString('ascii')!=='SQLite format 3\u0000' ||
       bytes.readUInt32BE(60)!==VERSION || bytes.readUInt32BE(68)!==APPLICATION_ID) refuse();
  } finally {closeSync(fd);}
}
export function transaction<T>(db:DatabaseSync,write:boolean,run:()=>T):T {
  db.exec(write?'BEGIN IMMEDIATE':'BEGIN');
  try {const result=run();db.exec('COMMIT');return result;}
  catch (error) {if(db.isTransaction) db.exec('ROLLBACK');throw error;}
}

export function openDraftDatabase(path:string,mode:'create-new'|'open-existing'):DatabaseSync {
  let db:DatabaseSync|undefined;
  try {
    privatePath(path);
    if(mode==='create-new'){
      for(const suffix of ['-wal','-shm','-journal']) if(lstatSync(path+suffix,{throwIfNoEntry:false})) refuse();
      const fd=openSync(path,'wx',0o600); closeSync(fd);
      db=new DatabaseSync(path);
      transaction(db,true,()=>{
        if(inventory(db!)!=='[]' || db!.prepare('PRAGMA main.application_id').get()?.application_id!==0 ||
          db!.prepare('PRAGMA main.user_version').get()?.user_version!==0) refuse();
        db!.exec(SCHEMA);
        db!.exec('PRAGMA main.application_id='+APPLICATION_ID+'; PRAGMA main.user_version='+VERSION);
        owned(db!);
      });
      db.exec('PRAGMA main.journal_mode=WAL');
    } else if(mode==='open-existing'){
      privateFile(path,true);
      for(const suffix of ['-wal','-shm','-journal']) privateFile(path+suffix,false);
      header(path);
      const uri=pathToFileURL(path);uri.searchParams.set('mode','ro');uri.searchParams.set('immutable','1');
      const immutable=new DatabaseSync(uri,{readOnly:true});
      try{immutable.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF');owned(immutable);}finally{immutable.close();}
      const current=new DatabaseSync(path,{readOnly:true});
      try{current.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF');transaction(current,false,()=>owned(current));}finally{current.close();}
      db=new DatabaseSync(path);
      transaction(db,false,()=>owned(db!));
    } else refuse();
    if(db.prepare('PRAGMA main.journal_mode').get()?.journal_mode!=='wal') refuse();
    db.exec('PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON; PRAGMA trusted_schema=OFF; PRAGMA main.synchronous=FULL');
    return db;
  } catch {
    db?.close();
    return refuse();
  }
}
