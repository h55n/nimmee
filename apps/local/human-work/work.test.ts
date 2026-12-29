import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { HumanWork,type Broker } from './index.ts';
import type { Command,Scope } from './spec.ts';

const owner:Scope={workspaceId:'fixture-workspace',actorId:'fixture-owner',membershipRevision:'1',policyRevision:'3'};
const worker={...owner,actorId:'fixture-assignee'},other={...owner,actorId:'second-assignee'};
const taskId='fixture-task',roomId='fixture-room',requesterId='original-fixture-requester';
const anchor={workspaceId:owner.workspaceId,roomId,taskId,ownerId:owner.actorId,requesterId,policyRevision:'3',sourceRevision:'1'};
const now=Date.parse('2026-12-01T00:00:00.000Z'),dueAt='2026-12-01T01:00:00.000Z';
const first=(key='offer'):Command=>({kind:'offer',taskId,key,expected:null,generation:null,assigneeId:worker.actorId,
  label:'Synthetic work description',dueAt,evidence:['fixture-assignment-ref']});
const accept=(expected=1,generation=1,key='accept'):Command=>({kind:'accept',taskId,key,expected,generation});
const reassign=(expected=2,generation=1,assigneeId=other.actorId,key='reassign'):Command=>({
  kind:'reassign',taskId,key,expected,generation,assigneeId,dueAt:'2026-12-01T03:00:00.000Z',evidence:[],
});
function fixture(){
  const dir=mkdtempSync(join(tmpdir(),'nimmee-human-work-fixture-')),file=join(dir,'work.sqlite');
  const state={anchor:{...anchor},now,denyEvidence:false,allowed:true,workerMember:'1',otherMember:'1',
    workerEligible:true,otherEligible:true,workerPrincipal:'human' as 'human'|'agent'};
  const membership=(actorId:string)=>actorId===worker.actorId?state.workerMember:actorId===other.actorId?state.otherMember:'1';
  const broker:Broker={
    currentTask(s,id){
      if(!state.allowed || id!==taskId || s.workspaceId!==state.anchor.workspaceId || s.policyRevision!==state.anchor.policyRevision ||
        s.membershipRevision!==membership(s.actorId))return null;
      return {...state.anchor,actorId:s.actorId,membershipRevision:s.membershipRevision};
    },
    currentHuman(_scope,a,id){
      if(id!==worker.actorId && id!==other.actorId)return null;
      return {workspaceId:a.workspaceId,roomId:a.roomId,id,membershipRevision:membership(id),policyRevision:a.policyRevision,
        principal:id===worker.actorId?state.workerPrincipal:'human',active:true,
        eligible:id===worker.actorId?state.workerEligible:state.otherEligible} as ReturnType<Broker['currentHuman']>;
    },
    evidence:(_scope,_a,_target,refs)=>!state.denyEvidence && refs.every(v=>v==='fixture-assignment-ref' || v==='fixture-completion-ref'),
    clock:()=>state.now,
  };
  let service=new HumanWork(file,broker);
  return {file,state,broker,get service(){return service;},
    reopen(){service.close();service=new HumanWork(file,broker);},
    cleanup(){service.close();rmSync(dir,{recursive:true,force:true});}};
}

