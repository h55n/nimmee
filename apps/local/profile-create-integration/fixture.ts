import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {AgentProfiles,type Authority,type Confirmation,type Permission} from '../agent-profiles/index.ts';
import type {Profile} from '../agent-profiles/spec.ts';
import {startFixture} from './server.ts';
export const owner:Authority=Object.freeze({workspaceId:'fixture-profile-workspace',subjectId:'fixture-profile-owner',authorizationRevision:1,policyRevision:1});
export const sample:Profile=Object.freeze({name:'Synthetic document helper',job:'Review documents',instructions:'Literal <script>window.syntheticProfileRan=true</script>\r\nनमस्ते 😀',avatar:'leaf',color:'#AACA11',backdrop:'linen',notifications:'off'});
const clock=()=>Date.parse('2026-12-29T00:00:00.000Z');
function sameScope(s:Authority){return s.workspaceId===owner.workspaceId&&s.subjectId===owner.subjectId&&s.authorizationRevision===owner.authorizationRevision&&s.policyRevision===owner.policyRevision;}
export function createFixture(){
  const path=join(mkdtempSync(join(tmpdir(),'nimmee-profile-create-')),'profiles.sqlite'),reviews=new Map<string,string>();
  let visible=true,allowCreate=true,allowRead=true,allowNativeReview=true,confirmations=0;
  function reviewed(proof:Confirmation){return visible&&proof.source===null&&sameScope(proof.destination)&&reviews.get(proof.reviewId)===proof.reviewDigest;}
  const authorize=(scope:Authority,permission:Permission)=>visible&&sameScope(scope)&&(permission==='create'?allowCreate:permission==='read'?allowRead:false);
  const open=()=>new AgentProfiles(path,{clock,authorize,confirmReview:proof=>{confirmations++;return allowNativeReview&&reviewed(proof);}});
  let store:AgentProfiles|null=open();function live(){if(!store)throw new Error('Fixture closed');return store;}function close(){const prior=store;store=null;prior?.close();}
  function evidence(){const reader=new DatabaseSync(path,{readOnly:true});try{const rows=['agent','version','receipt'].map(table=>reader.prepare('SELECT * FROM '+table+' ORDER BY 1,2,3').all());return {counts:rows.map(list=>list.length),digest:createHash('sha256').update(JSON.stringify(rows)).digest('hex')};}finally{reader.close();}}
  return {get store(){return live();},evidence,confirmations:()=>confirmations,close,reopen(){close();store=open();},
    start(port?:number,session?:string){return startFixture({store:live(),scope:owner,currentScope:()=>visible?owner:null,reviewAccepted:reviewed,port,session});},
    approve(host:Awaited<ReturnType<typeof startFixture>>){const proof=host.currentReview();assert.ok(proof&&sameScope(proof.destination)&&proof.source===null&&proof.reviewDigest.length===64);reviews.set(proof.reviewId,proof.reviewDigest);},
    revokeApproval(host:Awaited<ReturnType<typeof startFixture>>){const proof=host.currentReview();if(proof)reviews.delete(proof.reviewId);},
    setVisible(value:boolean){visible=value;},setCreate(value:boolean){allowCreate=value;},setRead(value:boolean){allowRead=value;},setNativeReview(value:boolean){allowNativeReview=value;}
  };
}
