import assert from 'node:assert/strict';
import {rmSync} from 'node:fs';
import {join} from 'node:path';
import {test,type TestContext} from 'node:test';
import {LocalJournal} from '../src/journal.ts';
import {createFixtureHost} from './host.ts';
import {createFixture} from './runner.ts';
import {startFixtureServer} from './server.ts';
import {fixtureDirectoryWireBytes,type FixtureDirectoryOptions,type FixtureDirectory,type FixtureDirectoryPage} from './directory.ts';
const fixtureThread='fixture-room-a',otherThread='synthetic-room-other',emptyThread='synthetic-room-empty',fixtureAgent='fixture-agent-a';
const other={thread:otherThread,agent:fixtureAgent,label:'Other room'},empty={thread:emptyThread,agent:fixtureAgent,label:'Empty room'};
const messageInput=(id:string,agent:string,text:string)=>({id,parts:[{kind:'text',text}],mentions:[agent]});
function seed(config:ReturnType<typeof createFixture>,tenant:'a'|'b',fill:(j:LocalJournal)=>void){
  const j=new LocalJournal(join(config.directory,`journal-${tenant}.sqlite`),`fixture-workspace-${tenant}`,`fixture-owner-${tenant}`);
  try{fill(j);}finally{j.close();}
}
function create(j:LocalJournal,thread:string,id:string,text:string,agent=fixtureAgent){return j.create(thread,`key-${id}`,messageInput(id,agent,text));}
async function serve(t:TestContext,config:ReturnType<typeof createFixture>,options:FixtureDirectoryOptions={}){
  const host=createFixtureHost(config.directory,config.tokens,options),server=await startFixtureServer(host);
  let closed=false;const close=async()=>{if(closed)return;closed=true;await server.close();host.close();};
  t.after(close);
  const origin=`http://127.0.0.1:${server.port}`;
  const req=(path:string,tenant?:'a'|'b',init?:RequestInit)=>fetch(origin+path,{...init,headers:{origin,...(tenant?{'x-nimmee-fixture-session':config.tokens[tenant==='a'?0:1]}:{}),...init?.headers}});
  return {host,req,close};
}
const base='/fixture/directory';
const pagePath=(handle:string,cursor?:string)=>`${base}/${handle}/messages${cursor?`/${cursor}`:''}`;
const listing=async(r:Response)=>{assert.equal(r.status,200);assert.equal(r.headers.get('cache-control'),'no-store');return await r.json() as FixtureDirectory;};
const page=async(r:Response)=>{
  assert.equal(r.status,200);assert.equal(r.headers.get('cache-control'),'no-store');const body=await r.text();
  assert.ok(Buffer.byteLength(body)<=fixtureDirectoryWireBytes);
  assert.equal(r.headers.get('content-length'),String(Buffer.byteLength(body)));return JSON.parse(body) as FixtureDirectoryPage;
};
const missing=async(r:Response)=>{assert.equal(r.status,404);assert.deepEqual(await r.json(),{code:'not_found'});};
test('directory exposes only explicit granted pairs and accepted messages, including empty same-agent room and separate owner',async t=>{
  const config=createFixture();
  let boundRun='';const original='  Exact <literal> text\nनमस्ते  ';
  seed(config,'a',j=>{
    boundRun=create(j,fixtureThread,'bound-one',original).id;
    create(j,otherThread,'in-other','other text');
    create(j,otherThread,'wrong-agent','excluded','non-granted-agent');
    create(j,'synthetic-not-granted','wrong-thread','not a grant');
  });
  seed(config,'b',j=>{create(j,'fixture-room-b','second-owner','different owner','fixture-agent-b');});
  const {host,req}=await serve(t,config,{rooms:{a:[other,empty]}});
  t.after(()=>rmSync(config.directory,{recursive:true,force:true}));
  assert.equal((await req(base)).status,401);
  const evidence=host.evidence('a',boundRun);
  const a=await listing(await req(base,'a')),b=await listing(await req(base,'b'));
  assert.deepEqual(Object.keys(a).sort(),['currentRoomHandle','rooms']);
  assert.deepEqual(a.rooms.map(r=>r.label),['Current room','Other room','Empty room']);assert.equal(b.rooms.length,1);
  assert.equal(a.currentRoomHandle,a.rooms[0].handle);assert.equal(new Set(a.rooms.map(r=>r.handle)).size,3);
  for(const room of [...a.rooms,...b.rooms]){assert.deepEqual(Object.keys(room).sort(),['handle','label']);assert.match(room.handle,/^[0-9a-f]{64}$/);}
  const bound=await page(await req(pagePath(a.currentRoomHandle),'a'));
  assert.deepEqual(Object.keys(bound).sort(),['continuation','messages','roomHandle']);assert.equal(bound.roomHandle,a.currentRoomHandle);
  const first=bound.messages[0];assert.equal(bound.messages.length,1);assert.deepEqual(Object.keys(first).sort(),['author','createdAt','messageId','status','text']);
  assert.deepEqual(first,{messageId:'bound-one',author:'member',text:original,createdAt:first.createdAt,status:{state:'queued',changedAt:first.createdAt}});
  assert.deepEqual((await page(await req(pagePath(a.rooms[1].handle),'a'))).messages.map(m=>m.messageId),['in-other']);
  assert.deepEqual(await page(await req(pagePath(a.rooms[2].handle),'a')),{roomHandle:a.rooms[2].handle,messages:[],continuation:null});
  assert.deepEqual((await page(await req(pagePath(b.currentRoomHandle),'b'))).messages.map(m=>m.messageId),['second-owner']);
  await missing(await req(pagePath(a.rooms[1].handle),'b'));await missing(await req(pagePath(b.currentRoomHandle),'a'));
  await missing(await req(pagePath('0'.repeat(64)),'a'));await missing(await req(pagePath(otherThread),'a'));
  await missing(await req(pagePath(a.rooms[1].handle),'a',{method:'POST'}));
  assert.deepEqual(host.evidence('a',boundRun),evidence);assert.equal(evidence.providerCount,0);
});
test('HTTP continuations are pair/principal bound, escaped-byte bounded, anchored across inserts, and fail closed on drift',async t=>{
  const config=createFixture();
  const escaped='\u0001'.repeat(7800)+'!';let originalRun='';
  seed(config,'a',j=>{for(let i=1;i<=6;i++){const r=create(j,otherThread,`m-${i}`,escaped);if(i===1)originalRun=r.id;}});
  const {req}=await serve(t,config,{rooms:{a:[other]}});
  t.after(()=>rmSync(config.directory,{recursive:true,force:true}));
  const a=await listing(await req(base,'a')),b=await listing(await req(base,'b')),handle=a.rooms[1].handle;
  const first=await page(await req(pagePath(handle),'a'));assert.ok(first.continuation);assert.equal(first.messages.length,2);
  assert.deepEqual(first.messages.map(m=>m.messageId),['m-6','m-5']);assert.ok(first.messages.every(m=>m.text===escaped));
  await missing(await req(pagePath(a.currentRoomHandle,first.continuation),'a'));
  await missing(await req(pagePath(b.currentRoomHandle,first.continuation),'b'));
  seed(config,'a',j=>{create(j,otherThread,'new-after-anchor','not part of anchored pages');});
  const second=await page(await req(pagePath(handle,first.continuation),'a'));assert.deepEqual(second.messages.map(m=>m.messageId),['m-4','m-3']);
  assert.ok(second.continuation);
  seed(config,'a',j=>{j.cancel(originalRun,'change-version','1');});
  const drift=await req(pagePath(handle,second.continuation),'a');assert.equal(drift.status,412);assert.deepEqual(await drift.json(),{code:'version_conflict'});
  await missing(await req(pagePath(handle),'a'));
});
test('directory grant retires on refresh, exact 30-second deadline and trusted revocation',async t=>{
  const config=createFixture();
  let mono=100;const {host,req}=await serve(t,config,{rooms:{a:[empty]},monotonicNow:()=>mono});
  t.after(()=>rmSync(config.directory,{recursive:true,force:true}));
  const a=await listing(await req(base,'a'));const refreshed=await listing(await req(base,'a'));
  await missing(await req(pagePath(a.currentRoomHandle),'a'));
  mono=30_099;assert.deepEqual((await page(await req(pagePath(refreshed.rooms[1].handle),'a'))).messages,[]);
  mono=30_100;await missing(await req(pagePath(refreshed.currentRoomHandle),'a'));
  const fresh=await listing(await req(base,'a'));host.revokeDirectory('a');
  await missing(await req(pagePath(fresh.currentRoomHandle),'a'));await missing(await req(base,'a'));
  assert.equal((await req('/fixture/context','a')).status,200);assert.equal((await listing(await req(base,'b'))).rooms.length,1);
});

