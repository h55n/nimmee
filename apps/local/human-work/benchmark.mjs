import assert from 'node:assert/strict';
import { mkdtempSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { HumanWork } from './index.ts';

const dir=mkdtempSync(join(tmpdir(),'nimmee-human-work-bench-'));
const owner={workspaceId:'fixture-workspace',actorId:'fixture-owner',membershipRevision:'1',policyRevision:'1'};
const worker={...owner,actorId:'fixture-worker'};
const work=new HumanWork(join(dir,'work.sqlite'),{
  currentTask(s,taskId){return {...s,taskId,roomId:'fixture-room',ownerId:owner.actorId,
    requesterId:'fixture-requester',sourceRevision:'1'};},
  currentHuman(s,a,id){return {workspaceId:a.workspaceId,roomId:a.roomId,id,policyRevision:s.policyRevision,
    membershipRevision:'1',principal:'human',active:true,eligible:true};},
  evidence:()=>true,
  clock:()=>Date.parse('2026-12-01T00:00:00.000Z'),
});
const times=[];
try{
  for(let i=0;i<20;i++){
    const taskId='fixture-task-'+i, subject={taskId,generation:1};
    const begin=performance.now();
    work.execute(owner,{taskId,key:'offer',kind:'offer',expected:null,generation:null,assigneeId:worker.actorId,
      label:'Fixture work item',dueAt:'2026-12-01T01:00:00.000Z',evidence:['fixture-evidence']});
    work.execute(worker,{...subject,kind:'accept',expected:1,key:'accept'});
    work.execute(worker,{...subject,kind:'block',expected:2,key:'block',reason:'waiting-input'});
    work.execute(worker,{...subject,kind:'accept',expected:3,key:'resume'});
    work.execute(worker,{...subject,kind:'complete',expected:4,key:'complete',evidence:['fixture-report']});
    const result=work.inspect(owner,taskId);
    times.push(performance.now()-begin);
    assert.equal(result.task.state,'completed');
  }
}finally{work.close();rmSync(dir,{recursive:true,force:true});}
times.sort((a,b)=>a-b);
process.stdout.write(JSON.stringify({engine:process.version,samples:times.length,transitions:5,
  p50Ms:+times[9].toFixed(3),p95Ms:+times[18].toFixed(3)})+'\n');
