import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { RoomRouting,type Broker } from './index.ts';
import type { Candidate,Command,Envelope,Scope } from './policy.ts';

const s:Scope={workspaceId:'fixture-workspace',hostId:'fixture-host',actorId:'fixture-operator',authorizationRevision:'3',policyRevision:'9'};
const roomId='fixture-room',messageId='fixture-message';
const member=(id:string,patch:Partial<Candidate>={}):Candidate=>({id,member:true,allowed:true,capable:true,available:true,budgetAllowed:true,...patch});
const base:Envelope={...s,roomId,messageId,requesterId:'fixture-requester',messageRevision:'1',membershipRevision:'3',routingRevision:'4',
  mode:'lead',leadId:'agent-a',fallbackToLead:true,maxRecipients:4,minimumConfidence:750,mentions:[],roster:[member('agent-c'),member('agent-a'),member('agent-b')],hints:[]};
const request=(key:string,expectedRevision:number|null=null,overrides:Partial<Command>={}):Command=>
  ({roomId,messageId,key,expectedRevision,...overrides});

function fixture(){
  const dir=mkdtempSync(join(tmpdir(),'nimmee-room-routing-')),file=join(dir,'routing.sqlite');
  const state={active:true,allowPlan:true,facts:base};
  const broker:Broker={accepted(scope,room,message,mode){
    if(!state.active || (mode==='plan'&&!state.allowPlan) || scope.workspaceId!==s.workspaceId || scope.hostId!==s.hostId ||
      scope.authorizationRevision!==state.facts.authorizationRevision || scope.policyRevision!==state.facts.policyRevision ||
      scope.actorId!==s.actorId || room!==state.facts.roomId || message!==state.facts.messageId)return null;
    return state.facts;
  }};
  let service=new RoomRouting(file,broker);
  return {file,state,broker,get service(){return service;},
    reopen(){service.close();service=new RoomRouting(file,broker);},
    cleanup(){service.close();rmSync(dir,{recursive:true,force:true});}};
}

function counts(file:string):number[]{
  const db=new DatabaseSync(file);
  try{
    return [Number(db.prepare('SELECT count(*) AS n FROM route_head').get()?.n),
      Number(db.prepare('SELECT count(*) AS n FROM route_version').get()?.n),
      Number(db.prepare('SELECT count(*) AS n FROM receipt').get()?.n)];
  }finally{db.close();}
}

function child(file:string,facts:Envelope,req:Command,mode:'normal'|'before-commit'|'after-commit'){
  const root=new URL('./index.ts',import.meta.url).href,storage=new URL('./store.ts',import.meta.url).href;
  const script=`
    import {RoomRouting} from ${JSON.stringify(root)};
    import {RoutingDatabase} from ${JSON.stringify(storage)};
    const scope=${JSON.stringify(s)}, capture=${JSON.stringify(facts)}, req=${JSON.stringify(req)}, mode=${JSON.stringify(mode)};
    const service=new RoomRouting(process.argv[1],{accepted:()=>capture});
    if(mode==='before-commit'){
      const run=RoutingDatabase.prototype.run;
      RoutingDatabase.prototype.run=function(sql,...args){
        run.call(this,sql,...args);
        if(sql.startsWith('INSERT INTO receipt'))process.exit(67);
      }
    }
    process.stdin.once('data',()=>{
      let out;
      try{out=service.plan(scope,req);}catch(e){out={error:e.message};}
      if(mode==='after-commit'&&!out.error)process.exit(68);
      process.stdout.write(JSON.stringify(out),()=>process.exit(0));
    });
  `;
  return new Promise<{code:number|null;data:string;stderr:string}>((resolve,reject)=>{
    const p=spawn(process.execPath,['--input-type=module','-e',script,file],{stdio:['pipe','pipe','pipe'],timeout:10_000});
    let data='',stderr='';
    p.stdout.setEncoding('utf8').on('data',x=>{data+=x;});p.stderr.setEncoding('utf8').on('data',x=>{stderr+=x;});
    p.on('error',reject).on('close',code=>resolve({code,data,stderr}));p.stdin.on('error',reject);p.stdin.end('run');
  });
}

