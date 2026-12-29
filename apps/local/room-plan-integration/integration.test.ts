import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {test,type TestContext} from 'node:test';
import {createFixture,owner,roomId,messageId,agents} from './fixture.ts';
import {startFixture} from './server.ts';
import type {Broker} from '../room-routing/index.ts';
import {BODY_LIMIT,RESPONSE_LIMIT,parseState,parsePlan,parseResult,type State,type Plan} from './shape.ts';
async function running(t:TestContext){const fixture=createFixture();let host=await fixture.start();t.after(async()=>{await host.close();});return {fixture,get host(){return host;},async restart(){const {port,session}=host;await host.close();host=await fixture.start(port,session);},request(method='GET',body?:string,headers:Record<string,string>={}){return fetch(host.url+'/fixture/plan',{method,...(body===undefined?{}:{body}),headers:{'x-nimmee-fixture-session':host.session,...(method==='POST'?{Origin:host.url,'Content-Type':'application/json'}:{}),...headers}});}};}
type Running=Awaited<ReturnType<typeof running>>;type Evidence=ReturnType<Running['fixture']['evidence']>;
const command=(s:State,key:string):Plan=>({observationId:s.observationId,expectedRevision:s.revision,key});
async function read(f:Running){const r=await f.request();assert.equal(r.status,200);const text=await r.text();assert.ok(Buffer.byteLength(text)<=RESPONSE_LIMIT);assert.doesNotMatch(text,/private-|foreign-|Hidden synthetic agent|requester|roster|hints/u);return parseState(JSON.parse(text));}
async function post(f:Running,value:unknown){return f.request('POST',JSON.stringify(value));}
async function plan(f:Running,s:State,key:string){const r=await post(f,command(s,key));assert.equal(r.status,200);const text=await r.text();assert.ok(Buffer.byteLength(text)<=RESPONSE_LIMIT);assert.doesNotMatch(text,/private-|foreign-|Hidden synthetic agent|requester|roster|hints/u);const result=parseResult(JSON.parse(text));assert.equal(result.continuation,'created');return result.state;}
function untouched(before:Evidence,after:Evidence){assert.deepEqual(after.foreignHeads,before.foreignHeads);assert.deepEqual(after.foreignVersions,before.foreignVersions);assert.deepEqual(after.foreignReceipts,before.foreignReceipts);}
function semantic(s:State){const {observationId:_,...rest}=s;return rest;}

