import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { TaskDelegation,type Broker } from './index.ts';
import type { Admission,Ancestor,ReadRequirement,Request,Root,Scope } from './spec.ts';

const rootId='fixture-root';
const fakeRead:ReadRequirement={operation:'history.read',accountId:'fixture-account',resourceId:'fixture-resource',targetId:'fixture-target'};
const initial:Root={workspaceId:'fixture-workspace',hostId:'fixture-host',rootId,roomId:'fixture-room',requesterId:'fixture-user',
  rootAgentId:'agent-a',policyRevision:'policy-1',deadlineMs:60_000,maxDepth:4,maxFanout:3,maxChildren:8,allowedReads:[fakeRead]};
function actor(id:string,facts=initial):Scope{
  return {workspaceId:facts.workspaceId,hostId:facts.hostId,actorId:id,authorizationRevision:'auth-1',policyRevision:facts.policyRevision};
}
const a=actor('agent-a');
const ask=(key:string,recipientId:string,parentId=rootId,expectedVersion=0,requestedReads:readonly ReadRequirement[]=[]):Request=>
  ({rootId,parentId,expectedVersion,recipientId,key,deadlineMs:30_000,brief:'Synthetic handoff brief',requestedReads});

function proof(facts:Root,req:Request,ancestors:readonly Ancestor[]):Admission{
  const agents=[facts.requesterId,...ancestors.map(x=>x.agentId),req.recipientId];
  return {
    workspaceId:facts.workspaceId,hostId:facts.hostId,rootId:facts.rootId,roomId:facts.roomId,requesterId:facts.requesterId,
    recipientId:req.recipientId,policyRevision:facts.policyRevision,available:true,ancestors,
    snapshots:req.requestedReads.map(wanted=>({
      workspaceId:facts.workspaceId,hostId:facts.hostId,revision:facts.policyRevision,active:true,allowedScopes:[wanted],
      hops:agents.map((subjectId,i)=>({workspaceId:facts.workspaceId,hostId:facts.hostId,revision:facts.policyRevision,
        subjectId,parentId:agents[i-1]??null,active:true,notBeforeMs:0,expiresAtMs:50_000,
        grants:[{scope:wanted,active:true,notBeforeMs:0,expiresAtMs:50_000,delegateTo:agents[i+1]?[agents[i+1]]:[]}],
      })),
    })),
  };
}

function fixture(overrides:Partial<Root>={}){
  const dir=mkdtempSync(join(tmpdir(),'nimmee-delegation-fixture-')),file=join(dir,'admission.sqlite');
  const state={facts:{...initial,...overrides},now:1_000,allowRoot:true,allowInspect:true,allowAdmit:true,
    transform:(p:Admission)=>p};
  const chains=new Map<string,readonly Ancestor[]>([[rootId,[{id:rootId,agentId:initial.rootAgentId}]]]);
  const broker:Broker={
    clock:()=>state.now,
    currentRoot(s,id){
      return state.allowRoot && id===state.facts.rootId && s.workspaceId===state.facts.workspaceId && s.hostId===state.facts.hostId &&
        s.policyRevision===state.facts.policyRevision && s.authorizationRevision==='auth-1'?state.facts:null;
    },
    admit(_s,req){
      const chain=chains.get(req.parentId);
      return state.allowAdmit && chain?state.transform(proof(state.facts,req,chain)):null;
    },
    inspect:()=>state.allowInspect,
  };
  let service=new TaskDelegation(file,broker);
  const f={file,state,broker,chains,get service(){return service;},
    reopen(){service.close();service=new TaskDelegation(file,broker);},
    admit(s:Scope,req:Request){
      const child=service.admit(s,req),p=chains.get(req.parentId);
      assert.ok(p);chains.set(child.childId,[...p,{id:child.childId,agentId:req.recipientId}]);return child;
    },
    cleanup(){service.close();rmSync(dir,{recursive:true,force:true});},
  };
  return f;
}