test('explicit mentions win over automatic evidence and repeated mention produces no duplicate',()=>{
  const f=fixture();
  try{
    f.state.facts={...base,mode:'automatic',mentions:['agent-c','agent-b','agent-c'],
      hints:[{id:'agent-a',confidence:990}]};
    const out=f.service.plan(s,request('explicit'));
    assert.deepEqual(out,{revision:1,continuation:'created',
      decision:{kind:'assigned',method:'explicit',reason:'explicit-mentions',ownerId:'agent-c',recipients:['agent-c','agent-b']}});
    f.reopen();
    assert.deepEqual(f.service.plan(s,request('explicit')),{...out,continuation:'replayed'});
  }finally{f.cleanup();}
});

test('blocked or missing explicit mentions never fall back to an otherwise eligible lead',()=>{
  const f=fixture();
  try{
    f.state.facts={...base,mode:'automatic',mentions:['agent-c','agent-invisible'],hints:[{id:'agent-a',confidence:900}]};
    assert.deepEqual(f.service.plan(s,request('blocked')).decision,{kind:'unassigned',reason:'explicit-blocked'});
    f.state.facts={...f.state.facts,mentions:['agent-c','agent-a'],maxRecipients:1,messageRevision:'2'};
    assert.deepEqual(f.service.plan(s,request('oversize',1)).decision,{kind:'unassigned',reason:'fanout-limit'});
  }finally{f.cleanup();}
});

test('lead and mention-only use distinct explicit room policies',()=>{
  const f=fixture();
  try{
    const lead=f.service.plan(s,request('lead'));
    assert.deepEqual(lead.decision,{kind:'assigned',method:'lead',reason:'configured-lead',ownerId:'agent-a',recipients:['agent-a']});
    f.state.facts={...base,mode:'mention-only',routingRevision:'5'};
    assert.deepEqual(f.service.plan(s,request('no-mention',1)).decision,{kind:'unassigned',reason:'mention-required'});
    f.state.facts={...f.state.facts,mentions:['agent-b'],messageRevision:'2'};
    assert.deepEqual(f.service.plan(s,request('has-mention',2)).decision,
      {kind:'assigned',method:'explicit',reason:'explicit-mentions',ownerId:'agent-b',recipients:['agent-b']});
    f.state.facts={...base,routingRevision:'6',messageRevision:'2',roster:[member('agent-a',{available:false}),member('agent-b')]};
    assert.deepEqual(f.service.plan(s,request('lead-down',3)).decision,{kind:'unassigned',reason:'lead-ineligible'});
  }finally{f.cleanup();}
});

test('everyone requires eligible and accountable bounded group; no partial allocation is invented',()=>{
  const f=fixture();
  try{
    f.state.facts={...base,mode:'everyone',roster:[member('agent-c'),member('agent-b',{budgetAllowed:false}),member('agent-a')]};
    assert.deepEqual(f.service.plan(s,request('group')).decision,
      {kind:'assigned',method:'everyone',reason:'eligible-group',ownerId:'agent-a',recipients:['agent-a','agent-c']});
    f.state.facts={...f.state.facts,maxRecipients:1,routingRevision:'5'};
    assert.deepEqual(f.service.plan(s,request('too-many',1)).decision,{kind:'unassigned',reason:'fanout-limit'});
    f.state.facts={...f.state.facts,roster:[member('agent-a',{allowed:false}),member('agent-c')],membershipRevision:'4'};
    assert.deepEqual(f.service.plan(s,request('lacks-lead',2)).decision,{kind:'unassigned',reason:'lead-ineligible'});
  }finally{f.cleanup();}
});

