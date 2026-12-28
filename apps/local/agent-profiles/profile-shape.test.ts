import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { AgentProfiles, type Authority, type Confirmation, type Preview } from './index.ts';
import type { Profile } from './spec.ts';

const actor:Authority=Object.freeze({workspaceId:'fixture-profile-workspace',subjectId:'fixture-profile-owner',authorizationRevision:1,policyRevision:1});
const original:Profile=Object.freeze({name:'Research helper',job:'Review documents',instructions:'Synthetic local instructions.\r\nRetain line endings.',avatar:'leaf',color:'#AACA11',backdrop:'linen',notifications:'all'});
const clock=()=>Date.parse('2026-12-28T12:00:00.000Z');
const sameScope=(value:Authority)=>value.workspaceId===actor.workspaceId&&value.subjectId===actor.subjectId&&value.authorizationRevision===actor.authorizationRevision&&value.policyRevision===actor.policyRevision;
function rows(path:string){const reader=new DatabaseSync(path,{readOnly:true});try{
  const records=['agent','version','receipt'].map(table=>reader.prepare('SELECT * FROM '+table+' ORDER BY 1,2,3').all());
  return {counts:records.map(list=>list.length),digest:createHash('sha256').update(JSON.stringify(records)).digest('hex')};
}finally{reader.close();}}
function fixture(){
  const path=join(mkdtempSync(join(tmpdir(),'nimmee-profile-shape-')),'profiles.sqlite'),reviews=new Map<string,string>();let authorizationChecks=0,reviewChecks=0;
  const make=()=>new AgentProfiles(path,{clock,authorize:s=>{authorizationChecks++;return sameScope(s);},confirmReview:(proof:Confirmation)=>{reviewChecks++;return proof.source===null&&sameScope(proof.destination)&&reviews.get(proof.reviewId)===proof.reviewDigest;}});
  let service=make();return {get service(){return service;},evidence:()=>rows(path),checks:()=>[authorizationChecks,reviewChecks],
    reset(){authorizationChecks=0;reviewChecks=0;},proof(preview:Preview,key:string){const reviewId='review-'+key;reviews.set(reviewId,preview.digest);return {key,digest:preview.digest,reviewId};},
    reopen(){service.close();service=make();},close(){service.close();}};
}

test('computed color cannot change between validation and reviewed preview; no profile is created',()=>{
  const f=fixture();try{
    const before=f.evidence();let reads=0;
    const computed={...original};Object.defineProperty(computed,'color',{enumerable:true,get(){reads++;return reads<=2?'#AACA11':'#DDBB22';}});
    let outcome='accepted',changed=false;f.reset();
    try{const proposed=f.service.preview(actor,{kind:'create',profile:computed});changed=proposed.profile.color!==original.color.toLowerCase();}catch(error){outcome=error instanceof Error?error.message:'unexpected-error';}
    assert.equal(outcome,'invalid_fields',`Computed profile field must be rejected; reads ${reads}, returned color changed ${changed}`);
    assert.equal(reads,0);assert.deepEqual(f.checks(),[0,0]);assert.deepEqual(f.evidence(),before);assert.deepEqual(before.counts,[0,0,0]);
    f.reopen();assert.deepEqual(f.evidence(),before);
  }finally{f.close();}
});

const cases:readonly (readonly [string,string,(p:Profile,touch:()=>void)=>unknown])[]=[
  ['computed equivalent name','invalid_fields',(p,touch)=>{const value={...p};Object.defineProperty(value,'name',{enumerable:true,get(){touch();return p.name;}});return value;}],
  ['non-enumerable equivalent field','invalid_fields',p=>{const value={...p};Object.defineProperty(value,'notifications',{value:p.notifications,enumerable:false});return value;}],
  ['equivalent proxy wrapper','invalid_object',p=>new Proxy({...p},{})],
];
for(const [name,expectedFailure,malformed] of cases)test('malformed profile edit does not consume the separately reviewed revision or receipt: '+name,()=>{
  const f=fixture();try{
    const create={kind:'create',profile:original};const initial=f.service.preview(actor,create);assert.equal(initial.profile.color,'#aaca11');
    const seed=f.service.apply(actor,create,f.proof(initial,'initial'));assert.equal(seed.revision,1);
    const next:Profile=Object.freeze(Object.assign(Object.create(null),{...original,name:'Revised synthetic helper',color:'#DDBB22'}) as Profile);
    const edit=Object.freeze({kind:'edit',id:seed.id,expected:1,profile:next});const preview=f.service.preview(actor,edit);assert.equal(preview.profile.color,'#ddbb22');
    const proof=f.proof(preview,'edit'),before=f.evidence();assert.deepEqual(before.counts,[1,1,1]);let touches=0,outcome='saved';
    const bad={...edit,profile:malformed(next,()=>{touches++;})};f.reset();
    try{f.service.apply(actor,bad,proof);}catch(error){outcome=error instanceof Error?error.message:'unexpected-error';}
    const checks=f.checks(),observed=f.service.get(actor,seed.id);
    assert.equal(outcome,expectedFailure,`Malformed equivalent input must be rejected; observed profile revision ${observed.revision}`);
    assert.equal(touches,0);assert.deepEqual(checks,[0,0]);assert.equal(observed.revision,1);assert.ok(JSON.stringify(observed.profile)===JSON.stringify(initial.profile));assert.deepEqual(f.evidence(),before);
    f.reopen();assert.deepEqual(f.evidence(),before);assert.equal(f.service.get(actor,seed.id).revision,1);
    f.reset();const committed=f.service.apply(actor,edit,proof);assert.equal(committed.revision,2);assert.equal(committed.replay,false);assert.ok(committed.id===seed.id);
    assert.deepEqual(f.service.apply(actor,edit,proof),{...committed,replay:true});assert.equal(f.checks()[1],1);const after=f.evidence();assert.deepEqual(after.counts,[1,2,2]);
    f.reopen();assert.deepEqual(f.evidence(),after);assert.deepEqual(f.service.apply(actor,edit,proof),{...committed,replay:true});const history=f.service.history(actor,seed.id);
    assert.deepEqual(history.map(item=>item.revision),[1,2]);assert.ok(JSON.stringify(history[0].profile)===JSON.stringify(initial.profile)&&JSON.stringify(history[1].profile)===JSON.stringify(preview.profile));assert.ok(f.service.get(actor,seed.id).profile.instructions===original.instructions);assert.deepEqual(f.evidence(),after);
  }finally{f.close();}
});