function child(file:string,s:Scope,req:Command,mode:'normal'|'precommit'|'postcommit'){
  const entry=new URL('./index.ts',import.meta.url).href,storage=new URL('./store.ts',import.meta.url).href;
  const script=`
    import {HumanWork} from ${JSON.stringify(entry)};
    import {WorkDatabase} from ${JSON.stringify(storage)};
    const current=${JSON.stringify(anchor)}, scope=${JSON.stringify(s)}, req=${JSON.stringify(req)}, mode=${JSON.stringify(mode)};
    const service=new HumanWork(process.argv[1],{
      currentTask:s=>({...current,actorId:s.actorId,membershipRevision:s.membershipRevision}),
      currentHuman:(_s,a,id)=>({workspaceId:a.workspaceId,roomId:a.roomId,id,policyRevision:a.policyRevision,membershipRevision:'1',
        principal:'human',active:true,eligible:true}),evidence:()=>true,clock:()=>${now},
    });
    if(mode==='precommit'){
      const run=WorkDatabase.prototype.run;
      WorkDatabase.prototype.run=function(sql,...args){
        run.call(this,sql,...args);
        if(sql.startsWith('INSERT INTO receipt'))process.exit(67);
      }
    }
    process.stdin.once('data',()=>{
      let result;
      try{result=service.execute(scope,req);}catch(e){result={error:e.message};}
      if(mode==='postcommit'&&!result.error)process.exit(68);
      process.stdout.write(JSON.stringify(result),()=>process.exit(0));
    });
  `;
  return new Promise<{code:number|null;data:string;stderr:string}>((resolve,reject)=>{
    const p=spawn(process.execPath,['--input-type=module','-e',script,file],{stdio:['pipe','pipe','pipe'],timeout:10_000});
    let data='',stderr='';
    p.stdout.setEncoding('utf8').on('data',r=>{data+=r;});p.stderr.setEncoding('utf8').on('data',r=>{stderr+=r;});
    p.on('error',reject).on('close',code=>resolve({code,data,stderr}));p.stdin.on('error',reject);p.stdin.end('work');
  });
}

function counts(file:string):number[]{
  const db=new DatabaseSync(file);
  try{return [Number(db.prepare('SELECT count(*) AS n FROM task_head').get()?.n),
    Number(db.prepare('SELECT count(*) AS n FROM task_version').get()?.n),
    Number(db.prepare('SELECT count(*) AS n FROM receipt').get()?.n)];}finally{db.close();}
}

test('owner offer, acceptance, blocker, resume and completion are durable human reports',()=>{
  const f=fixture();
  try{
    assert.deepEqual(f.service.execute(owner,first()),{revision:1,generation:1,state:'offered',replay:false});
    assert.deepEqual(f.service.inspect(worker,taskId)?.task.assignmentEvidence,['fixture-assignment-ref']);
    f.service.execute(worker,accept());
    const block:Command={kind:'block',taskId,key:'blocked',expected:2,generation:1,reason:'waiting-input'};
    assert.equal(f.service.execute(worker,block).state,'blocked');
    assert.equal(f.service.inspect(owner,taskId)?.task.reason,'waiting-input');
    assert.throws(()=>f.service.execute(worker,{kind:'complete',taskId,key:'not-yet',expected:3,generation:1,evidence:[]}),/invalid_transition/);
    f.reopen();
    f.service.execute(worker,accept(3,1,'resume'));
    f.state.now=Date.parse('2026-12-01T01:30:00.000Z');
    assert.equal(f.service.inspect(owner,taskId)?.overdue,true);
    assert.equal(f.service.execute(worker,{kind:'complete',taskId,key:'completed',expected:4,generation:1,
      evidence:['fixture-completion-ref']}).state,'completed');
    const current=f.service.inspect(owner,taskId);
    assert.equal(current?.overdue,false);
    assert.equal(current?.task.requesterId,requesterId);
    assert.deepEqual(current?.task.completionEvidence,['fixture-completion-ref']);
    assert.deepEqual(f.service.history(owner,taskId).map(x=>x.state),['offered','accepted','blocked','accepted','completed']);
    assert.throws(()=>f.service.execute(owner,reassign(5)),/invalid_transition/);
  }finally{f.cleanup();}
});

test('reassignment hides the old assignee’s work and rejects stale authority even after returning to the same person',()=>{
  const f=fixture();
  try{
    f.service.execute(owner,first());f.service.execute(worker,accept());
    assert.deepEqual(f.service.execute(owner,reassign()),{revision:3,generation:2,state:'offered',replay:false});
    assert.throws(()=>f.service.inspect(worker,taskId),/task_not_found/);
    assert.throws(()=>f.service.execute(worker,accept()),/task_not_found/);
    assert.equal(f.service.inspect(other,taskId)?.task.requesterId,requesterId);
    assert.throws(()=>f.service.history(other,taskId),/task_not_found/);
    f.service.execute(owner,reassign(3,2,worker.actorId,'return-assignment'));
    assert.throws(()=>f.service.execute(worker,accept()),/stale_assignment_generation/);
    assert.throws(()=>f.service.execute(worker,accept(1,3,'stale-version')),/stale_assignment_revision/);
    assert.equal(f.service.execute(worker,accept(4,3,'current-worker')).state,'accepted');
    assert.deepEqual(f.service.history(owner,taskId,3,2).map(x=>[x.state,x.generation]),[['offered',3],['accepted',3]]);
  }finally{f.cleanup();}
});

