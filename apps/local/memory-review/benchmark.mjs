import assert from 'node:assert/strict';
import { mkdtempSync,rmSync,writeFileSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { MemoryReview } from './index.ts';

const dir=mkdtempSync(join(tmpdir(),'nimmee-memory-review-bench-'));
const file=join(dir,'fixture.md'),db=join(dir,'review.sqlite'),bytes=64*1024;
const scope={workspaceId:'fixture-workspace',agentId:'fixture-agent',ownerId:'fixture-owner',
  authorizationRevision:'1',policyRevision:'1',audience:'private'};
const noteId='fixture-note',ref={workspaceId:scope.workspaceId,agentId:scope.agentId,ownerId:scope.ownerId,
  authorizationRevision:'1',policyRevision:'1',noteId,sourceId:'fixture-source',generation:'1'};
let approved='';
const durations=[];
try{
  writeFileSync(file,'x'.repeat(bytes));
  const borrowed=await open(file,'r');
  const review=new MemoryReview(db,{allow:()=>true,currentSource:()=>ref,borrow:async()=>({source:ref,handle:borrowed}),
    confirms:(_s,_n,_id,digest)=>digest===approved});
  try{
    await review.apply(scope,{action:'stage',noteId,expected:null,key:'fixture-stage'});
    const candidate={action:'promote',noteId,expected:1,key:'fixture-promote'};
    approved=(await review.preview(scope,candidate)).reviewDigest;
    await review.apply(scope,candidate,{id:'fixture-proof',digest:approved});
    review.setControls(scope,0,{recall:true,maintenance:false,tools:false,logging:false});
    for(let i=0;i<20;i++){
      const start=performance.now();
      const found=await review.recall(scope,noteId);
      durations.push(performance.now()-start);
      assert.equal(found.reference.bytes,bytes);
    }
  }finally{review.close();await borrowed.close();}
}finally{rmSync(dir,{recursive:true,force:true});}
durations.sort((a,b)=>a-b);
process.stdout.write(JSON.stringify({engine:process.version,samples:durations.length,bytes,
  p50Ms:+durations[9].toFixed(3),p95Ms:+durations[18].toFixed(3)})+'\n');