test('late expiry and grant retirement during read fencing, restart cannot use old handles',async t=>{
  const config=createFixture();let checks=0,mode:'normal'|'expire'|'revoke'='normal';
  const first=await serve(t,config,{rooms:{a:[empty]},monotonicNow:()=>{
    if(mode!=='normal'&&++checks===2){if(mode==='revoke')first.host.revokeDirectory('a');return mode==='expire'?30_100:100;}
    return 100;
  }});
  const a=await listing(await first.req(base,'a'));
  mode='expire';await missing(await first.req(pagePath(a.currentRoomHandle),'a'));
  const config2=createFixture();let revChecks=0,revoking=false;
  const second=await serve(t,config2,{monotonicNow:()=>{if(revoking&&++revChecks===2)second.host.revokeDirectory('a');return 100;}});
  const before=await listing(await second.req(base,'a'));revoking=true;
  await missing(await second.req(pagePath(before.currentRoomHandle),'a'));
  await second.close();const restarted=await serve(t,config2);await missing(await restarted.req(pagePath(before.currentRoomHandle),'a'));
  const fresh=await listing(await restarted.req(base,'a'));assert.notEqual(fresh.currentRoomHandle,before.currentRoomHandle);
  t.after(()=>{rmSync(config.directory,{recursive:true,force:true});rmSync(config2.directory,{recursive:true,force:true});});
});
test('explicit switch fences old sends across A-B-A, restart, expiry and grant retirement',async t=>{
  const config=createFixture();
  let clock=1;
  const options={rooms:{a:[{...other,writable:true},empty]},monotonicNow:()=>clock};
  const {req,host,close}=await serve(t,config,options);
  const context=async()=>await (await req('/fixture/context','a')).json() as {binding:string;scope:{thread:string;revision:string}};
  const a=await context();
  const headers=(binding:string)=>({'x-nimmee-room-binding':binding});
  const list=(binding:string)=>req(base,'a',{headers:headers(binding)}).then(listing);
  const post=(binding:string,body='{}')=>({method:'POST',headers:{...headers(binding),'content-type':'application/json','idempotency-key':'switch-test'},body});
  const activate=(binding:string,handle:string)=>req(base+'/'+handle+'/activate','a',post(binding));
  const append=(binding:string)=>req('/fixture/append','a',post(binding,JSON.stringify(messageInput('member-one',fixtureAgent,'Only in other room'))));
  const first=await list(a.binding);
  assert.equal(first.rooms[1].canActivate,true);assert.equal(first.rooms[2].canActivate,undefined);
  await missing(await activate(a.binding,first.rooms[2].handle));
  assert.equal((await req('/fixture/append','a',{method:'POST'})).status,412);
  assert.equal((await req(base+'/'+first.rooms[1].handle+'/activate','b',post(a.binding))).status,412);
  const switches=await Promise.all([activate(a.binding,first.rooms[1].handle),activate(a.binding,first.rooms[1].handle)]);
  assert.deepEqual(switches.map(x=>x.status).sort(),[200,412]);
  const b=await context();
  assert.equal(b.scope.thread,otherThread);assert.equal(b.scope.revision,'2');assert.notEqual(a.binding,b.binding);
  const second=await list(b.binding);
  assert.equal((await append(a.binding)).status,412);
  const accepted=await append(b.binding);assert.equal(accepted.status,202);
  const run=await accepted.json() as {runId:string};
  assert.deepEqual(await (await append(b.binding)).json(),run);
  const read=async(handle:string)=>page(await req(pagePath(handle),'a',{headers:headers(b.binding)}));
  assert.deepEqual((await read(second.currentRoomHandle)).messages.map(m=>m.text),['Only in other room']);
  assert.deepEqual((await read(second.rooms[1].handle)).messages,[]);
  assert.equal((await activate(b.binding,second.rooms[1].handle)).status,200);
  const home=await context();assert.equal(home.scope.thread,fixtureThread);assert.equal(home.scope.revision,'3');
  await list(home.binding);
  assert.equal((await append(a.binding)).status,412);
  await missing(await req('/fixture/run/'+run.runId,'a',{headers:headers(home.binding)}));
  clock+=30_000;await missing(await append(home.binding));
  await list(home.binding);host.revokeDirectory('a');await missing(await append(home.binding));
  await close();
  const restarted=await serve(t,config,options);
  assert.equal((await restarted.req(base,'a',{headers:headers(home.binding)})).status,412);
  const fresh=await (await restarted.req('/fixture/context','a')).json() as {binding:string};
  const again=await listing(await restarted.req(base,'a',{headers:headers(fresh.binding)}));
  const restored=await page(await restarted.req(pagePath(again.rooms[1].handle),'a',{headers:headers(fresh.binding)}));
  assert.deepEqual(restored.messages.map(m=>m.text),['Only in other room']);
});
test('a send paused after authorization cannot land after a concurrent room switch',async t=>{
  const config=createFixture();
  const host=createFixtureHost(config.directory,config.tokens,{rooms:{a:[{...other,writable:true}]}});
  let started!:()=>void;
  const authorized=new Promise<void>(resolve=>{started=resolve;});
  const server=await startFixtureServer({...host,authorized(token){host.authorized(token);started();}});
  t.after(async()=>{await server.close();host.close();});
  const origin='http://127.0.0.1:'+server.port;
  const session=config.tokens[0],binding=host.context(session).binding!;
  const directory=host.directory(session);
  const {request}=await import('node:http');
  const headers={origin,'x-nimmee-fixture-session':session,'x-nimmee-room-binding':binding,'content-type':'application/json','idempotency-key':'delayed-append'};
  const payload=JSON.stringify(messageInput('late-member',fixtureAgent,'Not delivered'));
  const delayed=request(origin+'/fixture/append',{method:'POST',headers:{...headers,'content-length':Buffer.byteLength(payload)}});
  const status=new Promise<number|undefined>((resolve,reject)=>{
    delayed.once('response',response=>{response.resume();resolve(response.statusCode);});
    delayed.once('error',reject);
  });
  delayed.write(payload.slice(0,1));
  try{
    await Promise.race([authorized,status.then(()=>{throw Error('Early response');})]);
    const change=await fetch(origin+base+'/'+directory.rooms[1].handle+'/activate',{method:'POST',headers,body:'{}'});
    assert.equal(change.status,200);
  }finally{delayed.end(payload.slice(1));}
  assert.equal(await status,412);
  const after=host.directory(session);
  for(const room of after.rooms)assert.deepEqual(host.directoryMessages(session,room.handle).messages,[]);
});
test('an approval paused after authorization cannot survive a room round trip',async t=>{
  const config=createFixture();
  const host=createFixtureHost(config.directory,config.tokens,{rooms:{a:[{...other,writable:true}]}});
  let started!:()=>void;
  const authorized=new Promise<void>(resolve=>{started=resolve;});
  const server=await startFixtureServer({...host,authorized(token){host.authorized(token);started();}});
  t.after(async()=>{await server.close();host.close();});
  const origin='http://127.0.0.1:'+server.port;
  const session=config.tokens[0],binding=host.context(session).binding!;
  const directory=host.directory(session);
  const {request}=await import('node:http');
  const {runId}=host.append(session,'approval-run',Buffer.from(JSON.stringify(messageInput('pending-member',fixtureAgent,'Pending'))));
  host.advance('a',runId);
  const waiting=await host.read(session,runId);
  assert.ok(waiting.approval);
  const before=host.evidence('a',runId);
  const url=origin+'/fixture/run/'+runId+'/approval/'+waiting.approval.id;
  const headers={origin,'x-nimmee-fixture-session':session,'x-nimmee-room-binding':binding,'content-type':'application/json','idempotency-key':'delayed-approval','if-match':'"'+waiting.version+'"'};
  const payload=JSON.stringify({decision:'approve_once',intentDigest:waiting.approval.effect.intentDigest});
  const delayed=request(url,{method:'POST',headers:{...headers,'content-length':Buffer.byteLength(payload)}});
  const status=new Promise<number|undefined>((resolve,reject)=>{
    delayed.once('response',response=>{response.resume();resolve(response.statusCode);});
    delayed.once('error',reject);
  });
  delayed.write(payload.slice(0,1));
  try{
    await Promise.race([authorized,status.then(()=>{throw Error('Early response');})]);
    host.activate(session,binding,directory.rooms[1].handle);
    assert.equal(host.context(session).scope.thread,otherThread);
    host.activate(session,host.context(session).binding,host.directory(session).rooms[1].handle);
    host.directory(session);
  }finally{delayed.end(payload.slice(1));}
  assert.equal(await status,412);
  assert.equal(host.context(session).scope.thread,fixtureThread);
  assert.deepEqual(await host.read(session,runId),waiting);
  assert.deepEqual(host.evidence('a',runId),before);
  const fresh=host.context(session).binding!;
  assert.notEqual(fresh,binding);
  const decide=async()=>{
    const response=await fetch(url,{method:'POST',headers:{...headers,'x-nimmee-room-binding':fresh},body:payload});
    assert.equal(response.status,200);
    return response.json();
  };
  const accepted=await decide();
  const evidence=host.evidence('a',runId);
  assert.deepEqual(await decide(),accepted);
  assert.deepEqual(host.evidence('a',runId),evidence);
  assert.equal(evidence.providerCount,0);
  host.advance('a',runId);
  assert.equal(host.evidence('a',runId).providerCount,1);
});