test('missing view is no write; native lead plan and exact actual receipt after close/reopen',async t=>{
  const f=await running(t),before=f.fixture.evidence(),empty=await read(f);assert.deepEqual(semantic(empty),{mode:'lead',kind:'missing',revision:null,decision:null});assert.deepEqual(f.fixture.evidence(),before);
  const saved=await plan(f,empty,'lead-first');assert.deepEqual(semantic(saved),{mode:'lead',kind:'current',revision:1,decision:{kind:'assigned',method:'lead',reason:'configured-lead',owner:'Agent A',recipients:['Agent A']}});assert.equal(f.fixture.evidence().versions.length,1);assert.equal(f.fixture.evidence().receipts.length,1);assert.equal((await post(f,command(empty,'lead-first'))).status,409);
  await f.restart();assert.deepEqual(semantic(await read(f)),semantic(saved));const recorded=f.fixture.evidence(),native=f.fixture.open();try{const replay=native.plan(owner,{roomId,messageId,expectedRevision:null,key:'lead-first'});assert.equal(replay.continuation,'replayed');assert.equal(replay.revision,1);assert.throws(()=>native.plan(owner,{roomId,messageId,expectedRevision:1,key:'lead-first'}),/key_reused/u);}finally{native.close();}assert.deepEqual(f.fixture.evidence(),recorded);untouched(before,recorded);
});
test('five existing routing choices, explicit precedence and safe fallback/unassigned persist only on deliberate replan',async t=>{
  const f=await running(t),before=f.fixture.evidence(),lead=await plan(f,await read(f),'mode-lead');assert.equal(lead.decision.kind,'assigned');const first=f.fixture.evidence();
  f.fixture.change({mode:'everyone'});const stale=await read(f);assert.deepEqual(semantic(stale),{mode:'everyone',kind:'stale',revision:1,decision:null});assert.deepEqual(f.fixture.evidence(),first);const all=await plan(f,stale,'mode-everyone');assert.deepEqual(all.decision,{kind:'assigned',method:'everyone',reason:'eligible-group',owner:'Agent A',recipients:['Agent A','Agent B','Agent <C>']});
  f.fixture.change({mode:'mention-only',mentions:[]});const mentions=await plan(f,await read(f),'mode-mention');assert.deepEqual(mentions.decision,{kind:'unassigned',reason:'mention-required'});
  f.fixture.change({mode:'automatic',hints:[{id:agents.b,confidence:900},{id:agents.c,confidence:800}],mentions:[]});const automatic=await plan(f,await read(f),'mode-auto');assert.deepEqual(automatic.decision,{kind:'assigned',method:'automatic',reason:'unique-confident',owner:'Agent B',recipients:['Agent B']});
  f.fixture.change({mentions:[agents.c,agents.b,agents.c],hints:[{id:agents.a,confidence:990}]});const explicit=await plan(f,await read(f),'mode-explicit');assert.deepEqual(explicit.decision,{kind:'assigned',method:'explicit',reason:'explicit-mentions',owner:'Agent <C>',recipients:['Agent <C>','Agent B']});
  f.fixture.change({mentions:[],hints:[{id:agents.b,confidence:900},{id:agents.c,confidence:900}]});const fallback=await plan(f,await read(f),'mode-fallback');assert.deepEqual(fallback.decision,{kind:'assigned',method:'lead-fallback',reason:'tied-hint',owner:'Agent A',recipients:['Agent A']});
  f.fixture.change({mentions:[agents.hidden],hints:[{id:agents.a,confidence:990}]});const blocked=await plan(f,await read(f),'mode-blocked');assert.deepEqual(blocked.decision,{kind:'unassigned',reason:'explicit-blocked'});assert.equal(blocked.revision,7);
  const after=f.fixture.evidence();assert.equal(after.versions.length,7);assert.equal(after.receipts.length,7);assert.deepEqual(after.versions[0],first.versions[0]);untouched(before,after);const native=f.fixture.open();try{assert.throws(()=>native.plan(owner,{roomId,messageId,expectedRevision:null,key:'mode-lead'}),/stale_route/u);}finally{native.close();}assert.deepEqual(f.fixture.evidence(),after);await f.restart();assert.deepEqual(semantic(await read(f)),semantic(blocked));
});
test('stale observations, current plan permission and native-call metadata drift cannot create a plan',async t=>{
  const f=await running(t),before=f.fixture.evidence(),old=await read(f),latest=await read(f);assert.notEqual(old.observationId,latest.observationId);assert.equal((await post(f,command(old,'old-observation'))).status,409);assert.deepEqual(f.fixture.evidence(),before);
  const shown=await read(f);f.fixture.change({mode:'everyone'});assert.equal((await post(f,command(shown,'changed-facts'))).status,409);assert.deepEqual(f.fixture.evidence(),before);
  const visible=await read(f);f.fixture.setPlanAllowed(false);assert.equal((await post(f,command(visible,'plan-denied'))).status,403);assert.deepEqual(f.fixture.evidence(),before);f.fixture.setPlanAllowed(true);
  const observed=await read(f);f.fixture.driftAtNativePlan({mode:'mention-only'});assert.equal((await post(f,command(observed,'drift-native'))).status,403);assert.deepEqual(f.fixture.evidence(),before);
  const permitted=await read(f);f.fixture.setInspectAllowed(false);assert.equal((await f.request()).status,403);assert.equal((await post(f,command(permitted,'inspect-denied'))).status,403);f.fixture.setInspectAllowed(true);assert.equal((await post(f,command(permitted,'obsolete-after-regrant'))).status,409);assert.deepEqual(f.fixture.evidence(),before);
});
test('post-admission inspection revocation withholds actual inert committed result and old projection',async t=>{
  const f=await running(t),empty=await read(f),before=f.fixture.evidence();f.fixture.revokeInspectAtNativePlan();const refused=await post(f,command(empty,'commit-withheld'));assert.equal(refused.status,403);assert.deepEqual(await refused.json(),{code:'unavailable'});const committed=f.fixture.evidence();assert.equal(committed.versions.length,1);assert.equal(committed.receipts.length,1);assert.equal((await f.request()).status,403);assert.deepEqual(f.fixture.evidence(),committed);f.fixture.setInspectAllowed(true);await f.restart();const restored=await read(f);assert.equal(restored.kind,'current');assert.equal(restored.revision,1);untouched(before,committed);
});
test('omitted committed body does not grant a repeat; actual current plan recovered by manual read',async t=>{
  const f=await running(t),empty=await read(f);f.host.omitNextMutationBody();const result=await post(f,command(empty,'omitted'));assert.equal(result.status,200);assert.equal(await result.text(),'');const committed=f.fixture.evidence();assert.equal(committed.versions.length,1);assert.equal(committed.receipts.length,1);assert.equal((await post(f,command(empty,'omitted'))).status,409);await f.restart();assert.equal((await read(f)).revision,1);assert.deepEqual(f.fixture.evidence(),committed);
});
test('admitted session, bounded input and no client role/room/agent/classifier or dispatch route',async t=>{
  const f=await running(t),before=f.fixture.evidence();assert.equal((await fetch(f.host.url+'/')).status,403);const page=await fetch(f.host.url+'/',{headers:{'x-nimmee-fixture-session':f.host.session}});assert.equal(page.status,200);assert.match(page.headers.get('cache-control')??'',/no-store/u);assert.ok((await page.text()).includes('<meta name="nimmee-fixture-session" content="'+f.host.session+'">'));assert.ok(!(await(await fetch(f.host.url+'/panel.ts')).text()).includes(f.host.session));
  const shown=await read(f),body=JSON.stringify(command(shown,'test'));assert.equal((await f.request('GET',undefined,{'x-nimmee-fixture-session':'foreign-session'})).status,403);assert.equal((await f.request('POST',body,{Origin:'https://foreign.invalid'})).status,403);assert.equal((await fetch(f.host.url+'/fixture/plan',{method:'POST',headers:{'x-nimmee-fixture-session':f.host.session,'Content-Type':'application/json'},body})).status,403);assert.equal((await f.request('POST',body,{'Content-Type':'text/plain'})).status,415);assert.equal((await f.request('POST','{')).status,422);assert.equal((await f.request('POST','x'.repeat(BODY_LIMIT+1))).status,413);
  for(const extra of [{roomId:'foreign'},{messageId:'foreign'},{actorId:'foreign'},{mode:'everyone'},{roster:[]},{hints:[]},{recipient:'agent'}])assert.equal((await post(f,{...command(await read(f),'invalid'),...extra})).status,422);
  const fresh=await read(f);assert.equal((await post(f,{...command(fresh,'wrong-revision'),expectedRevision:1})).status,409);assert.equal((await post(f,{...command(await read(f),'wrong-observation'),observationId:randomUUID()})).status,409);assert.equal((await fetch(f.host.url+'/fixture/dispatch',{method:'POST',headers:{'x-nimmee-fixture-session':f.host.session,Origin:f.host.url,'Content-Type':'application/json'},body})).status,404);assert.deepEqual(f.fixture.evidence(),before);
});
test('portable exact plan projection refuses raw identifiers and malformed recipient/reason combinations',()=>{
  const observationId='00000000-0000-4000-8000-000000000001',valid={observationId,mode:'lead',kind:'current',revision:1,decision:{kind:'assigned',method:'lead',reason:'configured-lead',owner:'Agent A',recipients:['Agent A']}};
  assert.deepEqual(parseState(valid),valid);assert.throws(()=>parseState({...valid,roomId:'private'}));assert.throws(()=>parseState({...valid,kind:'stale'}));assert.throws(()=>parseState({...valid,decision:{...valid.decision,reason:'low-confidence'}}));assert.throws(()=>parseState({...valid,decision:{...valid.decision,owner:'Agent B'}}));assert.throws(()=>parseState({...valid,decision:{...valid.decision,recipients:['Agent A','Agent A']}}));assert.throws(()=>parsePlan({observationId,expectedRevision:null,key:'ok',roomId:'private'}));
});

