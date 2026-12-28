import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {AgentProfiles,type Authority,type Confirmation,type Preview,type Permission} from '../agent-profiles/index.ts';
import type {Profile,Request} from '../agent-profiles/spec.ts';
import {bindProfileHistoryRestore,type HostReviewRequest} from './index.ts';
export const owner:Authority=Object.freeze({workspaceId:'fixture-workspace',subjectId:'fixture-owner',authorizationRevision:1,policyRevision:1});
export const other:Authority=Object.freeze({...owner,subjectId:'fixture-other'});
export function versionProfile(n:number):Profile{return Object.freeze({name:'Research helper '+n,job:'Review synthetic documents '+n,instructions:n===2?'Historical <literal> instructions\nFlag unclear evidence.':'Synthetic instructions for revision '+n,avatar:n===2?'leaf':'initials',color:n===2?'#aaca11':'#526b78',backdrop:n===2?'linen':'plain',notifications:n===2?'off':'mentions'});}
type Proof={key:string;digest:string;reviewId:string};
function authorityEqual(a:Authority,b:Authority){return a.workspaceId===b.workspaceId&&a.subjectId===b.subjectId&&a.authorizationRevision===b.authorizationRevision&&a.policyRevision===b.policyRevision;}
export function createProfileHistoryFixture(){
 const file=join(mkdtempSync(join(tmpdir(),'nimmee-profile-history-')),'profiles.sqlite');
 const confirmed=new Map<string,{digest:string;scope:Authority}>(),available=new Map<string,{scope:Authority;agentId:string;historicalRevision:number;expectedRevision:number;proof:Proof;request:Request}>();
 const state={allowed:true,confirmAllowed:true,revokeAfterConfirm:false,policy:1};let selectedAgent='',closed=false,reads=0,nexts=0,prepares=0,applies=0,confirmCalls=0;
 const authorize=(s:Authority,_p:Permission)=>state.allowed&&s.workspaceId===owner.workspaceId&&[owner.subjectId,other.subjectId].includes(s.subjectId)&&s.authorizationRevision===owner.authorizationRevision&&s.policyRevision===state.policy;
 function confirmReview(p:Confirmation){
   confirmCalls++;const a=confirmed.get(p.reviewId),ok=state.confirmAllowed&&!!a&&a.digest===p.reviewDigest&&authorityEqual(a.scope,p.destination)&&p.source===null&&authorize(p.destination,'edit');
   if(ok&&state.revokeAfterConfirm){state.revokeAfterConfirm=false;state.allowed=false;}return ok;
 }
 const make=()=>new AgentProfiles(file,{authorize,confirmReview,clock:()=>Date.parse('2026-12-28T10:00:00.000Z')});let service=make();
 function directProof(preview:Preview,key:string):Proof{const p={key,digest:preview.digest,reviewId:'review-'+key};confirmed.set(p.reviewId,{digest:p.digest,scope:owner});return p;}
 const first:Request={kind:'create',profile:versionProfile(1)};selectedAgent=service.apply(owner,first,directProof(service.preview(owner,first),'seed-1')).id;
 for(let n=2;n<=11;n++){const r:Request={kind:'edit',id:selectedAgent,expected:n-1,profile:versionProfile(n)};assert.equal(service.apply(owner,r,directProof(service.preview(owner,r),'seed-'+n)).revision,n);}
 function resolveReview(r:HostReviewRequest){const a=available.get(r.digest);return a&&authorityEqual(a.scope,r.scope)&&a.agentId===r.agentId&&a.historicalRevision===r.historicalRevision&&a.expectedRevision===r.expectedRevision?a.proof:null;}
 let bound=bindProfileHistoryRestore(service,owner,selectedAgent,resolveReview);
 function approveRestoration(revision:number,independentlyConfirmed=true){
   const now=service.get(owner,selectedAgent),old=service.history(owner,selectedAgent,revision-1,1)[0];
   if(!old||old.revision!==revision||revision>=now.revision)throw new Error('Invalid synthetic review target');
   const request:Request={kind:'edit',id:selectedAgent,expected:now.revision,profile:old.profile},preview=service.preview(owner,request),key=randomUUID(),proof={key,digest:preview.digest,reviewId:'review-'+key};
   if(independentlyConfirmed)confirmed.set(proof.reviewId,{digest:proof.digest,scope:owner});
   const a={scope:owner,agentId:selectedAgent,historicalRevision:revision,expectedRevision:now.revision,proof,request};available.set(proof.digest,a);return {request,proof};
 }
 return {state,get bound(){return bound;},read(){reads++;return bound.read();},next(value:unknown){nexts++;return bound.next(value);},prepare(page:unknown,revision:unknown){prepares++;return bound.prepare(page,revision);},apply(plan:unknown){applies++;return bound.applyApproved(plan);},
   approveRestoration,replayNative(review:ReturnType<typeof approveRestoration>){return service.apply(owner,review.request,review.proof);},
   foreign(scope:Authority){return bindProfileHistoryRestore(service,scope,selectedAgent,resolveReview);},nativeCurrent(){return service.get(owner,selectedAgent);},nativeHistory(){return service.history(owner,selectedAgent,0,64);},
   competingEdit(){const now=service.get(owner,selectedAgent),r:Request={kind:'edit',id:selectedAgent,expected:now.revision,profile:{...now.profile,name:'Competing synthetic edit'}};return service.apply(owner,r,directProof(service.preview(owner,r),'compete-'+randomUUID()));},
   reopen(){if(closed)throw new Error('Fixture closed');bound.disconnect();service.close();service=make();bound=bindProfileHistoryRestore(service,owner,selectedAgent,resolveReview);},
   counts(){const db=new DatabaseSync(file,{readOnly:true});try{return {agents:Number(db.prepare('SELECT count(*) n FROM agent').get()?.n),versions:Number(db.prepare('SELECT count(*) n FROM version').get()?.n),receipts:Number(db.prepare('SELECT count(*) n FROM receipt').get()?.n),reads,nexts,prepares,applies,confirmCalls};}finally{db.close();}},
   close(){if(!closed){bound.disconnect();service.close();closed=true;}},
 };
}
