import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { id,key,MAX_TIME,parseEvent,parsePage,parseScope,RETENTION_MS,revision,time,type Cursor,type HistoryEvent,type HistoryScope,type PageRequest } from './validation.ts';
import { openHistoryDatabase,transaction } from './storage.ts';

export type { Cursor,HistoryEvent,HistoryScope,PageRequest } from './validation.ts';
export { RETENTION_MS } from './validation.ts';
export type HistoryOperation='ingest'|'read';
export interface CurrentAccess {readonly scope:HistoryScope;readonly allowed:boolean;readonly visible:boolean}
export interface CacheLimits {readonly rowsPerScope:number;readonly rowsStore:number;readonly barriers:number}
export interface HostDependencies {
  readonly resolve:(scope:HistoryScope,operation:HistoryOperation)=>CurrentAccess|undefined;
  readonly now?:()=>number;
  readonly limits?:Partial<CacheLimits>;
}
type Denied={status:'denied'};
type Unavailable={status:'unavailable'};
type Invalid={status:'invalid'};
export type IngestResult={status:'stored'|'duplicate'|'stale'|'conflict'|'expired'|'deleted'|'capacity'|'guarded'|'suppressed'}|Denied|Unavailable|Invalid;
export interface HistoryItem {readonly messageId:string;readonly senderId:string;readonly sentAtMs:number;readonly sourceRevision:number;readonly body:string}
export type PageResult={status:'page';items:readonly HistoryItem[];nextCursor:Cursor|null;retentionCutoffMs:number}|
  {status:'stale-cursor'|'suppressed'}|Denied|Unavailable|Invalid;
export type LookupResult={readonly status:'found';readonly item:HistoryItem;readonly retentionCutoffMs:number}|
  {status:'missing'}|Denied|Unavailable|Invalid;