test('automatic mode records unique choice or exact current eligible configured lead fallback reason',()=>{
  const f=fixture();
  try{
    f.state.facts={...base,mode:'automatic',hints:[{id:'agent-b',confidence:950},{id:'agent-c',confidence:800}]};
    assert.deepEqual(f.service.plan(s,request('confident')).decision,
      {kind:'assigned',method:'automatic',reason:'unique-confident',ownerId:'agent-b',recipients:['agent-b']});
    f.state.facts={...f.state.facts,hints:[{id:'agent-b',confidence:950},{id:'agent-c',confidence:950}]};
    const fallback={kind:'assigned',method:'lead-fallback',reason:'tied-hint',ownerId:'agent-a',recipients:['agent-a']};
    assert.deepEqual(f.service.plan(s,request('tie',1)).decision,fallback);
    f.state.facts={...f.state.facts,hints:[{id:'agent-b',confidence:700}]};
    assert.deepEqual(f.service.plan(s,request('low',2)).decision,{...fallback,reason:'low-confidence'});
    f.state.facts={...f.state.facts,hints:[]};
    assert.deepEqual(f.service.plan(s,request('missing-hint',3)).decision,{...fallback,reason:'missing-hint'});
    f.state.facts={...f.state.facts,roster:[member('agent-a',{capable:false}),member('agent-b')],membershipRevision:'4'};
    assert.deepEqual(f.service.plan(s,request('lead-blocked',4)).decision,{kind:'unassigned',reason:'missing-hint'});
    f.state.facts={...f.state.facts,roster:[member('agent-a'),member('agent-b')],fallbackToLead:false,routingRevision:'5',membershipRevision:'5'};
    assert.deepEqual(f.service.plan(s,request('fallback-disabled',5)).decision,{kind:'unassigned',reason:'missing-hint'});
  }finally{f.cleanup();}
});

test('ineligible classifier hints cannot route to themselves or their fallback',()=>{
  const f=fixture();
  try{
    f.state.facts={...base,mode:'automatic',roster:[member('agent-a'),member('agent-b',{member:false}),member('agent-c')],
      hints:[{id:'agent-b',confidence:950},{id:'agent-c',confidence:900}]};
    assert.deepEqual(f.service.plan(s,request('ineligible-hint')).decision,{kind:'unassigned',reason:'invalid-hint'});
    f.state.facts={...f.state.facts,hints:[{id:'outside-room',confidence:800}]};
    assert.deepEqual(f.service.plan(s,request('out-of-room',1)).decision,{kind:'unassigned',reason:'invalid-hint'});
  }finally{f.cleanup();}
});

test('old plans or receipts do not reveal stale recipients, including when only the roster revision changed',()=>{
  const f=fixture();
  try{
    const saved=f.service.plan(s,request('original'));
    assert.equal(saved.revision,1);
    f.state.facts={...base,membershipRevision:'4'};
    assert.deepEqual(f.service.inspect(s,roomId,messageId),{kind:'stale',revision:1});
    assert.throws(()=>f.service.plan(s,request('original')),/stale_route/);
    assert.throws(()=>f.service.plan(s,request('wrong-version')),/stale_route_revision/);
    assert.equal(f.service.plan(s,request('exact-replan',1)).revision,2);
    assert.deepEqual(f.service.inspect(s,roomId,messageId),{kind:'current',revision:2,decision:saved.decision});
    f.reopen();
    assert.throws(()=>f.service.plan(s,request('original')),/stale_route/);
    f.state.facts=base;
    assert.throws(()=>f.service.inspect(s,roomId,messageId),/stale_source_revision/);
    assert.throws(()=>f.service.plan(s,request('wrong-version',2)),/stale_source_revision/);
  }finally{f.cleanup();}
});

test('immutable evidence only creates one decision; normalized ordering and irrelevant hint churn are stable',()=>{
  const f=fixture();
  try{
    f.state.facts={...base,mentions:['agent-a']};
    const out=f.service.plan(s,request('first'));
    f.state.facts={...f.state.facts,roster:[...f.state.facts.roster].reverse(),hints:[{id:'agent-c',confidence:990}]};
    assert.deepEqual(f.service.plan(s,request('first')),{...out,continuation:'replayed'});
    assert.deepEqual(f.service.plan(s,request('same-evidence',1)),{...out,continuation:'reused'});
    assert.throws(()=>f.service.plan(s,request('first',1)),/key_reused/);
    assert.deepEqual(counts(f.file),[1,1,2]);
    const check=new DatabaseSync(f.file);
    try{assert.throws(()=>check.exec("UPDATE route_version SET decision='{}'"),/immutable_route/);}
    finally{check.close();}
  }finally{f.cleanup();}
});

