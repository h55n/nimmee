import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {join} from 'node:path';
import {request as httpRequest} from 'node:http';
import {test,type TestContext} from 'node:test';
import {parseVersioned,v1} from '../../../packages/contracts/v1/wire.ts';
import {intentDigest} from '../../../packages/contracts/v1/policy.ts';
import {createFixture,launchFixture,type FixtureProcess,type FixtureConfig} from './runner.ts';
import type {FixtureSnapshot} from './host.ts';

const text='A fictional note. नमस्ते\n<literal>';const pathFor=(id:string)=>'/fixture/run/'+id;
const decisionPath=(s:FixtureSnapshot)=>pathFor(s.runId)+'/approval/'+s.approval!.id;
const append=(message:string,agent='fixture-agent-a')=>JSON.stringify({id:message,parts:[{kind:'text',text}],mentions:[agent]});
function ledger(config:FixtureConfig,tenant='a'){
  const db=new DatabaseSync(join(config.directory,`provider-${tenant}.sqlite`),{readOnly:true});
  try{return db.prepare('SELECT digest,target,text,receipt FROM main.notes ORDER BY effect_key').all();}finally{db.close();}
}
async function running(t:TestContext){
  const config=createFixture();let proc=await launchFixture(config);t.after(async()=>{await proc.close();});
  return {config,get proc(){return proc;},async restart(){const port=proc.port;await proc.close();proc=await launchFixture(config,port);return proc;},async recover(){const port=proc.port;proc=await launchFixture(config,port);return proc;}};
}
async function snapshot(p:FixtureProcess,runId:string,tenant:'a'|'b'='a'):Promise<FixtureSnapshot>{
  const r=await p.request(tenant,pathFor(runId));assert.equal(r.status,200);return await r.json() as FixtureSnapshot;
}
async function send(p:FixtureProcess,message:string,key:string,tenant:'a'|'b'='a'){
  const r=await p.request(tenant,'/fixture/append',{method:'POST',body:append(message,`fixture-agent-${tenant}`),headers:{'idempotency-key':key}});
  assert.equal(r.status,202);const value=await r.json() as {runId:string;state:string;version:string};assert.equal(value.state,'queued');return value;
}
async function decide(p:FixtureProcess,s:FixtureSnapshot,choice:'approve_once'|'deny',key:string,version=s.version,digest=s.approval!.effect.intentDigest){
  return p.request('a',decisionPath(s),{method:'POST',headers:{'idempotency-key':key,'if-match':`"${version}"`},body:JSON.stringify({decision:choice,intentDigest:digest})});
}