function child(file:string,facts:Root,s:Scope,req:Request,p:Admission,mode:'normal'|'precommit'|'postcommit',now=2000){
  const entry=new URL('./index.ts',import.meta.url).href,storage=new URL('./store.ts',import.meta.url).href;
  const script=`
    import {TaskDelegation} from ${JSON.stringify(entry)};
    import {DelegationDatabase} from ${JSON.stringify(storage)};
    const facts=${JSON.stringify(facts)}, scope=${JSON.stringify(s)}, req=${JSON.stringify(req)},
      proof=${JSON.stringify(p)}, mode=${JSON.stringify(mode)};
    const service=new TaskDelegation(process.argv[1],{
      currentRoot:()=>facts, admit:()=>proof, inspect:()=>true, clock:()=>${now},
    });
    if(mode==='precommit'){
      const write=DelegationDatabase.prototype.run;
      DelegationDatabase.prototype.run=function(sql,...args){
        const n=write.call(this,sql,...args);
        if(sql.startsWith('INSERT INTO receipt'))process.exit(67);
        return n;
      }
    }
    process.stdin.once('data',()=>{
      let result;
      try{result=service.admit(scope,req);}catch(e){result={error:e.message};}
      if(mode==='postcommit'&&!result.error)process.exit(68);
      process.stdout.write(JSON.stringify(result),()=>process.exit(0));
    });
  `;
  return new Promise<{code:number|null;data:string;stderr:string}>((resolve,reject)=>{
    const p=spawn(process.execPath,['--input-type=module','-e',script,file],{stdio:['pipe','pipe','pipe'],timeout:10_000});
    let data='',stderr='';
    p.stdout.setEncoding('utf8').on('data',s=>{data+=s;});p.stderr.setEncoding('utf8').on('data',s=>{stderr+=s;});
    p.on('error',reject).on('close',code=>resolve({code,data,stderr}));p.stdin.on('error',reject);p.stdin.end('run');
  });
}

test('uses broker-registered root and keeps original requester through two handoffs and reopen',()=>{
  const f=fixture();
  try{
    assert.throws(()=>f.service.registerRoot(actor('outsider'),rootId),/task_not_found/);
    const r=f.service.registerRoot(a,rootId);
    assert.equal(r.kind,'anchor');
    const first=f.admit(a,ask('first','agent-b',rootId,0,[fakeRead]));
    const second=f.admit(actor('agent-b'),ask('second','agent-c',first.childId,0,[fakeRead]));
    f.reopen();
    const leaf=f.service.inspect(actor('agent-c'),rootId,second.childId);
    assert.equal(leaf.requesterId,initial.requesterId);
    assert.equal(leaf.parentId,first.childId);
    assert.equal(leaf.depth,2);
    assert.equal(leaf.agentId,'agent-c');
    assert.equal(leaf.kind,'offer');
    assert.deepEqual(leaf.requestedReads,[fakeRead]);
    assert.equal(f.service.inspect(actor('agent-b'),rootId,second.childId).id,leaf.id);
    assert.equal(f.service.inspect(actor(initial.requesterId),rootId,second.childId).id,leaf.id);
    assert.equal(f.service.inspect(a,rootId,rootId).version,1);
  }finally{f.cleanup();}
});

test('private offer view rejects other tenants, unrelated agents, and withdrawn visibility',()=>{
  const f=fixture();
  try{
    f.service.registerRoot(a,rootId);
    const one=f.admit(a,ask('first','agent-b'));
    assert.throws(()=>f.service.inspect(actor('agent-c'),rootId,one.childId),/task_not_found/);
    assert.throws(()=>f.service.inspect({...actor('agent-b'),workspaceId:'other-workspace'},rootId,one.childId),/task_not_found/);
    assert.throws(()=>f.service.admit(actor('agent-d'),ask('forged-parent','agent-b')),/task_not_found/);
    f.state.allowInspect=false;
    assert.throws(()=>f.service.inspect(actor('agent-b'),rootId,one.childId),/task_not_found/);
  }finally{f.cleanup();}
});