test('separate rooms can route the same message identity without exposing either room or current policy to others',()=>{
  const f=fixture();
  try{
    const first=f.service.plan(s,request('same'));
    f.state.facts={...base,roomId:'other-room',leadId:'agent-b'};
    const second=f.service.plan(s,request('same',null,{roomId:'other-room'}));
    assert.notDeepEqual(first.decision,second.decision);
    assert.throws(()=>f.service.inspect(s,roomId,messageId),/message_not_found/);
    assert.throws(()=>f.service.inspect({...s,workspaceId:'other-workspace'},'other-room',messageId),/message_not_found/);
    assert.throws(()=>f.service.inspect({...s,authorizationRevision:'2'},'other-room',messageId),/message_not_found/);
    f.state.allowPlan=false;
    assert.throws(()=>f.service.plan(s,request('same',null,{roomId:'other-room'})),/message_not_found/);
    assert.deepEqual(f.service.inspect(s,'other-room',messageId),{kind:'current',revision:1,decision:second.decision});
  }finally{f.cleanup();}
});

test('a bad broker scope or raw body/metadata rejected before writing a decision',()=>{
  const f=fixture();
  try{
    assert.throws(()=>f.service.plan(s,{...request('untrusted'),body:'fixture raw content'}),/invalid_fields/);
    const wrong=new RoomRouting(f.file,{accepted:()=>({...base,actorId:'wrong-viewer'})});
    try{assert.throws(()=>wrong.plan(s,request('forged-snapshot')),/message_not_found/);}
    finally{wrong.close();}
    const raw=new RoomRouting(f.file,{accepted:()=>({...base,utterance:'not part of accepted metadata'})});
    try{assert.throws(()=>raw.plan(s,request('raw-broker')),/invalid_fields/);}
    finally{raw.close();}
    f.state.facts={...base,roster:[member('agent-b'),member('agent-b')]};
    assert.throws(()=>f.service.plan(s,request('duplicated-identity')),/duplicate_metadata/);
    f.state.facts={...base,maxRecipients:9};
    assert.throws(()=>f.service.plan(s,request('bad-fanout')),/invalid_integer/);
    assert.deepEqual(counts(f.file),[0,0,0]);
  }finally{f.cleanup();}
});

test('independent processes race identical request and keep one immutable plan and receipt',async()=>{
  const f=fixture();
  try{
    const req=request('receive-once');
    const outcomes=await Promise.all([child(f.file,base,req,'normal'),child(f.file,base,req,'normal')]);
    for(const r of outcomes)assert.equal(r.code,0,r.stderr);
    assert.deepEqual(outcomes.map(r=>JSON.parse(r.data).continuation).sort(),['created','replayed']);
    assert.deepEqual(counts(f.file),[1,1,1]);
  }finally{f.cleanup();}
});

test('pre-commit exit leaves no decision; lost response after commit replays across reopen',async()=>{
  const f=fixture();
  try{
    const req=request('crash');
    const before=await child(f.file,base,req,'before-commit');
    assert.equal(before.code,67,before.stderr);
    f.reopen();assert.deepEqual(f.service.inspect(s,roomId,messageId),{kind:'missing'});
    assert.deepEqual(counts(f.file),[0,0,0]);
    const after=await child(f.file,base,req,'after-commit');
    assert.equal(after.code,68,after.stderr);
    f.reopen();assert.equal(f.service.plan(s,req).continuation,'replayed');
    assert.deepEqual(counts(f.file),[1,1,1]);
  }finally{f.cleanup();}
});

test('foreign and marker-namesake SQLite schemas remain untouched',()=>{
  const dir=mkdtempSync(join(tmpdir(),'nimmee-routing-foreign-'));
  try{
    for(const [name,app,v] of [['elsewhere',0,0],['same-marker',0x4e525445,1]] as const){
      const file=join(dir,name+'.sqlite'),db=new DatabaseSync(file);
      db.exec(`PRAGMA application_id=${app};PRAGMA user_version=${v};
        CREATE TABLE sqliteMetadata(note TEXT);INSERT INTO sqliteMetadata VALUES ('fixture-safe');`);
      db.close();
      assert.throws(()=>new RoomRouting(file,{accepted:()=>null}),/unrecognized_database/);
      const check=new DatabaseSync(file);
      try{
        assert.equal(check.prepare('SELECT note FROM sqliteMetadata').get()?.note,'fixture-safe');
        assert.equal(check.prepare('PRAGMA application_id').get()?.application_id,app);
        assert.equal(check.prepare('PRAGMA user_version').get()?.user_version,v);
        assert.equal(check.prepare('PRAGMA journal_mode').get()?.journal_mode,'delete');
      }finally{check.close();}
    }
  }finally{rmSync(dir,{recursive:true,force:true});}
});
