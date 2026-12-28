import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {join} from 'node:path';
import {test} from 'node:test';
import {LocalJournal} from '../src/journal.ts';
import {parseVersioned,v1} from '../../../packages/contracts/v1/wire.ts';
import {createFixtureHost,FixtureError,type FixtureRun,type FixtureSnapshot} from './host.ts';
import {createFixture,launchFixture,type FixtureConfig,type FixtureProcess} from './runner.ts';

const body=(message:string)=>({id:message,parts:[{kind:'text',text:'Synthetic evidence fixture.'}],mentions:['fixture-agent-a']});
const pathFor=(runId:string)=>'/fixture/run/'+runId;
const workspace='fixture-workspace-a',owner='fixture-owner-a',thread='fixture-room-a';
function journal(config:FixtureConfig){return new LocalJournal(join(config.directory,'journal-a.sqlite'),workspace,owner);}
function seed(config:FixtureConfig,count:number):string{
  const j=journal(config);let first='';
  try{
    for(let i=0;i<count;i++){
      const r=j.create(thread,'seed-append-'+i,body('seed-message-'+i));
      if(!first)first=r.id;
      assert.equal(j.cancel(r.id,'seed-cancel-'+i,r.version).state,'cancelled');
    }
    assert.equal(j.events(String(count*2-1),1)[0]?.seq,String(count*2));
    assert.deepEqual(j.events(String(count*2),1),[]);
    return first;
  }finally{j.close();}
}
function ledger(config:FixtureConfig,tenant='a'){
  const db=new DatabaseSync(join(config.directory,`provider-${tenant}.sqlite`),{readOnly:true});
  try{return db.prepare('SELECT digest,target,text,receipt FROM main.notes ORDER BY effect_key').all();}finally{db.close();}
}
async function append(p:FixtureProcess,message:string,key:string):Promise<FixtureRun>{
  const r=await p.request('a','/fixture/append',{method:'POST',headers:{'idempotency-key':key},body:JSON.stringify(body(message))});
  assert.equal(r.status,202);return await r.json() as FixtureRun;
}
async function snapshot(p:FixtureProcess,runId:string):Promise<FixtureSnapshot>{
  const r=await p.request('a',pathFor(runId));assert.equal(r.status,200);return await r.json() as FixtureSnapshot;
}

test('selected run evidence crosses real durable pages after explicit approval, crash, restart and exact replay',{timeout:30000},async t=>{
  const config=createFixture();seed(config,127);
  let p=await launchFixture(config);t.after(async()=>{await p.close();});
  const selected=await append(p,'boundary-message','boundary-append');
  const initial=await p.evidence('a',selected.runId);
  assert.deepEqual(initial.queued.map(e=>e.seq),['255']);assert.equal(initial.providerCount,0);
  await p.advance('a',selected.runId);
  const waiting=await snapshot(p,selected.runId);assert.equal(waiting.state,'waiting');assert.ok(waiting.approval);
  const effect=waiting.approval.effect;
  const decision=await p.request('a',pathFor(selected.runId)+'/approval/'+waiting.approval.id,{method:'POST',
    headers:{'idempotency-key':'boundary-approve','if-match':`"${waiting.version}"`},body:JSON.stringify({decision:'approve_once',intentDigest:effect.intentDigest})});
  assert.equal(decision.status,200);assert.equal(ledger(config).length,0);
  const port=p.port;await assert.rejects(p.advance('a',selected.runId,true));assert.equal((await p.exited).code,87);
  const exact=ledger(config);assert.equal(exact.length,1);assert.equal(exact[0].digest,effect.intentDigest);assert.equal(exact[0].target,thread);
  p=await launchFixture(config,port);assert.equal((await snapshot(p,selected.runId)).effect,'dispatching');
  await p.advance('a',selected.runId);
  const complete=await snapshot(p,selected.runId);assert.equal(complete.state,'succeeded');assert.equal(complete.receipt,exact[0].receipt);
  const replay=await append(p,'boundary-message','boundary-append');assert.equal(replay.runId,selected.runId);
  const crossed=await p.evidence('a',selected.runId);
  const late=await append(p,'later-message','later-append');
  const later=await p.evidence('a',late.runId);
  assert.deepEqual([crossed.queued.length,later.queued.length],[2,1]);
  assert.deepEqual(crossed.queued.map(e=>e.seq),['255','258']);assert.ok(Number(later.queued[0].seq)>256);
  for(const [run,evidence] of [[selected,crossed],[late,later]] as const){
    assert.equal(evidence.providerCount,1);
    for(const e of evidence.queued){
      parseVersioned(v1.event,e);assert.equal(e.workspaceId,workspace);assert.equal(e.aggregate.id,run.runId);
      assert.equal(e.data.taskId,run.runId);assert.equal(e.data.conversationId,thread);assert.equal(e.traceId,run.runId);
    }
  }
  assert.equal((await p.request('b',pathFor(selected.runId))).status,404);
  await assert.rejects(p.evidence('b',selected.runId));
  assert.deepEqual(ledger(config),exact);assert.equal(ledger(config,'b').length,0);
  await p.close();p=await launchFixture(config,port);
  assert.deepEqual(await p.evidence('a',selected.runId),crossed);assert.deepEqual(await p.evidence('a',late.runId),later);
  assert.deepEqual(await snapshot(p,selected.runId),complete);assert.deepEqual(ledger(config),exact);
});

test('exact bounded history is complete, but one additional event withholds every selected evidence result',{timeout:30000},async t=>{
  const config=createFixture(),first=seed(config,512),p=await launchFixture(config);
  t.after(async()=>{await p.close();});
  const complete=await p.evidence('a',first);assert.equal(complete.providerCount,0);assert.deepEqual(complete.queued.map(e=>e.seq),['1']);
  const extra=await append(p,'overflow-message','overflow-append');
  await assert.rejects(p.evidence('a',first));await assert.rejects(p.evidence('a',extra.runId));
  assert.equal((await snapshot(p,first)).state,'cancelled');assert.equal((await snapshot(p,extra.runId)).state,'queued');
  assert.equal(ledger(config).length,0);assert.equal(ledger(config,'b').length,0);
});

test('selected state changed on a second real SQLite connection during evidence read withholds the partial result',{timeout:30000},async()=>{
  const config=createFixture(),host=createFixtureHost(config.directory,config.tokens);
  let writer:LocalJournal|undefined;
  try{
    const selected=host.append(config.tokens[0],'drift-append',Buffer.from(JSON.stringify(body('drift-message'))));
    writer=journal(config);
    const activeWriter=writer,original=LocalJournal.prototype.events;let changed=false;
    LocalJournal.prototype.events=function(this:LocalJournal,after='0',limit=128){
      const page=original.call(this,after,limit);
      if(!changed){changed=true;activeWriter.cancel(selected.runId,'drift-cancel',selected.version);}
      return page;
    };
    try{assert.throws(()=>host.evidence('a',selected.runId),e=>e instanceof FixtureError&&e.code==='unavailable'&&e.status===503);}
    finally{LocalJournal.prototype.events=original;}
    assert.equal(changed,true);const final=activeWriter.get(selected.runId);assert.equal(final.state,'cancelled');assert.equal(final.version,'2');
    const reviewed=host.evidence('a',selected.runId);assert.equal(reviewed.providerCount,0);assert.deepEqual(reviewed.queued.map(e=>e.seq),['1']);
    assert.equal(ledger(config).length,0);
  }finally{try{writer?.close();}finally{host.close();}}
});
