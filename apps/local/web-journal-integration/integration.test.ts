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

function headerFixtureState(config:FixtureConfig){
  const counts=(tenant:'a'|'b')=>{
    const db=new DatabaseSync(join(config.directory,`journal-${tenant}.sqlite`),{readOnly:true});
    try{
      const row=db.prepare('SELECT (SELECT COUNT(*) FROM run) AS runs,(SELECT COUNT(*) FROM events) AS events,(SELECT COUNT(*) FROM command_receipt) AS receipts').get();
      assert.ok(row);return {runs:Number(row.runs),events:Number(row.events),receipts:Number(row.receipts)};
    }finally{db.close();}
  };
  return {a:counts('a'),b:counts('b'),notesA:ledger(config,'a').length,notesB:ledger(config,'b').length};
}
function orderedHeaders(p:FixtureProcess,config:FixtureConfig,body='',key?:string,extra:readonly string[]=[]):string[]{
  return ['Host',new URL(p.url).host,'Connection','close','X-Nimmee-Fixture-Session',config.tokens[0],'Content-Length',String(Buffer.byteLength(body)),
    ...(key===undefined?[]:['Origin',p.url,'Content-Type','application/json','Idempotency-Key',key]),...extra];
}
function padHeaders(headers:readonly string[],count:number):string[]{
  const result=[...headers];assert.ok(result.length%2===0&&result.length<=count*2);
  while(result.length<count*2)result.push('X-Synthetic-Pad-'+result.length/2,'x');
  assert.equal(result.length,count*2);return result;
}
function orderedRequest(p:FixtureProcess,path:string,method:'GET'|'POST',headers:string[],body=''){
  return new Promise<{status:number|undefined;body:string}>((resolve,reject)=>{
    const req=httpRequest({hostname:'127.0.0.1',port:p.port,path,method,headers,agent:false,setHost:false},res=>{
      const parts:Buffer[]=[];let size=0;
      res.on('data',(chunk:Buffer)=>{size+=chunk.length;if(size>65_536){res.destroy(new Error('Fixture response exceeds test limit'));return;}parts.push(chunk);});
      res.on('error',reject);res.on('aborted',()=>reject(new Error('Fixture response interrupted')));
      res.on('end',()=>resolve({status:res.statusCode,body:Buffer.concat(parts).toString('utf8')}));
    });
    req.on('error',reject);req.setTimeout(5000,()=>req.destroy(new Error('Fixture ordered request deadline')));req.end(body.length?body:undefined);
  });
}
function rejectedHeaderOverflow(result:{status:number|undefined;body:string}){
  assert.equal(result.status,431);assert.equal(result.body,'');
}
test('complete synthetic header count rejects overflow before static or scoped reads; exact cap remains usable',{timeout:30000},async t=>{
  const f=await running(t),p=f.proc,headers=orderedHeaders(p,f.config),before=headerFixtureState(f.config);
  for(const count of [23,24])assert.equal((await orderedRequest(p,'/fixture/context','GET',padHeaders(headers,count))).status,200);
  rejectedHeaderOverflow(await orderedRequest(p,'/fixture/context','GET',padHeaders(headers,25)));
  rejectedHeaderOverflow(await orderedRequest(p,'/','GET',padHeaders(headers,30)));
  rejectedHeaderOverflow(await orderedRequest(p,'/fixture/context','GET',[...padHeaders(headers,24),'x-nimmee-fixture-session',f.config.tokens[0]]));
  rejectedHeaderOverflow(await orderedRequest(p,'/fixture/context','GET',[...padHeaders(headers,30),'x-nimmee-fixture-session',f.config.tokens[1]]));
  assert.deepEqual(headerFixtureState(f.config),before);
});
test('late duplicate synthetic session, Origin and idempotency fields after the count cap cannot accept a durable append',{timeout:30000},async t=>{
  const f=await running(t),p=f.proc,body=append('fixture-header-append'),key='append-header-cap',headers=orderedHeaders(p,f.config,body,key),before=headerFixtureState(f.config);
  for(const late of [
    ['x-nimmee-fixture-session',f.config.tokens[1]],['origin','https://example.test'],['idempotency-key','different-fixture-key']
  ]){
    rejectedHeaderOverflow(await orderedRequest(p,'/fixture/append','POST',[...padHeaders(headers,24),...late],body));
    assert.deepEqual(headerFixtureState(f.config),before);
  }
  rejectedHeaderOverflow(await orderedRequest(p,'/fixture/append','POST',[...padHeaders(headers,30),'idempotency-key','different-fixture-key'],body));
  assert.deepEqual(headerFixtureState(f.config),before);
  const valid=padHeaders(headers,24),accepted=await orderedRequest(p,'/fixture/append','POST',valid,body);assert.equal(accepted.status,202);
  const run=JSON.parse(accepted.body) as {runId:string;state:string};assert.match(run.runId,/^[-A-Za-z0-9_:.]{1,128}$/);assert.equal(run.state,'queued');
  const durable=await snapshot(p,run.runId);assert.equal(durable.state,'queued');assert.equal(durable.effect,'none');
  const after=headerFixtureState(f.config);assert.deepEqual(after,{...before,a:{runs:before.a.runs+1,events:before.a.events+1,receipts:before.a.receipts+1}});
  const replay=await orderedRequest(p,'/fixture/append','POST',valid,body);assert.equal(replay.status,202);assert.deepEqual(JSON.parse(replay.body),JSON.parse(accepted.body));
  assert.deepEqual(headerFixtureState(f.config),after);const proof=await p.evidence('a',run.runId);assert.equal(proof.providerCount,0);assert.equal(proof.queued.length,1);
  assert.equal((await p.request('b',pathFor(run.runId))).status,404);
});
test('late duplicate If-Match after the header count cap cannot decide the selected waiting run',{timeout:30000},async t=>{
  const f=await running(t),p=f.proc,run=await send(p,'fixture-header-decision','append-header-decision');
  await p.advance('a',run.runId);const waiting=await snapshot(p,run.runId);assert.ok(waiting.approval);
  const before=headerFixtureState(f.config),body=JSON.stringify({decision:'deny',intentDigest:waiting.approval.effect.intentDigest}),
    headers=orderedHeaders(p,f.config,body,'deny-header-cap',['If-Match',`"${waiting.version}"`]);
  rejectedHeaderOverflow(await orderedRequest(p,decisionPath(waiting),'POST',[...padHeaders(headers,24),'if-match','"0"'],body));
  assert.deepEqual(await snapshot(p,run.runId),waiting);assert.deepEqual(headerFixtureState(f.config),before);
  rejectedHeaderOverflow(await orderedRequest(p,decisionPath(waiting),'POST',[...padHeaders(headers,30),'if-match','"0"'],body));
  assert.deepEqual(await snapshot(p,run.runId),waiting);assert.deepEqual(headerFixtureState(f.config),before);
  const valid=padHeaders(headers,24),accepted=await orderedRequest(p,decisionPath(waiting),'POST',valid,body);assert.equal(accepted.status,200);
  const denied=await snapshot(p,run.runId);assert.equal(denied.state,'cancelled');assert.equal(denied.effect,'none');assert.equal(denied.approval,undefined);
  const after=headerFixtureState(f.config);assert.deepEqual(after,{...before,a:{runs:before.a.runs,events:before.a.events+1,receipts:before.a.receipts+1}});
  const replay=await orderedRequest(p,decisionPath(waiting),'POST',valid,body);assert.equal(replay.status,200);assert.deepEqual(JSON.parse(replay.body),JSON.parse(accepted.body));
  assert.deepEqual(headerFixtureState(f.config),after);await p.advance('a',run.runId);assert.deepEqual(await snapshot(p,run.runId),denied);assert.deepEqual(headerFixtureState(f.config),after);
  assert.equal((await p.request('b',pathFor(run.runId))).status,404);
});
test('explicit child room switch keeps approval replay and synthetic delivery in the reviewed destination',async t=>{
  const config={...createFixture(),roomSwitching:true as const};
  const p=await launchFixture(config);t.after(()=>p.close());
  const context=async()=>await (await p.request('a','/fixture/context')).json() as {binding:string};
  const headers=(binding:string)=>({'x-nimmee-room-binding':binding});
  const list=async(binding:string)=>await (await p.request('a','/fixture/directory',{headers:headers(binding)})).json() as {rooms:{handle:string;label:string}[]};
  async function change(binding:string,label:string){
    const room=(await list(binding)).rooms.find(r=>r.label===label);assert.ok(room);
    const changed=await p.request('a','/fixture/directory/'+room.handle+'/activate',{method:'POST',body:'{}',headers:headers(binding)});
    assert.equal(changed.status,200);
    const next=(await context()).binding;await list(next);return next;
  }
  const studio=await change((await context()).binding,'Studio');
  const accepted=await p.request('a','/fixture/append',{method:'POST',headers:{...headers(studio),'idempotency-key':'studio-send'},body:append('studio-one')});
  assert.equal(accepted.status,202);
  const {runId}=await accepted.json() as {runId:string};
  await p.advance('a',runId);
  const pending=await (await p.request('a',pathFor(runId),{headers:headers(studio)})).json() as FixtureSnapshot;
  assert.ok(pending.approval);const effect=pending.approval.effect;
  assert.equal(effect.intent.destination,'fixture-switch-room');
  const approve=(binding:string)=>p.request('a',decisionPath(pending),{method:'POST',
    headers:{...headers(binding),'idempotency-key':'studio-choice','if-match':'"'+pending.version+'"'},
    body:JSON.stringify({decision:'approve_once',intentDigest:effect.intentDigest})});
  const home=await change(studio,'Home room');
  assert.equal((await approve(studio)).status,412);assert.equal((await approve(home)).status,404);
  assert.equal(ledger(config).length,0);
  const back=await change(home,'Studio');
  assert.equal((await approve(studio)).status,412);
  assert.deepEqual(await (await p.request('a',pathFor(runId),{headers:headers(back)})).json(),pending);
  const decision=await approve(back);assert.equal(decision.status,200);
  assert.deepEqual(await (await approve(back)).json(),await decision.json());
  await p.advance('a',runId);await p.advance('a',runId);
  assert.equal(ledger(config).length,1);assert.equal(ledger(config)[0].target,'fixture-switch-room');
  assert.equal(ledger(config)[0].digest,effect.intentDigest);assert.equal(ledger(config,'b').length,0);
});