export interface LocalHistoryCache {
  readonly ingest:(scope:unknown,event:unknown)=>IngestResult;
  readonly search:(scope:unknown,page:unknown)=>PageResult;
  readonly lookup:(scope:unknown,messageId:unknown)=>LookupResult;
  readonly maintenance:()=>{status:'ok'}|Unavailable;
  close():void;
}
type Clock={now:number;cutoff:number;globalBlockUntil:number};
const DEFAULT_LIMITS=Object.freeze({rowsPerScope:256,rowsStore:8192,barriers:1024});
const PARTITION='workspace_id=? AND scope_key=?';
const MESSAGE=PARTITION+' AND message_id=?';
const ACCESS_CHANGED=Symbol('access changed');
function caps(options:HostDependencies):CacheLimits{
  const limit={...DEFAULT_LIMITS,...options.limits};
  if(Object.keys(limit).length!==3||!(Object.keys(DEFAULT_LIMITS) as (keyof CacheLimits)[]).every(name=>
    Number.isSafeInteger(limit[name])&&limit[name]>=1&&limit[name]<=DEFAULT_LIMITS[name])||limit.rowsPerScope>limit.rowsStore)
    throw new Error('invalid local cache limit');
  return Object.freeze(limit);
}
function current(deps:HostDependencies,scope:HistoryScope,operation:HistoryOperation):boolean{
  try{
    const result=deps.resolve(scope,operation);
    if(!result||result.allowed!==true||result.visible!==true)return false;
    const actual=parseScope(result.scope);
    return actual!==undefined&&key(actual)===key(scope);
  }catch{return false;}
}
function partition(scope:HistoryScope):[string,string]{return [scope.workspaceId,key(scope)];}
function advance(db:DatabaseSync,now:()=>number):Clock{
  const observed=now();
  const row=db.prepare('SELECT highwater_ms,global_block_until_ms FROM main.telegram_cache_clock WHERE singleton=1').get();
  if(!time(observed)||!row||!time(row.highwater_ms)||typeof row.global_block_until_ms!=='number'||
    !Number.isSafeInteger(row.global_block_until_ms)||row.global_block_until_ms<0||row.global_block_until_ms>MAX_TIME+RETENTION_MS)
    throw new Error('invalid retention clock');
  const effective=Math.max(observed,row.highwater_ms),cutoff=effective-RETENTION_MS;
  const globalBlockUntil=row.global_block_until_ms>effective?row.global_block_until_ms:0;
  if(effective!==row.highwater_ms||globalBlockUntil!==row.global_block_until_ms)
    db.prepare('UPDATE main.telegram_cache_clock SET highwater_ms=?,global_block_until_ms=? WHERE singleton=1').run(effective,globalBlockUntil);
  db.prepare('DELETE FROM main.telegram_history WHERE sent_at_ms<=?').run(cutoff);
  db.prepare('DELETE FROM main.telegram_history_barrier WHERE block_until_ms<=?').run(effective);
  return {now:effective,cutoff,globalBlockUntil};
}
function suppressed(db:DatabaseSync,scope:HistoryScope,clock:Clock):boolean{
  if(clock.globalBlockUntil>clock.now)return true;
  const row=db.prepare('SELECT block_until_ms FROM main.telegram_history_barrier WHERE '+PARTITION).get(...partition(scope));
  if(!row)return false;
  if(typeof row.block_until_ms!=='number'||!Number.isSafeInteger(row.block_until_ms)||row.block_until_ms>MAX_TIME+RETENTION_MS)
    throw new Error('invalid history barrier');
  return row.block_until_ms>clock.now;
}
function isFull(db:DatabaseSync,scope:HistoryScope,limit:CacheLimits):boolean{
  const scopeCount=Number(db.prepare('SELECT count(*) AS n FROM main.telegram_history WHERE '+PARTITION).get(...partition(scope))?.n);
  const total=Number(db.prepare('SELECT count(*) AS n FROM main.telegram_history').get()?.n);
  return scopeCount>=limit.rowsPerScope||total>=limit.rowsStore;
}
function guardUnknownDeletion(db:DatabaseSync,scope:HistoryScope,until:number,limit:CacheLimits):void{
  const existing=db.prepare('SELECT block_until_ms FROM main.telegram_history_barrier WHERE '+PARTITION).get(...partition(scope));
  if(existing){
    db.prepare('UPDATE main.telegram_history_barrier SET block_until_ms=max(block_until_ms,?) WHERE '+PARTITION).run(until,...partition(scope));
  }else if(Number(db.prepare('SELECT count(*) AS n FROM main.telegram_history_barrier').get()?.n)<limit.barriers){
    db.prepare('INSERT INTO main.telegram_history_barrier VALUES (?,?,?)').run(...partition(scope),until);
  }else{
    db.prepare('UPDATE main.telegram_cache_clock SET global_block_until_ms=max(global_block_until_ms,?) WHERE singleton=1').run(until);
  }
}
function apply(db:DatabaseSync,scope:HistoryScope,event:HistoryEvent,clock:Clock,limit:CacheLimits):IngestResult{
  if(event.sentAtMs<=clock.cutoff)return {status:'expired'};
  if(event.sentAtMs>clock.now)return {status:'invalid'};
  if(event.kind==='message'&&suppressed(db,scope,clock))return {status:'suppressed'};
  const params=[...partition(scope),event.messageId];
  const row=db.prepare('SELECT sent_at_ms,source_revision,state,body FROM main.telegram_history WHERE '+MESSAGE).get(...params);
  if(row){
    if(!time(row.sent_at_ms)||!revision(row.source_revision)||(row.state!=='visible'&&row.state!=='deleted')||
      (row.state==='deleted'?row.body!==null:typeof row.body!=='string'))throw new Error('invalid history row');
    if(row.sent_at_ms!==event.sentAtMs)return {status:'conflict'};
    if(event.kind==='delete'){
      if(row.state==='deleted'&&event.sourceRevision<=row.source_revision)return {status:'duplicate'};
      db.prepare("UPDATE main.telegram_history SET source_revision=?,state='deleted',body=NULL WHERE "+MESSAGE)
        .run(Math.max(row.source_revision,event.sourceRevision),...params);
      return {status:'deleted'};
    }
    if(row.state==='deleted')return {status:'deleted'};
    if(event.sourceRevision<row.source_revision)return {status:'stale'};
    if(event.sourceRevision===row.source_revision)return {status:event.body===row.body?'duplicate':'conflict'};
    db.prepare('UPDATE main.telegram_history SET source_revision=?,body=? WHERE '+MESSAGE).run(event.sourceRevision,event.body,...params);
    return {status:'stored'};
  }
  if(isFull(db,scope,limit)){
    if(event.kind==='message')return {status:'capacity'};
    guardUnknownDeletion(db,scope,event.sentAtMs+RETENTION_MS,limit);
    return {status:'guarded'};
  }
  db.prepare('INSERT INTO main.telegram_history VALUES (?,?,?,?,?,?,?)')
    .run(...params,event.sentAtMs,event.sourceRevision,event.kind==='message'?'visible':'deleted',event.kind==='message'?event.body:null);
  return {status:event.kind==='message'?'stored':'deleted'};
}
function fingerprint(scope:HistoryScope,query:string):string{
  return createHash('sha256').update(JSON.stringify({scope,query})).digest('hex');
}
function page(db:DatabaseSync,scope:HistoryScope,input:PageRequest,clock:Clock):PageResult{
  if(suppressed(db,scope,clock))return {status:'suppressed'};
  const mark=fingerprint(scope,input.query);
  const filter=PARTITION+" AND state='visible' AND sent_at_ms>? AND sent_at_ms<=? AND instr(body,?)>0";
  const params=[...partition(scope),clock.cutoff,clock.now,input.query];
  if(input.cursor){
    const c=input.cursor;
    if(c.fingerprint!==mark||!db.prepare('SELECT 1 AS present FROM main.telegram_history WHERE '+filter+' AND sent_at_ms=? AND message_id=?')
      .get(...params,c.sentAtMs,c.messageId))return {status:'stale-cursor'};
  }
  const selection='SELECT message_id,sent_at_ms,source_revision,body FROM main.telegram_history WHERE '+filter;
  const order=' ORDER BY sent_at_ms DESC,message_id DESC LIMIT ?';
  const rows=input.cursor?db.prepare(selection+' AND (sent_at_ms<? OR (sent_at_ms=? AND message_id<?))'+order)
    .all(...params,input.cursor.sentAtMs,input.cursor.sentAtMs,input.cursor.messageId,input.limit+1):
    db.prepare(selection+order).all(...params,input.limit+1);
  const items=rows.slice(0,input.limit).map(row=>{
    if(!id(row.message_id)||!time(row.sent_at_ms)||!revision(row.source_revision)||typeof row.body!=='string')
      throw new Error('invalid stored history');
    return {messageId:row.message_id,senderId:scope.senderId,sentAtMs:row.sent_at_ms,sourceRevision:row.source_revision,body:row.body};
  });
  const last=items.at(-1);
  const nextCursor=rows.length>input.limit&&last?{messageId:last.messageId,sentAtMs:last.sentAtMs,fingerprint:mark}:null;
  return {status:'page',items,nextCursor,retentionCutoffMs:clock.cutoff};
}
function exactItem(db:DatabaseSync,scope:HistoryScope,messageId:string,clock:Clock):LookupResult{
  if(suppressed(db,scope,clock))return {status:'missing'};
  const row=db.prepare('SELECT message_id,sent_at_ms,source_revision,CAST(body AS BLOB) AS body_bytes FROM main.telegram_history WHERE '+MESSAGE+
    " AND state='visible' AND sent_at_ms>? AND sent_at_ms<=?").get(...partition(scope),messageId,clock.cutoff,clock.now);
  if(!row)return {status:'missing'};
  if(row.message_id!==messageId||!(row.body_bytes instanceof Uint8Array)||row.body_bytes.length>4096)
    throw new Error('invalid stored history');
  const bytes=Buffer.from(row.body_bytes),body=bytes.toString('utf8');
  if(!Buffer.from(body,'utf8').equals(bytes))throw new Error('invalid stored history');
  const record=parseEvent({kind:'message',capturedScope:scope,messageId:row.message_id,sentAtMs:row.sent_at_ms,sourceRevision:row.source_revision,body});
  if(!record||record.kind!=='message')throw new Error('invalid stored history');
  return Object.freeze({status:'found',item:Object.freeze({messageId:record.messageId,senderId:scope.senderId,
    sentAtMs:record.sentAtMs,sourceRevision:record.sourceRevision,body:record.body}),retentionCutoffMs:clock.cutoff});
}

