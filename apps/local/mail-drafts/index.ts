import { createHash } from 'node:crypto';
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import { id, parseContent, parseCreate, parseEdit, parseFence, parseSubject, revision, validDraftSubject, MAX_SUBJECT_BYTES, type CreateCommand, type DraftContent, type EditCommand, type Fence, type Subject } from './validation.ts';
import { openDraftDatabase, transaction } from './storage.ts';

export type { AttachmentRef, CreateCommand, DraftContent, EditCommand, Fence, Subject } from './validation.ts';
type Missing = {status:'missing'};
type Invalid = {status:'invalid'};
type Unavailable = {status:'unavailable'};
type Capacity = {status:'capacity'};
export type FenceResult = {status:'updated'|'unchanged'|'stale'|'conflict'} | Invalid | Capacity | Unavailable;
export type WriteResult = {status:'saved';id:string;revision:number} | {status:'stale';revision:number} |
  {status:'key-reused'|'exists'} | Missing | Invalid | Capacity | Unavailable;
export type ReadResult = {status:'found';id:string;revision:number;content:DraftContent} | Missing | Invalid | Unavailable;
export type DraftSummary = {id:string;revision:number;subject:string};
export type ListResult = {status:'listed';items:DraftSummary[]} | Missing | Unavailable;
export interface LocalMailDraftStore {
  readonly control: { syncFence(fence:unknown):FenceResult };
  readonly drafts: {
    create(subject:unknown,command:unknown):WriteResult;
    edit(subject:unknown,command:unknown):WriteResult;
    read(subject:unknown,draftId:unknown):ReadResult;
    list(subject:unknown):ListResult;
  };
  close():void;
}

const SCOPE = 'workspace_id=? AND host_id=? AND actor_id=? AND provider=? AND account_id=?';
const FENCED = SCOPE+' AND authority_revision=? AND account_revision=?';
const DRAFT = FENCED+' AND draft_id=?';
const FENCE_CAP = 4096;
const DRAFT_CAP_SCOPE = 64;
const DRAFT_CAP_STORE = 512;
const RECEIPT_CAP_SCOPE = 2048;
const RECEIPT_CAP_STORE = 32768;

function subjectArgs(subject:Subject):SQLInputValue[]{
  return [subject.workspaceId,subject.hostId,subject.actorId,subject.provider,subject.accountId];
}
function fencedArgs(subject:Subject):SQLInputValue[]{
  return [...subjectArgs(subject),subject.authorityRevision,subject.accountRevision];
}
function authorize(db:DatabaseSync, subject:Subject):boolean {
  return db.prepare('SELECT 1 AS allowed FROM main.mail_fence WHERE '+FENCED+" AND state='active'")
    .get(...fencedArgs(subject))?.allowed===1;
}
function sync(db:DatabaseSync,fence:Fence):FenceResult {
  const args=subjectArgs(fence);
  const current=db.prepare('SELECT authority_revision,account_revision,state FROM main.mail_fence WHERE '+SCOPE).get(...args);
  if(!current) {
    if(Number(db.prepare('SELECT count(*) AS n FROM main.mail_fence').get()?.n)>=FENCE_CAP) return {status:'capacity'};
    db.prepare('INSERT INTO main.mail_fence VALUES (?,?,?,?,?,?,?,?)').run(...fencedArgs(fence),fence.state);
    return {status:'updated'};
  }
  if(!revision(current.authority_revision)||!revision(current.account_revision)) throw new Error('invalid local fence');
  if(fence.authorityRevision<current.authority_revision || fence.accountRevision<current.account_revision) return {status:'stale'};
  if(fence.authorityRevision===current.authority_revision) {
    return {status:fence.accountRevision===current.account_revision && fence.state===current.state?'unchanged':'conflict'};
  }
  const updated=db.prepare('UPDATE main.mail_fence SET authority_revision=?, account_revision=?, state=? WHERE '+SCOPE+' AND authority_revision=?')
    .run(fence.authorityRevision,fence.accountRevision,fence.state,...args,current.authority_revision);
  if(Number(updated.changes)!==1) throw new Error('invalid fence transition');
  return {status:'updated'};
}
function capped(db:DatabaseSync,scope:Subject,table:'mail_draft'|'mail_draft_receipt'):boolean {
  const isDraft=table==='mail_draft';
  const scoped=Number(db.prepare('SELECT count(*) AS n FROM main.'+table+' WHERE '+SCOPE).get(...subjectArgs(scope))?.n);
  const total=Number(db.prepare('SELECT count(*) AS n FROM main.'+table).get()?.n);
  return scoped >= (isDraft?DRAFT_CAP_SCOPE:RECEIPT_CAP_SCOPE) || total >= (isDraft?DRAFT_CAP_STORE:RECEIPT_CAP_STORE);
}
function write(db:DatabaseSync,scope:Subject,cmd:CreateCommand|EditCommand,op:'create'|'edit'):WriteResult{
  const scopeArgs=fencedArgs(scope), routeArgs=[...scopeArgs,cmd.id], receiptArgs=[...routeArgs,op,cmd.key];
  const expected='expectedRevision' in cmd?cmd.expectedRevision:null;
  const payload=JSON.stringify({scope,op,id:cmd.id,expectedRevision:expected,content:cmd.content});
  const digest=createHash('sha256').update(payload).digest('hex');
  const receipt=db.prepare('SELECT digest, revision FROM main.mail_draft_receipt WHERE '+DRAFT+' AND operation=? AND request_key=?').get(...receiptArgs);
  if(receipt){
    if(receipt.digest!==digest) return {status:'key-reused'};
    if(!revision(receipt.revision)) throw new Error('invalid stored receipt');
    return {status:'saved',id:cmd.id,revision:receipt.revision};
  }
  const existing=db.prepare('SELECT revision FROM main.mail_draft WHERE '+DRAFT).get(...routeArgs);
  let next:number;
  if(op==='create'){
    if(existing) return {status:'exists'};
    if(capped(db,scope,'mail_draft')) return {status:'capacity'};
    next=1;
  } else {
    if(!existing) return {status:'missing'};
    if(!revision(existing.revision)) throw new Error('invalid stored revision');
    if(existing.revision!==expected) return {status:'stale',revision:existing.revision};
    if(!revision(existing.revision+1)) return {status:'capacity'};
    next=existing.revision+1;
  }
  if(capped(db,scope,'mail_draft_receipt')) return {status:'capacity'};
  const content=JSON.stringify(cmd.content);
  if(op==='create') db.prepare('INSERT INTO main.mail_draft VALUES (?,?,?,?,?,?,?,?,?,?)').run(...routeArgs,next,content);
  else{
    const result=db.prepare('UPDATE main.mail_draft SET revision=?,content=? WHERE '+DRAFT+' AND revision=?').run(next,content,...routeArgs,expected);
    if(Number(result.changes)!==1) throw new Error('draft update failed');
  }
  db.prepare('INSERT INTO main.mail_draft_receipt VALUES (?,?,?,?,?,?,?,?,?,?,?,?)').run(...receiptArgs,digest,next);
  return {status:'saved',id:cmd.id,revision:next};
}
function read(db:DatabaseSync,scope:Subject,draftId:string):ReadResult{
  const row=db.prepare('SELECT revision,content FROM main.mail_draft WHERE '+DRAFT).get(...fencedArgs(scope),draftId);
  if(!row) return {status:'missing'};
  if(!revision(row.revision)||typeof row.content!=='string') throw new Error('invalid stored draft');
  const content=parseContent(JSON.parse(row.content));
  if(!content || JSON.stringify(content)!==row.content) throw new Error('invalid stored content');
  return {status:'found',id:draftId,revision:row.revision,content};
}

