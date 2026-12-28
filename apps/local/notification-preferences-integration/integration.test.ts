import assert from 'node:assert/strict';
import {test,type TestContext} from 'node:test';
import {createFixture,defaults,selected,owner} from './fixture.ts';
import {parseState,parseSaved,BODY_LIMIT,type Save} from './shape.ts';
async function running(t:TestContext){const fixture=createFixture();let host=await fixture.start();t.after(async()=>{await host.close();});return {fixture,get host(){return host;},async restart(){const {port,session}=host;await host.close();host=await fixture.start(port,session);},request(method='GET',body?:string,headers:Record<string,string>={}){return fetch(host.url+'/fixture/preferences',{method,...(body===undefined?{}:{body}),headers:{'x-nimmee-fixture-session':host.session,...(method==='POST'?{'Origin':host.url,'Content-Type':'application/json'}:{}),...headers}});}};}
const save=(expectedRevision:number,key:string,settings=selected):Save=>({expectedRevision,key,settings});
const requestBody=(value:unknown)=>JSON.stringify(value);
async function read(f:Awaited<ReturnType<typeof running>>){const r=await f.request();assert.equal(r.status,200);const text=await r.text();assert.doesNotMatch(text,/private-|foreign-/u);return parseState(JSON.parse(text));}
async function submit(f:Awaited<ReturnType<typeof running>>,value:Save){const r=await f.request('POST',requestBody(value));assert.equal(r.status,200);const text=await r.text();assert.doesNotMatch(text,/private-|foreign-/u);return parseSaved(JSON.parse(text));}

test('native local service preferences, current private Today order and privacy survive actual close/reopen',async t=>{
  const f=await running(t),before=f.fixture.evidence();assert.equal(before.receipts,0);
  assert.deepEqual(await read(f),{revision:0,settings:defaults,today:{quiet:false,labels:[]}});
  const command=save(0,'save-one'),first=await submit(f,command);
  assert.deepEqual(first,{savedRevision:1,state:{revision:1,settings:selected,today:{quiet:false,labels:['Deadline','Reply','Next step']}}});
  assert.deepEqual(await submit(f,command),first);assert.equal(f.fixture.evidence().receipts,1);
  await f.restart();assert.deepEqual(await read(f),first.state);assert.deepEqual(await submit(f,command),first);
  const quiet=await submit(f,save(1,'save-two',{...selected,preview:'generic',quietHours:{timeZone:'UTC',startMinute:660,endMinute:780}}));
  assert.deepEqual(quiet.state.today,{quiet:true,labels:[]});
  const generic=await submit(f,save(2,'save-three',{...selected,preview:'generic',attentionLimit:2,sound:true}));
  assert.deepEqual(generic.state.today,{quiet:false,labels:['Notification','Notification']});assert.equal(generic.state.settings.sound,true);
  const after=f.fixture.evidence();assert.equal(after.receipts,3);assert.deepEqual(after.events,before.events);assert.deepEqual(after.foreignPreferences,before.foreignPreferences);
});

test('stale revision, omitted committed response body, exact restart replay and newer current state remain distinct',async t=>{
  const f=await running(t),before=f.fixture.evidence(),independent=f.fixture.open();
  try{independent.setPreferences(owner,0,'independent-change',{...selected,attentionLimit:1});}finally{independent.close();}
  const rejected=await f.request('POST',requestBody(save(0,'stale-save')));assert.equal(rejected.status,409);assert.deepEqual(await rejected.json(),{code:'conflict'});assert.equal(f.fixture.evidence().receipts,1);
  const command=save(1,'unknown-save',{...selected,attentionLimit:2});f.host.omitNextSaveBody();const omitted=await f.request('POST',requestBody(command));assert.equal(omitted.status,200);assert.equal(await omitted.text(),'');
  assert.equal(f.fixture.evidence().ownerPreferences?.revision,2);assert.equal(f.fixture.evidence().receipts,2);
  await f.restart();const exact=await submit(f,command);assert.equal(exact.savedRevision,2);assert.equal(exact.state.revision,2);assert.equal(f.fixture.evidence().receipts,2);
  await submit(f,save(2,'later-save',{...selected,attentionLimit:0}));const old=await submit(f,command);assert.equal(old.savedRevision,2);assert.equal(old.state.revision,3);assert.deepEqual(old.state.today.labels,[]);
  assert.equal((await f.request('POST',requestBody({...command,settings:{...selected,attentionLimit:1}}))).status,409);
  const after=f.fixture.evidence();assert.equal(after.receipts,3);assert.deepEqual(after.events,before.events);assert.deepEqual(after.foreignPreferences,before.foreignPreferences);
});

test('fixed member/session and read/write authority fences, bounded strict request shape, no side effects or private fields',async t=>{
  const f=await running(t),before=f.fixture.evidence(),valid=requestBody(save(0,'should-not-write'));
  assert.equal((await f.request('GET',undefined,{'x-nimmee-fixture-session':'foreign-session'})).status,403);
  assert.equal((await f.request('POST',valid,{'Origin':'https://foreign.invalid'})).status,403);
  assert.equal((await f.request('POST',valid,{'Content-Type':'text/plain'})).status,415);
  assert.equal((await f.request('POST','{')).status,422);
  assert.equal((await f.request('POST','x'.repeat(BODY_LIMIT+1))).status,413);
  assert.equal((await f.request('POST',requestBody({...save(0,'scope'),memberId:'foreign-member-private'}))).status,422);
  assert.equal((await f.request('POST',requestBody(save(0,'bad-zone',{...selected,quietHours:{timeZone:'Invalid/Zone',startMinute:2,endMinute:3}})))).status,422);
  assert.equal((await f.request('POST',requestBody(save(0,'duplicate-category',{...selected,categories:['idea','idea']})))).status,422);
  f.fixture.setWrite(false);assert.equal((await f.request('POST',valid)).status,403);assert.equal((await read(f)).revision,0);
  f.fixture.setWrite(true);f.fixture.setRead(false);assert.equal((await f.request()).status,403);assert.equal((await f.request('POST',valid)).status,403);
  f.fixture.setRead(true);assert.deepEqual(f.fixture.evidence(),before);
  const staticPage=await fetch(f.host.url+'/');assert.match(staticPage.headers.get('content-security-policy')??'',/connect-src 'self'/u);
  assert.equal((await fetch(f.host.url+'/fixture.ts')).status,404);assert.equal((await read(f)).revision,0);
});

test('browser-facing state validators allow only exact bounded projection and reject inconsistent receipts',()=>{
  const initial={revision:0,settings:defaults,today:{quiet:false,labels:[]}};
  assert.deepEqual(parseState(initial),initial);
  assert.throws(()=>parseState({...initial,memberId:'private'}));assert.throws(()=>parseState({...initial,today:{quiet:false,labels:[],source:'private'}}));
  assert.throws(()=>parseState({revision:1,settings:{...selected,preview:'generic'},today:{quiet:false,labels:['Deadline']}}));
  assert.throws(()=>parseState({revision:1,settings:selected,today:{quiet:true,labels:['Deadline']}}));
  assert.throws(()=>parseState({revision:1,settings:selected,today:{quiet:false,labels:['Deadline','Reply','Next step','Idea']}}));
  assert.throws(()=>parseSaved({savedRevision:1,state:initial}));
});
