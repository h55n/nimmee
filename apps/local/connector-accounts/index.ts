import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { digestString,id,key,parseRefresh,parseScope,parseSelect,parseSnapshot,revision,type BrokerSnapshot,type DirectoryScope,type ObservedAccount,type RefreshRequest,type SelectRequest } from './validation.ts';
import { openAccountDatabase,transaction } from './storage.ts';

export type { AccountStatus,ObservedAccount,BrokerSnapshot,DirectoryScope,RefreshRequest,SelectRequest } from './validation.ts';
export type BrokerReply={status:'current';snapshot:BrokerSnapshot}|{status:'denied'}|{status:'unavailable'};
export interface MetadataLimits {readonly directories:number;readonly watermarkScope:number;readonly watermarkStore:number;readonly receiptScope:number;readonly receiptStore:number}
export interface HostDependencies {readonly resolve:(scope:DirectoryScope)=>BrokerReply;readonly limits?:Partial<MetadataLimits>}
type CommonFailure={status:'denied'|'unavailable'|'broker-conflict'|'broker-changed'|'invalid'|'capacity'};
type RefreshRequired={status:'refresh-required';localRevision:number;brokerRevision:number};
export type MutationResult={status:'refreshed'|'selected';revision:number}|{status:'stale';revision:number}|{status:'key-reused'|'not-selectable'}|CommonFailure|RefreshRequired;
export type Choice={state:'selected';accountId:string;accountRevision:number;statusRevision:number}|{state:'single-available';accountId:string}|
  {state:'requires-choice'|'none-connected'|'invalidated'};
export type DisplayResult={status:'snapshot';localRevision:number;brokerRevision:number;accounts:readonly ObservedAccount[];choice:Choice}|CommonFailure|RefreshRequired;
export interface ConnectorAccountMetadata {
  display(scope:unknown):DisplayResult;
  refresh(scope:unknown,command:unknown):MutationResult;
  select(scope:unknown,command:unknown):MutationResult;
  close():void;
}
type Verified={snapshot:BrokerSnapshot;fingerprint:string};
type Capture={status:'current';value:Verified}|CommonFailure;
type Selection={state:'none'|'invalidated'}|{state:'selected';accountId:string;accountRevision:number;statusRevision:number;brokerRevision:number;fingerprint:string};
type Saved={revision:number;value:Verified;selection:Selection};
type Mark={accountRevision:number;statusRevision:number;digest:string;present:number};
const DEFAULT_LIMITS=Object.freeze({directories:512,watermarkScope:256,watermarkStore:8192,receiptScope:2048,receiptStore:32768});
const SCOPE='workspace_id=? AND scope_key=?';
const CHANGED=Symbol('broker changed');