test('current human proof rejects revoked/rejoined membership until explicit new assignment',()=>{
  const f=fixture();
  try{
    f.service.execute(owner,first());
    f.state.workerEligible=false;
    assert.throws(()=>f.service.execute(worker,accept()),/assignee_unavailable/);
    f.state.workerEligible=true;f.state.workerMember='2';
    assert.throws(()=>f.service.execute({...worker,membershipRevision:'2'},accept()),/assignment_scope_changed/);
    const updated=f.service.execute(owner,reassign(1,1,worker.actorId));
    assert.equal(updated.generation,2);
    assert.throws(()=>f.service.execute(worker,accept(2,2)),/task_not_found/);
    assert.equal(f.service.execute({...worker,membershipRevision:'2'},accept(2,2)).state,'accepted');
  }finally{f.cleanup();}
});

test('operator, task, room and human eligibility are all checked before persisting private state',()=>{
  const f=fixture();
  try{
    assert.throws(()=>f.service.execute(worker,first()),/task_not_found/);
    assert.throws(()=>f.service.execute({...owner,workspaceId:'different-workspace'},first()),/task_not_found/);
    f.state.workerPrincipal='agent';
    assert.throws(()=>f.service.execute(owner,first()),/assignee_unavailable/);
    assert.throws(()=>f.service.execute(owner,{...first(),dueAt:'2026-12-01T00:00:00.000Z'}),/assignee_unavailable/);
    f.state.workerPrincipal='human';
    assert.throws(()=>f.service.execute(owner,{...first(),dueAt:'2026-12-01T00:00:00.000Z'}),/invalid_due_at/);
    assert.deepEqual(counts(f.file),[0,0,0]);
    f.service.execute(owner,first());
    f.state.anchor={...f.state.anchor,roomId:'different-room'};
    assert.throws(()=>f.service.inspect(owner,taskId),/task_scope_changed/);
    assert.throws(()=>f.service.execute(worker,accept()),/task_scope_changed/);
  }finally{f.cleanup();}
});

test('evidence is a scoped opaque reference, never accepted for another task or leaked after access loss',()=>{
  const f=fixture();
  try{
    assert.throws(()=>f.service.execute(owner,{...first(),evidence:['outside-fixture']}),/evidence_not_authorized/);
    assert.throws(()=>f.service.execute(owner,{...first(),evidence:['folder/file.md']}),/invalid_identity/);
    f.service.execute(owner,first());f.service.execute(worker,accept());
    assert.throws(()=>f.service.execute(worker,{kind:'complete',taskId,key:'foreign-ref',expected:2,generation:1,
      evidence:['foreign-fixture']}),/evidence_not_authorized/);
    f.state.denyEvidence=true;
    assert.throws(()=>f.service.inspect(worker,taskId),/evidence_not_authorized/);
    assert.deepEqual(f.service.history(owner,taskId).map(x=>Object.keys(x)),[
      ['revision','generation','state','recordedAt'],['revision','generation','state','recordedAt'],
    ]);
    assert.deepEqual(counts(f.file),[1,2,2]);
  }finally{f.cleanup();}
});

test('exact receipt replay follows current authority but precedes stale version of the same generation',()=>{
  const f=fixture();
  try{
    const offered=f.service.execute(owner,first()),ack=f.service.execute(worker,accept());
    f.service.execute(worker,{kind:'block',taskId,key:'blocked',expected:2,generation:1,reason:'unavailable'});
    f.reopen();
    assert.deepEqual(f.service.execute(owner,first()),{...offered,replay:true});
    assert.deepEqual(f.service.execute(worker,accept()),{...ack,replay:true});
    assert.throws(()=>f.service.execute(worker,accept(3,1,'accept')),/key_reused/);
    f.state.allowed=false;
    assert.throws(()=>f.service.execute(worker,accept()),/task_not_found/);
  }finally{f.cleanup();}
});

