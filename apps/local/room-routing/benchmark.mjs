import assert from 'node:assert/strict';
import { mkdtempSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { RoomRouting } from './index.ts';

const dir=mkdtempSync(join(tmpdir(),'nimmee-room-routing-bench-'));
const scope={workspaceId:'fixture-workspace',hostId:'fixture-host',actorId:'fixture-operator',authorizationRevision:'1',policyRevision:'1'};
const roster=Array.from({length:128},(_,i)=>({id:'fixture-agent-'+i,member:true,allowed:true,capable:true,available:true,budgetAllowed:true}));
const hints=roster.map((agent,i)=>({id:agent.id,confidence:999-i}));
const routing=new RoomRouting(join(dir,'route.sqlite'),{accepted(s,roomId,messageId){
  return {...s,roomId,messageId,requesterId:'fixture-requester',messageRevision:'1',membershipRevision:'1',routingRevision:'1',
    mode:'automatic',leadId:roster[0].id,fallbackToLead:true,maxRecipients:8,minimumConfidence:750,mentions:[],roster,hints};
}});
const times=[];
try{
  for(let i=0;i<20;i++){
    const roomId='fixture-room',messageId='fixture-message-'+i;
    const start=performance.now();
    const decision=routing.plan(scope,{roomId,messageId,key:'fixture-key-'+i,expectedRevision:null});
    const snapshot=routing.inspect(scope,roomId,messageId);
    times.push(performance.now()-start);
    assert.equal(decision.decision.ownerId,roster[0].id);
    assert.equal(snapshot.kind,'current');
  }
}finally{routing.close();rmSync(dir,{recursive:true,force:true});}
times.sort((a,b)=>a-b);
process.stdout.write(JSON.stringify({engine:process.version,samples:times.length,candidates:128,
  p50Ms:+times[9].toFixed(3),p95Ms:+times[18].toFixed(3)})+'\n');
