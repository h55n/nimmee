import assert from 'node:assert/strict';
import { createReadStream, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { BackupPreflight } from './index.ts';
import { sha } from './manifest.ts';

const dir=mkdtempSync(join(tmpdir(),'nimmee-preflight-bench-'));
const path=join(dir,'synthetic-object');
const size=4*1024*1024;
const data=Buffer.alloc(size,0x2e);
const item={id:'fixture-object',kind:'artifact',name:'artifacts/fixture.bin',version:1,bytes:size,sha256:sha(data)};
const manifest=Buffer.from(JSON.stringify({version:1,sourceWorkspaceId:'fixture-source',objects:[item]}));
const scope={workspaceId:'fixture-target',subjectId:'fixture-owner',authorizationRevision:'1',policyRevision:'1'};
const identity={stageId:'fixture-stage',generation:'1',sourceWorkspaceId:'fixture-source',destinationWorkspaceId:scope.workspaceId,
  subjectId:scope.subjectId,manifestDigest:sha(manifest),protection:'authenticated-decryption'};
const service=new BackupPreflight({
  authorize:(s,_purpose,id)=>s.workspaceId===scope.workspaceId && s.subjectId===scope.subjectId && id===identity.stageId,
  openVerifiedStage:async()=>({...identity,manifest,openObject(id,signal){
    assert.equal(id,item.id);
    return createReadStream(path,{signal,highWaterMark:64*1024});
  }}),
  currentStage:async()=>identity,
  targetInventory:async()=>({workspaceId:scope.workspaceId,revision:'1',objects:[]}),
});
const timings=[];
try{
  writeFileSync(path,data);
  for(let i=0;i<20;i++){
    const start=performance.now();
    const preview=await service.inspect(scope,identity.stageId);
    timings.push(performance.now()-start);
    assert.equal(preview.objects[0].status,'add');
    assert.equal(preview.objects[0].bytes,size);
  }
}finally{rmSync(dir,{recursive:true,force:true});}
timings.sort((a,b)=>a-b);
process.stdout.write(JSON.stringify({engine:process.version,samples:timings.length,bytes:size,
  p50Ms:+timings[9].toFixed(3),p95Ms:+timings[18].toFixed(3)})+'\n');