test('actual web transport bytes, durable acceptance, restart to exact pending preview, human decision and independent single-effect receipt', {timeout:30000},async t=>{
  const f=await running(t),p=f.proc,submitted=await send(p,'fixture-message-main','append-main');
  const first=await snapshot(p,submitted.runId);assert.equal(first.state,'queued');assert.equal(first.effect,'none');assert.equal(ledger(f.config).length,0);
  const replay=await send(p,'fixture-message-main','append-main');assert.equal(replay.runId,submitted.runId);
  const changed=JSON.stringify({id:'fixture-message-main',parts:[{kind:'text',text:'Changed fictional input'}],mentions:['fixture-agent-a']});
  const changedKey=await p.request('a','/fixture/append',{method:'POST',headers:{'idempotency-key':'append-main'},body:changed});assert.equal(changedKey.status,409);assert.equal((await changedKey.json()).code,'key_reused');
  const sameMessage=await send(p,'fixture-message-main','new-transport-key');assert.equal(sameMessage.runId,submitted.runId);
  const reusedMessage=await p.request('a','/fixture/append',{method:'POST',headers:{'idempotency-key':'new-mutation-key'},body:changed});assert.equal(reusedMessage.status,409);assert.equal((await reusedMessage.json()).code,'message_reused');
  const before=await p.evidence('a',submitted.runId);assert.equal(before.providerCount,0);assert.equal(before.queued.length,1);parseVersioned(v1.event,before.queued[0]);
  await p.advance('a',submitted.runId);const waiting=await snapshot(p,submitted.runId);assert.equal(waiting.state,'waiting');assert.ok(waiting.approval);assert.equal(ledger(f.config).length,0);
  const effect=parseVersioned(v1.effect,waiting.approval.effect);assert.equal(effect.intent.payload.text,text);assert.equal(effect.intentDigest,await intentDigest(effect.intent));assert.equal(effect.workspaceId,'fixture-workspace-a');assert.equal(effect.intent.destination,'fixture-room-a');assert.equal(effect.intent.maxChargeMicroUsd,'0');
  const originalPid=p.pid;await f.restart();assert.notEqual(f.proc.pid,originalPid);const restored=await snapshot(f.proc,submitted.runId);assert.deepEqual(restored,waiting);
  const accepted=await decide(f.proc,restored,'approve_once','approve-main');assert.equal(accepted.status,200);assert.equal(ledger(f.config).length,0);
  const once=await accepted.json();const repeat=await decide(f.proc,restored,'approve_once','approve-main');assert.equal(repeat.status,200);assert.deepEqual(await repeat.json(),once);
  const changedDecision=await decide(f.proc,restored,'deny','approve-main');assert.equal(changedDecision.status,409);assert.equal((await changedDecision.json()).code,'key_reused');
  const stale=await decide(f.proc,restored,'deny','stale-main');assert.equal(stale.status,412);
  await f.proc.advance('a',submitted.runId);const complete=await snapshot(f.proc,submitted.runId);assert.equal(complete.state,'succeeded');assert.equal(complete.effect,'applied');assert.ok(complete.receipt);
  const actual=ledger(f.config);assert.equal(actual.length,1);assert.equal(actual[0].text,text);assert.equal(actual[0].digest,effect.intentDigest);assert.equal(actual[0].receipt,complete.receipt);assert.equal(actual[0].target,'fixture-room-a');
  await f.proc.advance('a',submitted.runId);assert.deepEqual(ledger(f.config),actual);assert.equal(ledger(f.config,'b').length,0);
  const after=await f.proc.evidence('a',submitted.runId);assert.equal(after.providerCount,1);assert.equal(after.queued.length,2);for(const event of after.queued)parseVersioned(v1.event,event);
  await f.restart();assert.deepEqual(await snapshot(f.proc,submitted.runId),complete);assert.deepEqual(ledger(f.config),actual);
});

test('separate denial, stale version and changed digest fail closed with no browser-triggered advance or automatic effect', {timeout:30000},async t=>{
  const f=await running(t),p=f.proc,run=await send(p,'fixture-deny','append-deny');await p.advance('a',run.runId);const waiting=await snapshot(p,run.runId);assert.ok(waiting.approval);
  const stale=await decide(p,waiting,'approve_once','wrong-version','1');assert.equal(stale.status,412);
  const wrong=await decide(p,waiting,'approve_once','wrong-digest',waiting.version,'0'.repeat(64));assert.equal(wrong.status,409);
  const route=await p.request('a',pathFor(run.runId)+'/advance',{method:'POST',body:'{}'});assert.equal(route.status,404);
  assert.deepEqual(await snapshot(p,run.runId),waiting);assert.equal(ledger(f.config).length,0);
  const denied=await decide(p,waiting,'deny','deny-explicit');assert.equal(denied.status,200);await p.advance('a',run.runId);
  const final=await snapshot(p,run.runId);assert.equal(final.state,'cancelled');assert.equal(final.effect,'none');assert.equal(ledger(f.config).length,0);
  assert.equal((await decide(p,waiting,'approve_once','after-deny')).status,412);
});

