import assert from 'node:assert/strict';
import { createReadStream, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { BackupPreflight, type Ports, type Preview, type Scope, type StageIdentity } from './index.ts';
import { sha, type Metadata } from './manifest.ts';

const owner:Scope=Object.freeze({workspaceId:'fixture-destination',subjectId:'fixture-owner',authorizationRevision:'3',policyRevision:'9'});
const stageId='fixture-stage',source='fixture-source',bytes=Buffer.from('Synthetic staged review fixture.');
const item:Metadata=Object.freeze({id:'fixture-one',kind:'note',name:'notes/one.txt',version:1,bytes:bytes.length,sha256:sha(bytes)});
const sameScope=(s:Scope)=>s.workspaceId===owner.workspaceId&&s.subjectId===owner.subjectId&&s.authorizationRevision===owner.authorizationRevision&&s.policyRevision===owner.policyRevision;
function fixture(){
  const path=join(mkdtempSync(join(tmpdir(),'nimmee-recheck-cancel-')),'synthetic-object');writeFileSync(path,bytes);
  const manifest=Buffer.from(JSON.stringify({version:1,sourceWorkspaceId:source,objects:[item]}));
  let targetRevision='4',finalStageRead=false,controller:AbortController|undefined,queued=false,opens=0,closed=0;const closures:Promise<void>[]=[];
  const identity=():StageIdentity=>({stageId,generation:'1',sourceWorkspaceId:source,destinationWorkspaceId:owner.workspaceId,subjectId:owner.subjectId,manifestDigest:sha(manifest),protection:'authenticated-decryption'});
  const ports:Ports={
    authorize(s,permission,key){if(!sameScope(s)||key!==stageId)return false;
      if(controller&&finalStageRead&&permission==='inspect-target'&&!queued){const current=controller;queued=true;queueMicrotask(()=>current.abort());}return true;
    },
    async openVerifiedStage(s,key){assert.ok(sameScope(s)&&key===stageId);return {...identity(),manifest,openObject(id,signal){assert.ok(id===item.id);opens++;
      const stream=createReadStream(path,{highWaterMark:5,signal});closures.push(new Promise<void>(resolve=>stream.once('close',()=>{closed++;resolve();})));return stream;
    }};},
    async currentStage(s,key){assert.ok(sameScope(s)&&key===stageId);finalStageRead=true;return identity();},
    async targetInventory(s,keys){assert.ok(sameScope(s));assert.deepEqual(keys,[{id:item.id,kind:item.kind,name:item.name}]);return {workspaceId:owner.workspaceId,revision:targetRevision,objects:[]};},
  };
  return {service:new BackupPreflight(ports),arm(signalController:AbortController){controller=signalController;finalStageRead=false;queued=false;},queued:()=>queued,counts:()=>({opens,closed}),async waitClosed(){await Promise.all(closures);},setRevision(value:string){targetRevision=value;},
    evidence(){const file=statSync(path);return {file:sha(readFileSync(path)),length:file.size,mtime:file.mtimeMs,manifest:sha(manifest),targetRevision};}};
}
test('actual verified recheck rejects cancellation queued at its final completed stage boundary',async()=>{
  const f=fixture(),before=f.evidence(),initial=await f.service.inspect(owner,stageId);assert.deepEqual(initial.counts,{add:1,identical:0,conflict:0});
  const controller=new AbortController();f.arm(controller);let received:Preview|undefined,error:unknown;
  try{received=await f.service.recheck(owner,stageId,initial.reviewDigest,controller.signal);}catch(caught){error=caught;}
  await f.waitClosed();assert.equal(f.queued(),true);assert.equal(controller.signal.aborted,true);assert.deepEqual(f.counts(),{opens:2,closed:2});assert.deepEqual(f.evidence(),before);
  assert.ok(typeof error==='object'&&error!==null&&'name' in error&&error.name==='AbortError',`Cancelled recheck must reject; returned exact prior review ${received?.reviewDigest===initial.reviewDigest}`);
  assert.equal(received,undefined);
});
test('timely exact real disk recheck, pre-cancelled access and changed target review retain their existing behavior',async()=>{
  const f=fixture(),before=f.evidence(),initial=await f.service.inspect(owner,stageId),live=new AbortController();
  assert.deepEqual(await f.service.recheck(owner,stageId,initial.reviewDigest,live.signal),initial);await f.waitClosed();assert.deepEqual(f.counts(),{opens:2,closed:2});assert.deepEqual(f.evidence(),before);
  const cancelled=new AbortController();cancelled.abort();await assert.rejects(f.service.recheck(owner,stageId,initial.reviewDigest,cancelled.signal),{name:'AbortError'});assert.deepEqual(f.counts(),{opens:2,closed:2});
  f.setRevision('5');const changed=f.evidence();await assert.rejects(f.service.recheck(owner,stageId,initial.reviewDigest,live.signal),/preview_changed/);await f.waitClosed();assert.deepEqual(f.counts(),{opens:3,closed:3});assert.deepEqual(f.evidence(),changed);
});