test('exact merged read-scope checks require full ancestry, precise account, and every edge',()=>{
  const f=fixture();
  try{
    f.service.registerRoot(a,rootId);
    f.state.transform=p=>({...p,snapshots:p.snapshots.map(snapshot=>({...snapshot,hops:snapshot.hops.map((h,i)=>
      i===0?{...h,grants:h.grants.map(g=>({...g,delegateTo:[]}))}:h)}))});
    assert.throws(()=>f.service.admit(a,ask('no-edge','agent-b',rootId,0,[fakeRead])),/blocked_read_requirement/);
    assert.throws(()=>f.service.admit(a,ask('wrong-account','agent-b',rootId,0,[{...fakeRead,accountId:'wrong-account'}])),/blocked_read_requirement/);
    f.state.transform=p=>p;
    const one=f.admit(a,ask('good-edge','agent-b',rootId,0,[fakeRead]));
    f.state.transform=p=>({...p,ancestors:p.ancestors.slice(-1)});
    assert.throws(()=>f.service.admit(actor('agent-b'),ask('omitted-root','agent-c',one.childId,0,[fakeRead])),/admission_not_authorized/);
    f.state.transform=p=>({...p,ancestors:p.ancestors.map((x,i)=>i===0?{...x,id:'forged-stored-parent'}:x)});
    assert.throws(()=>f.service.admit(actor('agent-b'),ask('changed-root-id','agent-c',one.childId,0,[fakeRead])),/admission_not_authorized/);
    f.state.transform=p=>({...p,snapshots:p.snapshots.map(snapshot=>({...snapshot,hops:snapshot.hops.map((h,i)=>
      i===1?{...h,active:false}:h)}))});
    assert.throws(()=>f.service.admit(actor('agent-b'),ask('inactive','agent-c',one.childId,0,[fakeRead])),/blocked_read_requirement/);
  }finally{f.cleanup();}
});

test('downstream cannot reacquire a read requirement omitted by its parent even with permissive broker proof',()=>{
  const f=fixture();
  try{
    f.service.registerRoot(a,rootId);
    const less=f.admit(a,ask('bounded','agent-b'));
    assert.throws(()=>f.service.admit(actor('agent-b'),ask('broaden','agent-c',less.childId,0,[fakeRead])),/blocked_read_requirement/);
    assert.throws(()=>f.service.admit(a,{...ask('forbidden','agent-c',rootId,1),requestedReads:[{...fakeRead,operation:'artifact.send'}]}),/unsupported_requirement/);
    assert.equal(f.service.inspect(actor('agent-b'),rootId,less.childId).version,0);
  }finally{f.cleanup();}
});

test('current scope and anchor facts are revalidated before narrow receipt replay',()=>{
  const f=fixture();
  try{
    f.service.registerRoot(a,rootId);
    const req=ask('first','agent-b'),first=f.admit(a,req);
    f.reopen();
    assert.deepEqual(f.service.admit(a,req),{...first,replay:true});
    assert.throws(()=>f.service.admit(a,{...req,brief:'Changed brief'}),/key_reused/);
    assert.throws(()=>f.service.admit(a,ask('stale','agent-c')),/stale_parent_version/);
    f.state.transform=p=>({...p,available:false});
    assert.deepEqual(f.service.admit(a,req),{...first,replay:true});
    assert.throws(()=>f.service.admit(a,ask('unavailable','agent-c',rootId,1)),/recipient_unavailable/);
    f.state.allowAdmit=false;
    assert.throws(()=>f.service.admit(a,req),/admission_not_authorized/);
    f.state.allowAdmit=true;
    f.state.facts={...f.state.facts,policyRevision:'policy-2'};
    assert.throws(()=>f.service.admit(actor('agent-a',f.state.facts),req),/root_authority_changed/);
  }finally{f.cleanup();}
});

test('cycle, requester mismatches, depth and fan-out restrictions fail closed',()=>{
  const f=fixture({maxDepth:1,maxFanout:1});
  try{
    f.service.registerRoot(a,rootId);
    const parent=f.admit(a,ask('one','agent-b'));
    assert.throws(()=>f.service.admit(actor('agent-b'),ask('ancestor','agent-a',parent.childId)),/delegation_cycle/);
    assert.throws(()=>f.service.admit(actor('agent-b'),ask('deep','agent-c',parent.childId)),/depth_limit/);
    assert.throws(()=>f.service.admit(a,ask('fanout','agent-c',rootId,1)),/fanout_limit/);
    f.state.transform=p=>({...p,requesterId:'wrong-requester'});
    assert.throws(()=>f.service.admit(actor('agent-b'),ask('forged-origin','agent-c',parent.childId)),/admission_not_authorized/);
  }finally{f.cleanup();}
});