test('independent durable synthetic provider crash after commit, new process reconnect and reconcile exactly one effect', {timeout:30000},async t=>{
  const f=await running(t),p=f.proc,run=await send(p,'fixture-crash','append-crash');await p.advance('a',run.runId);const waiting=await snapshot(p,run.runId);assert.ok(waiting.approval);
  assert.equal((await decide(p,waiting,'approve_once','approve-crash')).status,200);assert.equal(ledger(f.config).length,0);
  await assert.rejects(p.advance('a',run.runId,true));assert.equal((await p.exited).code,87);
  const before=ledger(f.config);assert.equal(before.length,1);assert.equal(before[0].digest,waiting.approval.effect.intentDigest);
  await f.recover();const interrupted=await snapshot(f.proc,run.runId);assert.equal(interrupted.state,'running');assert.equal(interrupted.effect,'dispatching');assert.equal(interrupted.receipt,undefined);
  await f.proc.advance('a',run.runId);const recovered=await snapshot(f.proc,run.runId);assert.equal(recovered.state,'succeeded');assert.equal(recovered.receipt,before[0].receipt);await f.proc.advance('a',run.runId);assert.deepEqual(ledger(f.config),before);
});

test('strict synthetic session, tenant isolation, literal wire shape, origin, media/body limits and static allowlist', {timeout:30000},async t=>{
  const f=await running(t),p=f.proc,run=await send(p,'fixture-a','append-a'),other=await send(p,'fixture-b','append-b','b');assert.notEqual(run.runId,other.runId);
  assert.equal((await p.request('b',pathFor(run.runId))).status,404);assert.equal((await p.request('a',pathFor(other.runId))).status,404);
  await p.advance('a',run.runId);const waiting=await snapshot(p,run.runId);assert.ok(waiting.approval);
  assert.equal((await p.request('b',decisionPath(waiting),{method:'POST',headers:{'idempotency-key':'foreign-decision','if-match':`"${waiting.version}"`},body:JSON.stringify({decision:'approve_once',intentDigest:waiting.approval.effect.intentDigest})})).status,404);
  const reject=async(body:BodyInit,headers:Record<string,string>={},status=422)=>{
    const r=await p.request('a','/fixture/append',{method:'POST',headers:{'idempotency-key':'rejected-input',...headers},body});assert.equal(r.status,status);
  };
  await reject(JSON.stringify({id:'bad',parts:[{kind:'text',text}],mentions:['fixture-agent-a'],workspaceId:'fixture-workspace-b'}));
  await reject(append('foreign-agent','fixture-agent-b'));await reject(append('bad-origin'),{origin:'https://example.test'},403);await reject(append('bad-content'),{'content-type':'text/plain'},415);
  await reject(Buffer.from([0xff,0xfe]),{},422);await reject('x'.repeat(1_048_577),{},413);
  assert.equal((await p.request('a','/fixture/context',{headers:{'x-nimmee-fixture-session':'0'.repeat(64)}})).status,401);
  async function raw(path:string,method:string,headers:Record<string,string|string[]>,chunks:readonly (string|Uint8Array)[]=[]){
    return new Promise<number|undefined>((resolve,reject)=>{
      const req=httpRequest({hostname:'127.0.0.1',port:p.port,path,method,headers},res=>{res.resume();resolve(res.statusCode);});
      req.on('error',reject);req.setTimeout(5000,()=>req.destroy(new Error('Fixture raw request deadline')));for(const chunk of chunks)req.write(chunk);req.end();
    });
  }
  assert.equal(await raw('/fixture/context','GET',{host:'example.test','x-nimmee-fixture-session':f.config.tokens[0]}),403);
  const mutationHeaders={'content-type':'application/json','x-nimmee-fixture-session':f.config.tokens[0],'idempotency-key':'raw-rejected'};
  assert.equal(await raw('/fixture/append','POST',mutationHeaders,[append('missing-origin')]),403);
  assert.equal(await raw('/fixture/append','POST',{...mutationHeaders,origin:p.url,'transfer-encoding':'chunked'},[Buffer.alloc(1_048_576,120),Buffer.from([120])]),413);
  assert.equal(await raw('/fixture/context','GET',{'x-nimmee-fixture-session':[f.config.tokens[0],f.config.tokens[1]]}),422);
  assert.equal((await p.request('a','/SECURITY.md')).status,404);assert.equal((await p.request('a','/fixture/append')).status,404);
  assert.deepEqual(await snapshot(p,run.runId),waiting);assert.equal(ledger(f.config).length,0);assert.equal(ledger(f.config,'b').length,0);
});
