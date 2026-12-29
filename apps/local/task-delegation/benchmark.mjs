import assert from 'node:assert/strict';
import { mkdtempSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { TaskDelegation } from './index.ts';

const dir=mkdtempSync(join(tmpdir(),'nimmee-task-delegation-bench-'));
const actor=id=>({workspaceId:'fixture-workspace',hostId:'fixture-host',actorId:id,authorizationRevision:'auth-1',policyRevision:'policy-1'});
const requirement={operation:'history.read',accountId:'fixture-account',resourceId:'fixture-resource',targetId:'fixture-target'};
const roots=new Map(),chains=new Map(),timings=[];
const broker={
  clock:()=>1_000,
  currentRoot:(_s,id)=>roots.get(id)??null,
  admit(_s,req){
    const facts=roots.get(req.rootId),ancestors=chains.get(req.parentId);
    const agents=[facts.requesterId,...ancestors.map(x=>x.agentId),req.recipientId];
    return {...facts,ancestors,recipientId:req.recipientId,available:true,
      snapshots:req.requestedReads.map(wanted=>({workspaceId:facts.workspaceId,hostId:facts.hostId,
        revision:facts.policyRevision,active:true,allowedScopes:[wanted],
        hops:agents.map((subjectId,i)=>({workspaceId:facts.workspaceId,hostId:facts.hostId,revision:facts.policyRevision,
          subjectId,parentId:agents[i-1]??null,active:true,notBeforeMs:0,expiresAtMs:50_000,
          grants:[{scope:wanted,active:true,notBeforeMs:0,expiresAtMs:50_000,delegateTo:agents[i+1]?[agents[i+1]]:[]}]})),
      })),
    };
  },
  inspect:()=>true,
};
const admission=new TaskDelegation(join(dir,'store.sqlite'),broker);
try{
  for(let i=0;i<20;i++){
    const rootId='fixture-root-'+i;
    roots.set(rootId,{workspaceId:'fixture-workspace',hostId:'fixture-host',rootId,roomId:'fixture-room',
      requesterId:'fixture-user',rootAgentId:'agent-a',policyRevision:'policy-1',deadlineMs:60_000,
      maxDepth:3,maxFanout:2,maxChildren:3,allowedReads:[requirement]});
    chains.set(rootId,[{id:rootId,agentId:'agent-a'}]);
    let parentId=rootId,currentAgent='agent-a';
    const start=performance.now();
    admission.registerRoot(actor(currentAgent),rootId);
    for(const recipientId of ['agent-b','agent-c','agent-d']){
      const child=admission.admit(actor(currentAgent),{rootId,parentId,expectedVersion:0,recipientId,
        key:'fixture-request-'+recipientId,deadlineMs:30_000,brief:'Synthetic benchmark handoff',requestedReads:[requirement]});
      chains.set(child.childId,[...chains.get(parentId),{id:child.childId,agentId:recipientId}]);
      parentId=child.childId;currentAgent=recipientId;
    }
    const view=admission.inspect(actor(currentAgent),rootId,parentId);
    timings.push(performance.now()-start);
    assert.equal(view.depth,3);assert.equal(view.requesterId,'fixture-user');
  }
}finally{admission.close();rmSync(dir,{recursive:true,force:true});}
timings.sort((a,b)=>a-b);
process.stdout.write(JSON.stringify({engine:process.version,samples:timings.length,handoffs:3,
  p50Ms:+timings[9].toFixed(3),p95Ms:+timings[18].toFixed(3)})+'\n');