test('trusted deadlines do not extend an ancestor and committed clock floor survives restart',()=>{
  const f=fixture();
  try{
    f.service.registerRoot(a,rootId);
    f.state.now=2_000;
    const parent=f.admit(a,{...ask('earlier','agent-b'),deadlineMs:5_000});
    assert.throws(()=>f.service.admit(actor('agent-b'),{...ask('longer','agent-c',parent.childId),deadlineMs:5_001}),/invalid_deadline/);
    f.reopen();f.state.now=1_999;
    assert.throws(()=>f.service.admit(a,ask('regression','agent-c',rootId,1)),/clock_regression/);
    f.state.now=5_000;
    assert.throws(()=>f.service.admit(actor('agent-b'),ask('expired','agent-c',parent.childId)),/plan_expired/);
    assert.throws(()=>f.service.inspect(actor('agent-b'),rootId,parent.childId),/plan_expired/);
    f.state.now=60_000;
    assert.throws(()=>f.service.inspect(a,rootId,rootId),/root_expired/);
  }finally{f.cleanup();}
});

test('independent parents contending for the last root allowance admit only one child',async()=>{
  const f=fixture({maxChildren:3});
  try{
    f.service.registerRoot(a,rootId);
    const b=f.admit(a,ask('one','agent-b')),c=f.admit(a,ask('two','agent-c',rootId,1));
    const r1=ask('under-b','agent-d',b.childId),r2=ask('under-c','agent-e',c.childId);
    const results=await Promise.all([
      child(f.file,f.state.facts,actor('agent-b'),r1,proof(f.state.facts,r1,f.chains.get(b.childId)!),'normal'),
      child(f.file,f.state.facts,actor('agent-c'),r2,proof(f.state.facts,r2,f.chains.get(c.childId)!),'normal'),
    ]);
    for(const r of results)assert.equal(r.code,0,r.stderr);
    const parsed=results.map(r=>JSON.parse(r.data));
    assert.equal(parsed.filter(r=>r.error==='child_budget_exhausted').length,1);
    assert.equal(parsed.filter(r=>r.parentVersion===1).length,1);
  }finally{f.cleanup();}
});

test('abrupt process loss rolls back pending plan, offer, receipt and counters; committed result replays',async()=>{
  const f=fixture({maxChildren:1});
  try{
    f.service.registerRoot(a,rootId);
    const req=ask('crash','agent-b'),p=proof(f.state.facts,req,f.chains.get(rootId)!);
    const before=await child(f.file,f.state.facts,a,req,p,'precommit');
    assert.equal(before.code,67,before.stderr);
    f.reopen();
    assert.equal(f.service.inspect(a,rootId,rootId).version,0);
    const after=await child(f.file,f.state.facts,a,req,p,'postcommit');
    assert.equal(after.code,68,after.stderr);
    f.state.now=2_000;f.reopen();
    const recovered=f.service.admit(a,req);
    assert.equal(recovered.replay,true);
    assert.equal(f.service.inspect(actor('agent-b'),rootId,recovered.childId).requesterId,initial.requesterId);
    assert.equal(f.service.inspect(a,rootId,rootId).version,1);
    assert.throws(()=>f.service.admit(a,ask('new','agent-c',rootId,1)),/child_budget_exhausted/);
  }finally{f.cleanup();}
});

test('foreign schema and namesake marker database are preserved untouched',()=>{
  const dir=mkdtempSync(join(tmpdir(),'nimmee-delegation-foreign-'));
  try{
    for(const [name,app,version] of [['foreign',0,0],['namesake',0x4e444c47,1]] as const){
      const file=join(dir,name+'.sqlite'),db=new DatabaseSync(file);
      db.exec(`PRAGMA application_id=${app};PRAGMA user_version=${version};
        CREATE TABLE sqliteMetadata(note TEXT); INSERT INTO sqliteMetadata VALUES ('fixture-safe');`);
      db.close();
      assert.throws(()=>new TaskDelegation(file,{currentRoot:()=>null,admit:()=>null,inspect:()=>false}),/unrecognized_database/);
      const check=new DatabaseSync(file);
      try{
        assert.equal(check.prepare('SELECT note FROM sqliteMetadata').get()?.note,'fixture-safe');
        assert.equal(check.prepare('PRAGMA application_id').get()?.application_id,app);
        assert.equal(check.prepare('PRAGMA user_version').get()?.user_version,version);
        assert.equal(check.prepare('PRAGMA journal_mode').get()?.journal_mode,'delete');
      }finally{check.close();}
    }
  }finally{rmSync(dir,{recursive:true,force:true});}
});

