import {types} from 'node:util';
import type {AgentProfiles,Authority,Snapshot,Preview} from '../agent-profiles/index.ts';
import {id,integer,profile,receipt,type Profile} from '../agent-profiles/spec.ts';
const PAGE_SIZE=8;
export type ProfileVersion=Readonly<{revision:number;profile:Profile;savedAt:string}>;
export type HistoryView=Readonly<{status:'history';pageRevision:number;currentRevision:number;rows:readonly Readonly<{revision:number;savedAt:string}>[];hasNext:boolean}>;
export type RestoreView=Readonly<{status:'review';planRevision:number;current:ProfileVersion;historical:ProfileVersion}>;
export type RestoreResult=Readonly<{status:'restored';newRevision:number;fromRevision:number}>;
export type Failure=Readonly<{status:'unavailable'|'changed'|'not-approved'}>;
export type HostReviewRequest=Readonly<{scope:Authority;agentId:string;historicalRevision:number;expectedRevision:number;digest:string}>;
export type ExistingReviewResolver=(request:HostReviewRequest)=>unknown;
const UNAVAILABLE=Object.freeze({status:'unavailable'} as const),CHANGED=Object.freeze({status:'changed'} as const),NOT_APPROVED=Object.freeze({status:'not-approved'} as const);
function fields(raw:unknown,keys:readonly string[]):Record<string,unknown>{
  if(!raw||typeof raw!=='object'||Array.isArray(raw)||types.isProxy(raw))throw new Error('Invalid profile history input');
  const proto=Object.getPrototypeOf(raw),d=Object.getOwnPropertyDescriptors(raw);
  if((proto!==Object.prototype&&proto!==null)||Reflect.ownKeys(d).length!==keys.length||keys.some(k=>!Object.hasOwn(d,k)||!Object.hasOwn(d[k],'value')||!d[k].enumerable))throw new Error('Invalid profile history input');
  return Object.fromEntries(keys.map(k=>[k,d[k].value]));
}
function auth(raw:Authority):Authority{const o=fields(raw,['workspaceId','subjectId','authorizationRevision','policyRevision']);return Object.freeze({workspaceId:id(o.workspaceId),subjectId:id(o.subjectId),authorizationRevision:integer(o.authorizationRevision,0),policyRevision:integer(o.policyRevision,0)});}
function project(raw:Snapshot,agent:string):ProfileVersion{
  if(raw.id!==agent||typeof raw.savedAt!=='string'||new Date(raw.savedAt).toISOString()!==raw.savedAt)throw new Error('Invalid saved profile version');
  return Object.freeze({revision:integer(raw.revision,1),profile:profile(fields(raw.profile,['name','job','instructions','avatar','color','backdrop','notifications'])),savedAt:raw.savedAt});
}
function same(a:ProfileVersion,b:ProfileVersion):boolean{return JSON.stringify(a)===JSON.stringify(b);}
function sameProfile(a:Profile,b:Profile):boolean{return JSON.stringify(a)===JSON.stringify(b);}
function positive(raw:unknown):number|undefined{return typeof raw==='number'&&Number.isSafeInteger(raw)&&raw>=1?raw:undefined;}
export function bindProfileHistoryRestore(store:AgentProfiles,verifiedScope:Authority,selectedAgentId:string,resolveApproved:ExistingReviewResolver){
  const scope=auth(verifiedScope),agent=id(selectedAgentId);if(typeof resolveApproved!=='function'||types.isProxy(resolveApproved))throw new Error('Invalid trusted review resolver');
  type Page=Readonly<{pageRevision:number;current:ProfileVersion;rows:readonly ProfileVersion[];after:number|null}>;
  type Plan=Readonly<{planRevision:number;current:ProfileVersion;historical:ProfileVersion;preview:Preview}>;
  let connected=true,sequence=0,page:Page|null=null,plan:Plan|null=null;
  function nextSequence(){return integer(sequence+1,1);}
  function current(){return project(store.get(scope,agent),agent);}
  function history(after:number){
    const rows=store.history(scope,agent,after,PAGE_SIZE+1).map(s=>project(s,agent));
    if(rows.length>PAGE_SIZE+1||rows.some((x,i)=>x.revision<=after||i>0&&x.revision<=rows[i-1].revision))throw new Error('Invalid profile history');return rows;
  }
  function exactVersion(revision:number){const found=store.history(scope,agent,revision-1,1);if(found.length!==1||found[0].revision!==revision)throw new Error('Missing historical revision');return project(found[0],agent);}
  function load(after:number,expectedCurrent?:ProfileVersion):HistoryView|Failure{
    if(!connected)return UNAVAILABLE;
    try{
      const before=current(),first=history(after),fresh=history(after),last=current();
      if(!connected||expectedCurrent&&!same(before,expectedCurrent)||!same(before,last)||JSON.stringify(first)!==JSON.stringify(fresh)||fresh.some(x=>x.revision>last.revision))return CHANGED;
      const rows=fresh.slice(0,PAGE_SIZE),hasNext=fresh.length>PAGE_SIZE;if(hasNext&&rows.length!==PAGE_SIZE)return CHANGED;
      const pageRevision=nextSequence(),view=Object.freeze({status:'history' as const,pageRevision,currentRevision:last.revision,rows:Object.freeze(rows.map(x=>Object.freeze({revision:x.revision,savedAt:x.savedAt}))),hasNext});
      sequence=pageRevision;page=Object.freeze({pageRevision,current:last,rows:Object.freeze(rows),after:hasNext?rows.at(-1)!.revision:null});return view;
    }catch{page=null;return UNAVAILABLE;}
  }
  function observeRestore(expected:ProfileVersion,historical:ProfileVersion){
    const before=current(),old=exactVersion(historical.revision);
    if(!same(before,expected)||!same(old,historical)||old.revision>=before.revision)return;
    const request={kind:'edit' as const,id:agent,expected:before.revision,profile:old.profile};
    const preview=store.preview(scope,request),freshOld=exactVersion(old.revision),fresh=current();
    if(!connected||!same(before,fresh)||!same(old,freshOld)||preview.kind!=='edit'||preview.expected!==before.revision||preview.destinationWorkspace!==scope.workspaceId||preview.sourceWorkspace!==null||!sameProfile(preview.profile,old.profile)||!/^[a-f0-9]{64}(?![\s\S])/.test(preview.digest))return;
    return {request,preview,current:fresh,historical:freshOld};
  }
  return Object.freeze({
    read():HistoryView|Failure{page=null;plan=null;return load(0);},
    next(expectedPageRevision:unknown):HistoryView|Failure{
      const old=page;page=null;plan=null;if(!connected)return UNAVAILABLE;
      if(!old||old.after===null||positive(expectedPageRevision)!==old.pageRevision)return CHANGED;
      try{if(!same(current(),old.current))return CHANGED;return load(old.after,old.current);}catch{return UNAVAILABLE;}
    },
    prepare(expectedPageRevision:unknown,historicalRevision:unknown):RestoreView|Failure{
      plan=null;if(!connected)return UNAVAILABLE;const revision=positive(historicalRevision),old=page;
      if(!revision||!old||positive(expectedPageRevision)!==old.pageRevision)return CHANGED;
      const selected=old.rows.find(x=>x.revision===revision);if(!selected||revision>=old.current.revision)return CHANGED;
      try{
        const fresh=observeRestore(old.current,selected);if(!fresh){page=null;return CHANGED;}
        const planRevision=nextSequence();sequence=planRevision;plan=Object.freeze({planRevision,current:fresh.current,historical:fresh.historical,preview:fresh.preview});
        return Object.freeze({status:'review',planRevision,current:fresh.current,historical:fresh.historical});
      }catch{page=null;return UNAVAILABLE;}
    },
    applyApproved(expectedPlanRevision:unknown):RestoreResult|Failure{
      const pending=plan;plan=null;page=null;if(!connected)return UNAVAILABLE;
      if(!pending||positive(expectedPlanRevision)!==pending.planRevision)return CHANGED;
      try{
        const fresh=observeRestore(pending.current,pending.historical);if(!fresh||fresh.preview.digest!==pending.preview.digest)return CHANGED;
        const raw=resolveApproved(Object.freeze({scope,agentId:agent,historicalRevision:fresh.historical.revision,expectedRevision:fresh.current.revision,digest:fresh.preview.digest}));
        if(raw===null||raw===undefined)return NOT_APPROVED;
        const proof=receipt(fields(raw,['key','digest','reviewId']));if(proof.digest!==fresh.preview.digest)return NOT_APPROVED;
        if(!connected)return UNAVAILABLE;
        const result=store.apply(scope,fresh.request,proof),after=current(),original=exactVersion(fresh.historical.revision),last=current();
        const expected=integer(fresh.current.revision+1,2);
        if(!connected||result.id!==agent||result.revision!==expected||after.revision!==expected||!same(after,last)||!same(original,fresh.historical)||!sameProfile(last.profile,fresh.historical.profile))return CHANGED;
        return Object.freeze({status:'restored',newRevision:expected,fromRevision:fresh.historical.revision});
      }catch{return UNAVAILABLE;}
    },
    disconnect(){connected=false;page=null;plan=null;},
  });
}
