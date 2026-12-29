import assert from 'node:assert/strict';
import {test,type TestContext} from 'node:test';
import {createFixture,owner,selectedId,initial,interval} from './fixture.ts';
import {BODY_LIMIT,parseSpec,parseReview,parseState,parsePreview,type Spec,type Review} from './shape.ts';
async function running(t:TestContext){const fixture=createFixture();let host=await fixture.start();t.after(async()=>{await host.close();});return {fixture,get host(){return host;},async restart(){const {port,session}=host;await host.close();host=await fixture.start(port,session);},request(route:string,method='GET',body?:string,headers:Record<string,string>={}){return fetch(host.url+'/fixture/'+route,{method,...(body===undefined?{}:{body}),headers:{'x-nimmee-fixture-session':host.session,...(method==='POST'?{'Origin':host.url,'Content-Type':'application/json'}:{}),...headers}});}};}
type Running=Awaited<ReturnType<typeof running>>;
async function read(f:Running){const r=await f.request('routine');assert.equal(r.status,200);const text=await r.text();assert.doesNotMatch(text,/private|foreign/u);return parseState(JSON.parse(text));}
async function post(f:Running,route:string,value:unknown){return f.request(route,'POST',JSON.stringify(value));}
async function review(f:Running,spec:Spec,expectedRevision=1){const r=await post(f,'preview',{expectedRevision,spec});assert.equal(r.status,200);const text=await r.text();assert.doesNotMatch(text,/private|foreign/u);const result=parseReview(JSON.parse(text));assert.equal(result.expectedRevision,expectedRevision);assert.deepEqual(result.spec,spec);return result;}
async function save(f:Running,v:Review){return post(f,'save',{expectedRevision:v.expectedRevision,reviewId:v.id});}
const due=(r:Review)=>r.preview.occurrences.map(o=>o.utc);

test('all six calendar rules use existing timezone preview without changing any durable row',async t=>{
  const f=await running(t),before=f.fixture.evidence();assert.deepEqual(await read(f),{revision:1,enabled:true,nextDue:'2024-03-04T09:00:00.000Z',schedule:initial});
  const once=await review(f,parseSpec({rule:{kind:'once',date:'2024-03-04',time:'12:00'},timeZone:'UTC',missed:{kind:'skip'}}));assert.deepEqual(due(once),['2024-03-04T12:00:00.000Z']);
  assert.deepEqual(due(await review(f,interval)),['2024-03-03T07:30:00.000Z','2024-03-03T08:30:00.000Z','2024-03-03T09:30:00.000Z']);
  const weekly=await review(f,parseSpec({rule:{kind:'weekly',isoWeekday:7,time:'02:30'},timeZone:'America/New_York',missed:{kind:'latest',graceSeconds:3600}}));assert.deepEqual(due(weekly),['2024-03-03T07:30:00.000Z','2024-03-17T06:30:00.000Z','2024-03-24T06:30:00.000Z']);assert.deepEqual(weekly.preview.occurrences.map(o=>o.offsetSeconds),[-18000,-14400,-14400]);assert.equal(weekly.preview.gaps,'skip');assert.equal(weekly.preview.folds,'earlier');
  const monthly=await review(f,parseSpec({rule:{kind:'monthly',day:31,time:'09:00'},timeZone:'UTC',missed:{kind:'skip'}}));assert.deepEqual(due(monthly),['2024-03-31T09:00:00.000Z','2024-05-31T09:00:00.000Z','2024-07-31T09:00:00.000Z']);
  const last=await review(f,parseSpec({rule:{kind:'last-day',time:'09:00'},timeZone:'UTC',missed:{kind:'skip'}}));assert.deepEqual(due(last),['2024-03-31T09:00:00.000Z','2024-04-30T09:00:00.000Z','2024-05-31T09:00:00.000Z']);
  const annual=await review(f,parseSpec({rule:{kind:'annual',month:2,day:29,time:'09:00'},timeZone:'UTC',missed:{kind:'skip'}}));assert.deepEqual(due(annual),['2028-02-29T09:00:00.000Z','2032-02-29T09:00:00.000Z','2036-02-29T09:00:00.000Z']);
  assert.deepEqual(due(await review(f,parseSpec({rule:{kind:'once',date:'2024-03-02',time:'12:00'},timeZone:'UTC',missed:{kind:'skip'}}))),[]);
  assert.deepEqual(f.fixture.evidence(),before);
});