test('malformed command cannot inject grants, device/provider fields, or change anchor facts',()=>{
  const f=fixture();
  try{
    f.service.registerRoot(a,rootId);
    for(const bad of [{...ask('one','agent-b'),requesterId:'injected'},
      {...ask('one','agent-b'),brief:'a'.repeat(2049)},{...ask('one','agent-b'),recipientId:'bad/recipient'},
      {...ask('one','agent-b'),requestedReads:[fakeRead,fakeRead]}])
      assert.throws(()=>f.service.admit(a,bad),/invalid_|duplicate_requirement/);
    f.state.facts={...f.state.facts,roomId:'another-room'};
    assert.throws(()=>f.service.registerRoot(a,rootId),/root_authority_changed/);
    assert.throws(()=>f.service.inspect(a,rootId,rootId),/root_authority_changed/);
  }finally{f.cleanup();}
});

function storedCounts(file:string):number[]{
  const db=new DatabaseSync(file);
  try{
    return [Number(db.prepare('SELECT count(*) AS n FROM plan').get()?.n),
      Number(db.prepare('SELECT count(*) AS n FROM offer').get()?.n),
      Number(db.prepare('SELECT count(*) AS n FROM receipt').get()?.n)];
  }finally{db.close();}
}

test('authorized exact-root expiry survives a fresh process clock rollback without adding an offer or receipt',async()=>{
  const f=fixture();
  try{
    f.service.registerRoot(a,rootId);
    const req={...ask('deadline','agent-b'),deadlineMs:60_000},p=proof(f.state.facts,req,f.chains.get(rootId)!);
    f.state.now=60_000;
    assert.throws(()=>f.service.admit(a,req),/root_expired/);
    assert.deepEqual(storedCounts(f.file),[1,0,0]);
    const fresh=await child(f.file,f.state.facts,a,req,p,'normal',59_999);
    assert.equal(fresh.code,0,fresh.stderr);
    assert.deepEqual(JSON.parse(fresh.data),{error:'clock_regression'});
    assert.deepEqual(storedCounts(f.file),[1,0,0]);
  }finally{f.cleanup();}
});

test('authorized exact-parent expiry survives a fresh process clock rollback with the parent unchanged',async()=>{
  const f=fixture();
  try{
    f.service.registerRoot(a,rootId);
    const parent=f.admit(a,{...ask('parent','agent-b'),deadlineMs:5_000}),actorB=actor('agent-b');
    const req={...ask('nested-deadline','agent-c',parent.childId),deadlineMs:5_000};
    const p=proof(f.state.facts,req,f.chains.get(parent.childId)!);
    f.state.now=5_000;
    assert.throws(()=>f.service.admit(actorB,req),/plan_expired/);
    assert.deepEqual(storedCounts(f.file),[2,1,1]);
    const fresh=await child(f.file,f.state.facts,actorB,req,p,'normal',4_999);
    assert.equal(fresh.code,0,fresh.stderr);
    assert.deepEqual(JSON.parse(fresh.data),{error:'clock_regression'});
    assert.deepEqual(storedCounts(f.file),[2,1,1]);
  }finally{f.cleanup();}
});

test('receipt-free root expiry confirmation also persists the observation of an existing authorized anchor',()=>{
  const f=fixture();
  try{
    f.service.registerRoot(a,rootId);
    f.state.now=60_000;
    assert.throws(()=>f.service.registerRoot(a,rootId),/root_expired/);
    f.reopen();f.state.now=59_999;
    assert.throws(()=>f.service.admit(a,{...ask('deadline','agent-b'),deadlineMs:60_000}),/clock_regression/);
    assert.deepEqual(storedCounts(f.file),[1,0,0]);
  }finally{f.cleanup();}
});

test('an unrelated actor cannot move the terminal clock floor on someone else’s anchor',()=>{
  const f=fixture();
  try{
    f.service.registerRoot(a,rootId);
    const req={...ask('must-be-owner','agent-b'),deadlineMs:60_000};
    f.state.now=60_000;
    assert.throws(()=>f.service.admit(actor('outsider'),req),/task_not_found/);
    assert.deepEqual(storedCounts(f.file),[1,0,0]);
    f.reopen();f.state.now=59_999;
    assert.equal(f.service.admit(a,req).replay,false);
  }finally{f.cleanup();}
});