function summaries(db:DatabaseSync,scope:Subject):DraftSummary[]{
  const rows=db.prepare(`SELECT
    CASE WHEN length(CAST(draft_id AS BLOB))<=96 THEN draft_id END AS id,
    revision,
    CASE WHEN length(CAST(content AS BLOB))<=262144 THEN
      CASE WHEN instr(CAST(content AS BLOB),x'00')=0 AND json_valid(content) THEN
        CASE WHEN json_type(content)='object'
          AND (SELECT count(*)=6 AND count(DISTINCT CASE
            WHEN (key IN ('to','cc','bcc','attachments') AND type='array')
              OR (key IN ('subject','body') AND type='text') THEN key END)=6
            FROM json_each(content))
          AND length(CAST(json_extract(content,'$.subject') AS BLOB))<=${MAX_SUBJECT_BYTES}
        THEN CAST(json_extract(content,'$.subject') AS BLOB) END
      END
    END AS subject_bytes
    FROM main.mail_draft WHERE ${FENCED} ORDER BY draft_id COLLATE BINARY LIMIT ?`)
    .all(...fencedArgs(scope),DRAFT_CAP_SCOPE+1);
  if(rows.length>DRAFT_CAP_SCOPE) throw new Error('invalid draft capacity');
  const decoder=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});
  return rows.map(row=>{
    if(!id(row.id)||!revision(row.revision)||!(row.subject_bytes instanceof Uint8Array)||
      row.subject_bytes.byteLength>MAX_SUBJECT_BYTES) throw new Error('invalid stored draft summary');
    const subject=decoder.decode(row.subject_bytes);
    if(!validDraftSubject(subject)) throw new Error('invalid stored draft subject');
    return {id:row.id,revision:row.revision,subject};
  });
}

export function openMailDraftStore(path:string,mode:'create-new'|'open-existing'):LocalMailDraftStore{
  const db=openDraftDatabase(path,mode);
  let closed=false;
  function mutation(subject:unknown,command:unknown,op:'create'|'edit'):WriteResult{
    const scope=parseSubject(subject);
    if(!scope) return {status:'missing'};
    try{return transaction(db,true,()=>{
      if(!authorize(db,scope)) return {status:'missing'};
      const parsed=op==='create'?parseCreate(command):parseEdit(command);
      if(!parsed) return {status:'invalid'};
      return write(db,scope,parsed,op);
    });}catch{return {status:'unavailable'};}
  }
  return {
    control:{
      syncFence(input){
        const fence=parseFence(input);
        if(!fence) return {status:'invalid'};
        try{return transaction(db,true,()=>sync(db,fence));}catch{return {status:'unavailable'};}
      },
    },
    drafts:{
      create(subject,command){return mutation(subject,command,'create');},
      edit(subject,command){return mutation(subject,command,'edit');},
      list(subject){
        let scope:Subject|undefined;
        try{scope=parseSubject(subject);}catch{return {status:'missing'};}
        if(!scope) return {status:'missing'};
        try{
          const result=transaction(db,false,():ListResult=>{
            if(!authorize(db,scope)) return {status:'missing'};
            return {status:'listed',items:summaries(db,scope)};
          });
          if(result.status==='listed'&&!authorize(db,scope)) return {status:'missing'};
          return result;
        }catch{return {status:'unavailable'};}
      },
      read(subject,draftId){
        const scope=parseSubject(subject);
        if(!scope) return {status:'missing'};
        try{return transaction(db,false,()=>{
          if(!authorize(db,scope)) return {status:'missing'};
          if(!id(draftId)) return {status:'invalid'};
          return read(db,scope,draftId);
        });}catch{return {status:'unavailable'};}
      },
    },
    close(){if(closed)return;closed=true;db.close();},
  };
}