test('exact reviewed save, one-use review, durable reopen and explicit pause/resume without backfill',async t=>{
  const f=await running(t),before=f.fixture.evidence(),v=await review(f,interval);assert.deepEqual(f.fixture.evidence(),before);
  const committed=await save(f,v);assert.equal(committed.status,200);assert.deepEqual(parseState(await committed.json()),{revision:2,enabled:true,nextDue:due(v)[0],schedule:interval});assert.equal((await save(f,v)).status,409);assert.equal(f.fixture.evidence().revisions.length,2);
  await f.restart();assert.deepEqual(await read(f),{revision:2,enabled:true,nextDue:'2024-03-03T07:30:00.000Z',schedule:interval});
  const paused=await post(f,'enabled',{expectedRevision:2,enabled:false});assert.equal(paused.status,200);assert.deepEqual(parseState(await paused.json()),{revision:3,enabled:false,nextDue:null,schedule:interval});
  const stale=await post(f,'enabled',{expectedRevision:2,enabled:true});assert.equal(stale.status,409);
  f.fixture.setNow('2024-03-03T11:31:00.000Z');const resumed=await post(f,'enabled',{expectedRevision:3,enabled:true});assert.equal(resumed.status,200);assert.deepEqual(parseState(await resumed.json()),{revision:4,enabled:true,nextDue:'2024-03-03T12:30:00.000Z',schedule:interval});
  await f.restart();assert.equal((await read(f)).revision,4);assert.equal((await read(f)).nextDue,'2024-03-03T12:30:00.000Z');const after=f.fixture.evidence();assert.equal(after.revisions.length,4);assert.deepEqual(after.foreign,before.foreign);assert.deepEqual(after.foreignRevisions,before.foreignRevisions);assert.deepEqual(after.occurrences,[]);assert.deepEqual(after.outbox,[]);
});

test('review replaced by another preview, stale revision and moved trusted clock deny without mutation',async t=>{
  const f=await running(t),before=f.fixture.evidence(),old=await review(f,interval);await review(f,initial);assert.equal((await save(f,old)).status,409);assert.deepEqual(f.fixture.evidence(),before);
  const moving=await review(f,interval);f.fixture.setNow('2024-03-03T08:31:00.000Z');assert.equal((await save(f,moving)).status,409);assert.deepEqual(f.fixture.evidence(),before);
  const stale=await review(f,interval),other=f.fixture.open();try{other.save(owner,selectedId,1,initial,false);}finally{other.close();}const newer=f.fixture.evidence();assert.equal((await save(f,stale)).status,409);assert.deepEqual(f.fixture.evidence(),newer);assert.equal((await read(f)).enabled,false);
});

test('omitted committed response body is not a retry grant; manual read after actual reopen',async t=>{
  const f=await running(t),v=await review(f,interval);f.host.omitNextMutationBody();const omitted=await save(f,v);assert.equal(omitted.status,200);assert.equal(await omitted.text(),'');assert.equal(f.fixture.evidence().routine?.revision_no,2);assert.equal((await save(f,v)).status,409);await f.restart();assert.equal((await read(f)).revision,2);assert.equal(f.fixture.evidence().revisions.length,2);assert.deepEqual(f.fixture.evidence().occurrences,[]);assert.deepEqual(f.fixture.evidence().outbox,[]);
});

test('fixed owner and bounded request validation, current revocation and no unauthorized route',async t=>{
  const f=await running(t),before=f.fixture.evidence(),payload=JSON.stringify({expectedRevision:1,spec:initial});
  assert.equal((await f.request('routine','GET',undefined,{'x-nimmee-fixture-session':'foreign-session'})).status,403);
  assert.equal((await f.request('preview','POST',payload,{'Origin':'https://foreign.invalid'})).status,403);
  assert.equal((await fetch(f.host.url+'/fixture/preview',{method:'POST',headers:{'x-nimmee-fixture-session':f.host.session,'Content-Type':'application/json'},body:payload})).status,403);
  assert.equal((await f.request('preview','POST',payload,{'Content-Type':'text/plain'})).status,415);assert.equal((await f.request('preview','POST','{')).status,422);assert.equal((await f.request('preview','POST','x'.repeat(BODY_LIMIT+1))).status,413);
  assert.equal((await post(f,'preview',{expectedRevision:1,spec:initial,owner:'foreign'})).status,422);assert.equal((await post(f,'preview',{expectedRevision:1,spec:initial,clock:'2020-01-01T00:00:00.000Z'})).status,422);
  assert.equal((await post(f,'preview',{expectedRevision:1,spec:{...initial,timeZone:'Not/AZone'}})).status,422);assert.equal((await post(f,'preview',{expectedRevision:1,spec:{...initial,missed:{kind:'catch-up',graceSeconds:30,limit:17}}})).status,422);
  assert.equal((await post(f,'tick',{expectedRevision:1})).status,404);assert.equal((await post(f,'save',{expectedRevision:1,reviewId:'00000000-0000-0000-0000-000000000000'})).status,409);
  const v=await review(f,interval);f.fixture.setAllowed(false);assert.equal((await f.request('routine')).status,403);assert.equal((await save(f,v)).status,403);assert.equal((await post(f,'enabled',{expectedRevision:1,enabled:false})).status,403);
  f.fixture.setAllowed(true);assert.equal((await save(f,v)).status,409);assert.deepEqual(f.fixture.evidence(),before);assert.equal((await fetch(f.host.url+'/fixture.ts')).status,404);
});

test('view shape rejects inconsistent paused due pointer, hidden fields and wrong offset',()=>{
  assert.throws(()=>parseState({revision:1,enabled:false,nextDue:'2024-03-04T09:00:00.000Z',schedule:initial}));assert.throws(()=>parseState({revision:1,enabled:true,nextDue:null,schedule:initial,owner:'private'}));
  assert.throws(()=>parsePreview({timeZone:'UTC',gaps:'skip',folds:'earlier',occurrences:[{utc:'2024-03-04T09:00:00.000Z',local:'2024-03-04T09:00:00.000',offsetSeconds:3600}]}));
});