test('inner inspect must use the same current accepted capture before releasing a saved responder',async t=>{
  const fixture=createFixture(),native=fixture.open();
  try{
    const created=native.plan(owner,{roomId,messageId,expectedRevision:null,key:'inspect-fence-seed'});
    assert.equal(created.continuation,'created');assert.equal(created.revision,1);
    assert.equal(created.decision.kind,'assigned');
    if(created.decision.kind!=='assigned')throw new Error('Expected initial responder');
    assert.deepEqual(created.decision.recipients,[agents.a]);
  }finally{native.close();}
  const obsolete=fixture.broker.accepted(owner,roomId,messageId,'inspect');assert.ok(obsolete);
  fixture.change({leadId:agents.b,roster:obsolete.roster.map(candidate=>candidate.id===agents.a?{...candidate,allowed:false}:candidate)});
  const current=fixture.broker.accepted(owner,roomId,messageId,'inspect');assert.ok(current);
  assert.notEqual(current.routingRevision,obsolete.routingRevision);
  assert.equal(current.roster.find(candidate=>candidate.id===agents.a)?.allowed,false);
  const stored=fixture.evidence();
  let inspectCalls=0,inject=true;
  const broker:Broker={accepted(s,r,m,operation){
    const visible=fixture.broker.accepted(s,r,m,operation);
    if(!visible)return null;
    if(operation==='inspect'&&inject&&++inspectCalls===3)return obsolete;
    return visible;
  }};
  const labels=new Map<string,string>([[agents.a,'Agent A'],[agents.b,'Agent B'],[agents.c,'Agent <C>']]);
  const host=await startFixture({path:fixture.path,scope:owner,roomId,messageId,broker,labelFor:id=>labels.get(id)});
  t.after(async()=>{await host.close();});
  const request=(method='GET',body?:string)=>fetch(host.url+'/fixture/plan',{method,headers:{'x-nimmee-fixture-session':host.session,...(method==='POST'?{Origin:host.url,'Content-Type':'application/json'}:{})},...(body===undefined?{}:{body})});
  const denied=await request(),body=await denied.text();
  assert.deepEqual(fixture.evidence(),stored);
  assert.deepEqual({status:denied.status,obsoleteLabelVisible:body.includes('Agent A')},{status:403,obsoleteLabelVisible:false},'Current outer capture disagreed with inner native inspect; no previous responder may be projected');
  assert.deepEqual(JSON.parse(body),{code:'unavailable'});assert.equal(inspectCalls,3);
  inject=false;
  const stable=await request();assert.equal(stable.status,200);const stableBody=await stable.text();assert.doesNotMatch(stableBody,/Agent A|private-agent-/u);
  const stale=parseState(JSON.parse(stableBody));assert.deepEqual(semantic(stale),{mode:'lead',kind:'stale',revision:1,decision:null});assert.deepEqual(fixture.evidence(),stored);
  const replanned=await request('POST',JSON.stringify(command(stale,'fresh-inspect-fence')));assert.equal(replanned.status,200);
  const saved=parseResult(await replanned.json());assert.equal(saved.continuation,'created');assert.equal(saved.state.revision,2);
  assert.deepEqual(saved.state.decision,{kind:'assigned',method:'lead',reason:'configured-lead',owner:'Agent B',recipients:['Agent B']});
  const after=fixture.evidence();assert.equal(after.versions.length,2);assert.equal(after.receipts.length,2);assert.deepEqual(after.versions[0],stored.versions[0]);untouched(stored,after);
});