function hash(value:unknown):string{return createHash('sha256').update(JSON.stringify(value)).digest('hex');}
function params(scope:DirectoryScope):[string,string]{return [scope.workspaceId,key(scope)];}
function limitsOf(deps:HostDependencies):MetadataLimits{
  const limits={...DEFAULT_LIMITS,...deps.limits};
  if(Object.keys(limits).length!==5||!(Object.keys(DEFAULT_LIMITS) as (keyof MetadataLimits)[]).every(name=>
    Number.isSafeInteger(limits[name])&&limits[name]>=1&&limits[name]<=DEFAULT_LIMITS[name])||
    limits.watermarkScope>limits.watermarkStore||limits.receiptScope>limits.receiptStore)
    throw new Error('invalid account metadata limits');
  return Object.freeze(limits);
}
function capture(deps:HostDependencies,scope:DirectoryScope):Capture{
  try{
    const reply=deps.resolve(scope);
    if(!reply||typeof reply!=='object')return {status:'unavailable'};
    if(reply.status==='unavailable'||reply.status==='denied'){
      if(Object.keys(reply).length!==1||!Object.hasOwn(reply,'status'))return {status:'broker-conflict'};
      return {status:reply.status};
    }
    if(reply.status!=='current'||Object.keys(reply).length!==2||!Object.hasOwn(reply,'status')||!Object.hasOwn(reply,'snapshot'))return {status:'broker-conflict'};
    const snapshot=parseSnapshot(reply.snapshot);
    if(!snapshot)return {status:'broker-conflict'};
    if(key(snapshot.scope)!==key(scope))return {status:'denied'};
    return {status:'current',value:{snapshot,fingerprint:hash(snapshot)}};
  }catch{return {status:'unavailable'};}
}
function same(a:Verified,b:Capture):boolean{return b.status==='current'&&a.fingerprint===b.value.fingerprint&&a.snapshot.revision===b.value.snapshot.revision;}
function watermarks(db:DatabaseSync,scope:DirectoryScope):Map<string,Mark>{
  const rows=db.prepare('SELECT account_id,account_revision,status_revision,digest,present FROM main.connector_account_watermark WHERE '+SCOPE+' LIMIT 257').all(...params(scope));
  if(rows.length>DEFAULT_LIMITS.watermarkScope)throw new Error('invalid account watermark capacity');
  const marks=new Map<string,Mark>();
  for(const row of rows){
    if(!id(row.account_id)||!revision(row.account_revision)||!revision(row.status_revision)||!digestString(row.digest)||(row.present!==0&&row.present!==1))
      throw new Error('invalid account watermark');
    marks.set(row.account_id,{accountRevision:row.account_revision,statusRevision:row.status_revision,digest:row.digest,present:row.present});
  }
  return marks;
}
function savedFor(db:DatabaseSync,scope:DirectoryScope,marks:Map<string,Mark>):Saved|undefined{
  const row=db.prepare(`SELECT revision,broker_revision,fingerprint,selection_state,selected_id,selected_account_revision,selected_status_revision,selected_broker_revision,selected_fingerprint,
    CASE WHEN length(CAST(accounts AS BLOB))<=65536 THEN CAST(accounts AS BLOB) END AS accounts_bytes
    FROM main.connector_directory WHERE `+SCOPE).get(...params(scope));
  if(!row){if(marks.size!==0)throw new Error('orphaned account watermark');return;}
  const raw=row.accounts_bytes;
  if(!revision(row.revision)||!revision(row.broker_revision)||!digestString(row.fingerprint)||!(raw instanceof Uint8Array)||raw.byteLength===0||raw.byteLength>65536)throw new Error('invalid directory metadata');
  const storedAccounts=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(raw);
  const snapshot=parseSnapshot({scope,revision:row.broker_revision,accounts:JSON.parse(storedAccounts)});
  if(!snapshot||JSON.stringify(snapshot.accounts)!==storedAccounts||hash(snapshot)!==row.fingerprint)throw new Error('invalid stored broker snapshot');
  for(const account of snapshot.accounts){
    const mark=marks.get(account.id);
    if(!mark||mark.present!==1||mark.accountRevision!==account.accountRevision||mark.statusRevision!==account.statusRevision||mark.digest!==hash(account))
      throw new Error('invalid stored snapshot watermark');
  }
  const count=[...marks.values()].filter(mark=>mark.present===1).length;
  if(count!==snapshot.accounts.length)throw new Error('mismatched account watermark visibility');
  let selection:Selection;
  if(row.selection_state==='selected'){
    if(!id(row.selected_id)||!revision(row.selected_account_revision)||!revision(row.selected_status_revision)||
      !revision(row.selected_broker_revision)||!digestString(row.selected_fingerprint))throw new Error('invalid account preference');
    selection={state:'selected',accountId:row.selected_id,accountRevision:row.selected_account_revision,statusRevision:row.selected_status_revision,
      brokerRevision:row.selected_broker_revision,fingerprint:row.selected_fingerprint};
  }else if(row.selection_state==='none'||row.selection_state==='invalidated')selection={state:row.selection_state};
  else throw new Error('invalid selection state');
  return {revision:row.revision,value:{snapshot,fingerprint:row.fingerprint},selection};
}
function compatible(marks:Map<string,Mark>,saved:Saved|undefined,next:Verified):boolean{
  if(saved&&(next.snapshot.revision<saved.value.snapshot.revision||
    (next.snapshot.revision===saved.value.snapshot.revision&&next.fingerprint!==saved.value.fingerprint)))return false;
  for(const account of next.snapshot.accounts){
    const mark=marks.get(account.id);
    if(!mark)continue;
    if(account.accountRevision<mark.accountRevision)return false;
    if(account.accountRevision===mark.accountRevision&&
      (mark.present===0||account.statusRevision<mark.statusRevision||
       (account.statusRevision===mark.statusRevision&&hash(account)!==mark.digest)))return false;
  }
  return true;
}
function required(saved:Saved|undefined,next:Verified):RefreshRequired{
  return {status:'refresh-required',localRevision:saved?.revision??0,brokerRevision:next.snapshot.revision};
}
function synchronized(saved:Saved|undefined,next:Verified):saved is Saved{
  return saved!==undefined&&saved.value.snapshot.revision===next.snapshot.revision&&saved.value.fingerprint===next.fingerprint;
}
function tooManyReceipts(db:DatabaseSync,scope:DirectoryScope,limit:MetadataLimits):boolean{
  return Number(db.prepare('SELECT count(*) AS n FROM main.connector_preference_receipt WHERE '+SCOPE).get(...params(scope))?.n)>=limit.receiptScope||
    Number(db.prepare('SELECT count(*) AS n FROM main.connector_preference_receipt').get()?.n)>=limit.receiptStore;
}
function tooManyMarks(db:DatabaseSync,marks:Map<string,Mark>,next:Verified,limit:MetadataLimits):boolean{
  const added=next.snapshot.accounts.filter(account=>!marks.has(account.id)).length;
  return marks.size+added>limit.watermarkScope||
    Number(db.prepare('SELECT count(*) AS n FROM main.connector_account_watermark').get()?.n)+added>limit.watermarkStore;
}
function replay(db:DatabaseSync,scope:DirectoryScope,op:'refresh'|'select',requestKey:string,digest:string):MutationResult|undefined{
  const row=db.prepare('SELECT digest,result_revision FROM main.connector_preference_receipt WHERE '+SCOPE+' AND operation=? AND request_key=?')
    .get(...params(scope),op,requestKey);
  if(!row)return;
  if(!revision(row.result_revision)||!digestString(row.digest))throw new Error('invalid stored preference receipt');
  if(row.digest!==digest)return {status:'key-reused'};
  return {status:op==='refresh'?'refreshed':'selected',revision:row.result_revision};
}
function record(db:DatabaseSync,scope:DirectoryScope,op:'refresh'|'select',requestKey:string,digest:string,nextRevision:number):void{
  db.prepare('INSERT INTO main.connector_preference_receipt VALUES (?,?,?,?,?,?)').run(...params(scope),op,requestKey,digest,nextRevision);
}
function updateMarks(db:DatabaseSync,scope:DirectoryScope,next:Verified):void{
  db.prepare('UPDATE main.connector_account_watermark SET present=0 WHERE '+SCOPE).run(...params(scope));
  const upsert=db.prepare(`INSERT INTO main.connector_account_watermark VALUES (?,?,?,?,?,?,1)
    ON CONFLICT(workspace_id,scope_key,account_id) DO UPDATE SET account_revision=excluded.account_revision,
    status_revision=excluded.status_revision,digest=excluded.digest,present=1`);
  for(const account of next.snapshot.accounts)upsert.run(...params(scope),account.id,account.accountRevision,account.statusRevision,hash(account));
}
function refresh(db:DatabaseSync,scope:DirectoryScope,next:Verified,request:RefreshRequest,limit:MetadataLimits):MutationResult{
  const marks=watermarks(db,scope),saved=savedFor(db,scope,marks);
  if(!compatible(marks,saved,next))return {status:'broker-conflict'};
  if(request.expectedBrokerRevision!==next.snapshot.revision)return required(saved,next);
  const digest=hash({op:'refresh',scope,request,brokerFingerprint:next.fingerprint});
  const prior=replay(db,scope,'refresh',request.key,digest);
  if(prior)return prior;
  const before=saved?.revision??0;
  if(request.expectedLocalRevision!==before)return {status:'stale',revision:before};
  const rev=before+1;
  if(!revision(rev)||tooManyReceipts(db,scope,limit)||tooManyMarks(db,marks,next,limit))return {status:'capacity'};
  if(!saved){
    if(Number(db.prepare('SELECT count(*) AS n FROM main.connector_directory').get()?.n)>=limit.directories)return {status:'capacity'};
    db.prepare("INSERT INTO main.connector_directory VALUES (?,?,?,?,?,?,'none',NULL,NULL,NULL,NULL,NULL)")
      .run(...params(scope),rev,next.snapshot.revision,next.fingerprint,JSON.stringify(next.snapshot.accounts));
    updateMarks(db,scope,next);
  }else if(saved.value.fingerprint===next.fingerprint){
    const updated=db.prepare('UPDATE main.connector_directory SET revision=? WHERE '+SCOPE+' AND revision=?').run(rev,...params(scope),before);
    if(Number(updated.changes)!==1)throw new Error('directory revision changed');
  }else{
    const invalidated=saved.selection.state==='none'?'none':'invalidated';
    const updated=db.prepare(`UPDATE main.connector_directory SET revision=?,broker_revision=?,fingerprint=?,accounts=?,selection_state=?,
      selected_id=NULL,selected_account_revision=NULL,selected_status_revision=NULL,selected_broker_revision=NULL,selected_fingerprint=NULL WHERE `+SCOPE+' AND revision=?')
      .run(rev,next.snapshot.revision,next.fingerprint,JSON.stringify(next.snapshot.accounts),invalidated,...params(scope),before);
    if(Number(updated.changes)!==1)throw new Error('directory revision changed');
    updateMarks(db,scope,next);
  }
  record(db,scope,'refresh',request.key,digest,rev);
  return {status:'refreshed',revision:rev};
}
function select(db:DatabaseSync,scope:DirectoryScope,next:Verified,request:SelectRequest,limit:MetadataLimits):MutationResult{
  const marks=watermarks(db,scope),saved=savedFor(db,scope,marks);
  if(!compatible(marks,saved,next))return {status:'broker-conflict'};
  if(!synchronized(saved,next)||request.expectedBrokerRevision!==next.snapshot.revision)return required(saved,next);
  const digest=hash({op:'select',scope,request,brokerFingerprint:next.fingerprint});
  const prior=replay(db,scope,'select',request.key,digest);
  if(prior)return prior;
  const account=next.snapshot.accounts.find(a=>a.id===request.accountId);
  if(!account||account.status!=='connected'||account.accountRevision!==request.accountRevision||account.statusRevision!==request.statusRevision)
    return {status:'not-selectable'};
  if(request.expectedLocalRevision!==saved.revision)return {status:'stale',revision:saved.revision};
  const rev=saved.revision+1;
  if(!revision(rev)||tooManyReceipts(db,scope,limit))return {status:'capacity'};
  const updated=db.prepare(`UPDATE main.connector_directory SET revision=?,selection_state='selected',selected_id=?,selected_account_revision=?,
    selected_status_revision=?,selected_broker_revision=?,selected_fingerprint=? WHERE `+SCOPE+' AND revision=?')
    .run(rev,account.id,account.accountRevision,account.statusRevision,next.snapshot.revision,next.fingerprint,...params(scope),saved.revision);
  if(Number(updated.changes)!==1)throw new Error('selection revision changed');
  record(db,scope,'select',request.key,digest,rev);
  return {status:'selected',revision:rev};
}
function display(db:DatabaseSync,scope:DirectoryScope,next:Verified):DisplayResult{
  const marks=watermarks(db,scope),saved=savedFor(db,scope,marks);
  if(!compatible(marks,saved,next))return {status:'broker-conflict'};
  if(!synchronized(saved,next))return required(saved,next);
  const connected=next.snapshot.accounts.filter(account=>account.status==='connected');
  let choice:Choice;
  if(saved.selection.state==='selected'){
    const selection=saved.selection,selected=connected.find(a=>a.id===selection.accountId&&
      a.accountRevision===selection.accountRevision&&a.statusRevision===selection.statusRevision);
    choice=selected&&selection.brokerRevision===next.snapshot.revision&&selection.fingerprint===next.fingerprint?
      {state:'selected',accountId:selected.id,accountRevision:selected.accountRevision,statusRevision:selected.statusRevision}:{state:'invalidated'};
  }else if(saved.selection.state==='invalidated')choice={state:'invalidated'};
  else if(connected.length===1)choice={state:'single-available',accountId:connected[0].id};
  else choice={state:connected.length===0?'none-connected':'requires-choice'};
  return {status:'snapshot',localRevision:saved.revision,brokerRevision:next.snapshot.revision,accounts:next.snapshot.accounts,choice};
}