test('two processes racing accept versus reassign never both commit the same assignment version',async()=>{
  const f=fixture();
  try{
    f.service.execute(owner,first());
    const results=await Promise.all([child(f.file,worker,accept(),'normal'),child(f.file,owner,reassign(1,1),'normal')]);
    for(const r of results)assert.equal(r.code,0,r.stderr);
    const parsed=results.map(r=>JSON.parse(r.data));
    assert.equal(parsed.filter(r=>r.revision===2).length,1);
    assert.equal(parsed.filter(r=>['stale_assignment_revision','task_not_found'].includes(r.error)).length,1);
    assert.deepEqual(counts(f.file),[1,2,2]);
  }finally{f.cleanup();}
});

test('abrupt process loss before commit leaves no task, while committed loss replays after reopening',async()=>{
  const f=fixture();
  try{
    const req=first('crash'),before=await child(f.file,owner,req,'precommit');
    assert.equal(before.code,67,before.stderr);
    f.reopen();assert.equal(f.service.inspect(owner,taskId),null);
    assert.deepEqual(counts(f.file),[0,0,0]);
    const after=await child(f.file,owner,req,'postcommit');
    assert.equal(after.code,68,after.stderr);
    f.reopen();
    assert.deepEqual(f.service.execute(owner,req),{revision:1,generation:1,state:'offered',replay:true});
    assert.deepEqual(counts(f.file),[1,1,1]);
  }finally{f.cleanup();}
});

test('foreign or namesake SQLite stores remain unchanged; work history is append-only',()=>{
  const f=fixture(),dir=mkdtempSync(join(tmpdir(),'nimmee-human-work-foreign-'));
  try{
    f.service.execute(owner,first());
    const d=new DatabaseSync(f.file);
    try{assert.throws(()=>d.exec("UPDATE task_version SET snapshot='{}'"),/immutable_assignment/);}
    finally{d.close();}
    for(const [name,app,ver] of [['other',0,0],['same-marker',0x4e48574b,1]] as const){
      const file=join(dir,name+'.sqlite'),db=new DatabaseSync(file);
      db.exec(`PRAGMA application_id=${app};PRAGMA user_version=${ver};
        CREATE TABLE sqliteMetadata(note TEXT);INSERT INTO sqliteMetadata VALUES ('fixture-safe');`);
      db.close();
      assert.throws(()=>new HumanWork(file,f.broker),/unrecognized_database/);
      const check=new DatabaseSync(file);
      try{
        assert.equal(check.prepare('SELECT note FROM sqliteMetadata').get()?.note,'fixture-safe');
        assert.equal(check.prepare('PRAGMA application_id').get()?.application_id,app);
        assert.equal(check.prepare('PRAGMA user_version').get()?.user_version,ver);
        assert.equal(check.prepare('PRAGMA journal_mode').get()?.journal_mode,'delete');
      }finally{check.close();}
    }
  }finally{f.cleanup();rmSync(dir,{recursive:true,force:true});}
});

test('rejects invalid descriptor/capability inputs, dates, revisions and extra identity assertions',()=>{
  const f=fixture();
  try{
    for(const odd of [{...first(),label:'x'.repeat(121)},{...first(),dueAt:'2026-12-01T08:30:00+05:30'},
      {...first(),ownerId:'forged'},{...first(),phone:'fixture-contact-not-an-allowed-field'},
      {...first(),evidence:['fixture-assignment-ref','fixture-assignment-ref']},{...first(),expected:0}])
      assert.throws(()=>f.service.execute(owner,odd),/invalid_|duplicate_evidence/);
    assert.deepEqual(counts(f.file),[0,0,0]);
  }finally{f.cleanup();}
});
