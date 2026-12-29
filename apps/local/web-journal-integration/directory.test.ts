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