export function openTelegramHistoryCache(path:string,mode:'create-new'|'open-existing',deps:HostDependencies):LocalHistoryCache{
  const limits=caps(deps);
  if(typeof deps.resolve!=='function'||(deps.now!==undefined&&typeof deps.now!=='function'))throw new Error('invalid trusted host dependencies');
  const now=deps.now??Date.now;
  const db=openHistoryDatabase(path,mode);
  let closed=false;
  function scoped<T>(scopeInput:unknown,operation:HistoryOperation,run:(scope:HistoryScope,clock:Clock)=>T):T|Denied|Unavailable{
    let scope:HistoryScope|undefined;
    try{scope=parseScope(scopeInput);}catch{return {status:'denied'};}
    if(!scope||!current(deps,scope,operation))return {status:'denied'};
    const verified=scope;
    try{
      const result=transaction(db,true,()=>{
        if(!current(deps,verified,operation))throw ACCESS_CHANGED;
        const clock=advance(db,now);
        const value=run(verified,clock);
        if(!current(deps,verified,operation))throw ACCESS_CHANGED;
        return value;
      });
      return current(deps,verified,operation)?result:{status:'denied'};
    }catch(error){return {status:error===ACCESS_CHANGED?'denied':'unavailable'};}
  }
  return {
    ingest(subject,input){return scoped<IngestResult>(subject,'ingest',(scope,clock)=>{
      const event=parseEvent(input);
      if(!event)return {status:'invalid'};
      if(key(event.capturedScope)!==key(scope))return {status:'denied'};
      return apply(db,scope,event,clock,limits);
    });},
    search(subject,input){return scoped<PageResult>(subject,'read',(scope,clock)=>{
      const requested=parsePage(input);
      return requested?page(db,scope,requested,clock):{status:'invalid'};
    });},
    lookup(subject,messageId){return scoped<LookupResult>(subject,'read',(scope,clock)=>
      id(messageId)?exactItem(db,scope,messageId,clock):{status:'invalid'});},
    maintenance(){
      try{transaction(db,true,()=>{advance(db,now);});return {status:'ok'};}
      catch{return {status:'unavailable'};}
    },
    close(){if(closed)return;closed=true;db.close();},
  };
}