export function openConnectorAccountMetadata(path:string,mode:'create-new'|'open-existing',deps:HostDependencies):ConnectorAccountMetadata{
  const limits=limitsOf(deps);
  if(typeof deps.resolve!=='function')throw new Error('invalid trusted broker resolver');
  const db=openAccountDatabase(path,mode);
  let closed=false;
  function scoped<T>(subject:unknown,write:boolean,run:(scope:DirectoryScope,value:Verified)=>T):T|CommonFailure{
    let scope:DirectoryScope|undefined;
    try{scope=parseScope(subject);}catch{return {status:'denied'};}
    if(!scope)return {status:'denied'};
    const verified=scope;
    const initial=capture(deps,verified);
    if(initial.status!=='current')return initial;
    const value=initial.value;
    try{
      const result=transaction(db,write,()=>{
        if(!same(value,capture(deps,verified)))throw CHANGED;
        const answer=run(verified,value);
        if(!same(value,capture(deps,verified)))throw CHANGED;
        return answer;
      });
      return same(value,capture(deps,verified))?result:{status:'broker-changed'};
    }catch(error){return {status:error===CHANGED?'broker-changed':'unavailable'};}
  }
  return {
    display(subject){return scoped<DisplayResult>(subject,false,(scope,value)=>display(db,scope,value));},
    refresh(subject,command){return scoped<MutationResult>(subject,true,(scope,value)=>{
      const input=parseRefresh(command);
      return input?refresh(db,scope,value,input,limits):{status:'invalid'};
    });},
    select(subject,command){return scoped<MutationResult>(subject,true,(scope,value)=>{
      const input=parseSelect(command);
      return input?select(db,scope,value,input,limits):{status:'invalid'};
    });},
    close(){if(closed)return;closed=true;db.close();},
  };
}
