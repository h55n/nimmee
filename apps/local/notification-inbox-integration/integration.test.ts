import {connect} from 'node:net';
async function rawStatus(host:{url:string;session:string},target:string,headers:string,body:string){
  const socket=connect(Number(new URL(host.url).port),'127.0.0.1');
  socket.setTimeout(3000,()=>socket.destroy(new Error('No response')));
  try{
    socket.write(target+' HTTP/1.1\r\nHost: '+new URL(host.url).host+'\r\nConnection: close\r\nOrigin: '+host.url+'\r\nx-nimmee-fixture-session: '+host.session+'\r\n'+headers+'\r\n\r\n'+body);
    let response='';
    for await(const chunk of socket)response+=String(chunk);
    return Number(response.split(' ')[1]);
  }finally{socket.destroy();}
}

async function rejectMalformed(host:{url:string;session:string},path:string,value:unknown){
  const body=JSON.stringify(value),size=Buffer.byteLength(body);
  const chunks=size.toString(16)+'\r\n'+body+'\r\n0\r\n';
  for(const [headers,data] of [
    ['Transfer-Encoding: gzip, chunked',chunks+'\r\n'],
    ['Transfer-Encoding: chunked',chunks+'X-Test: x\r\n\r\n'],
    ['Trailer: X-Test\r\nTransfer-Encoding: chunked',chunks+'\r\n'],
    ['Content-Encoding: identity\r\nContent-Length: '+size,body],
    ['Content-Length: 0'+size,body],
    ['Content-Length: '+(size+3),'\ufeff'+body]
  ] as const){
    const status=await rawStatus(host,'POST /fixture/'+path,'Content-Type: application/json\r\n'+headers,data);
    assert.ok(status>=400&&status<500,String(status));
  }
}
import assert from 'node:assert/strict';
import {test,type TestContext} from 'node:test';
import {randomUUID} from 'node:crypto';
import {createFixture,owner,events,notice,initialTime} from './fixture.ts';
import {REQUEST_LIMIT,RESPONSE_LIMIT,ROW_LIMIT,parseState,parseAction,type State,type Category,type Action} from './shape.ts';
async function running(t:TestContext){const fixture=createFixture();let host=await fixture.start();t.after(async()=>{await host.close();});return {fixture,get host(){return host;},async restart(){const {port,session}=host;await host.close();host=await fixture.start(port,session);},request(path='inbox',method='GET',body?:string,headers:Record<string,string>={}){return fetch(host.url+'/fixture/'+path,{method,...(body===undefined?{}:{body}),headers:{'x-nimmee-fixture-session':host.session,...(method==='POST'?{Origin:host.url,'Content-Type':'application/json'}:{}),...headers}});}};}
type Running=Awaited<ReturnType<typeof running>>;type Evidence=ReturnType<Running['fixture']['evidence']>;
async function state(r:Response){assert.equal(r.status,200);const text=await r.text();assert.doesNotMatch(text,/private-|foreign-/u);assert.ok(Buffer.byteLength(text)<=RESPONSE_LIMIT);return parseState(JSON.parse(text));}
async function read(f:Running){return state(await f.request());}
function row(s:State,category:Category){const item=s.rows.find(x=>x.category===category);assert.ok(item);return item;}
function action(f:Running,s:State,category:Category,action:Action){return f.request('action','POST',JSON.stringify({snapshotId:s.snapshotId,token:row(s,category).token,action}));}
function durable(e:Evidence,eventId:string){const r=e.events.find(x=>x.member_id===owner.memberId&&x.event_id===eventId);assert.ok(r);return r;}
function unchangedExcept(a:Evidence,b:Evidence,ids:string[]){const rest=(e:Evidence)=>e.events.filter(x=>x.member_id!==owner.memberId||!ids.includes(String(x.event_id)));assert.deepEqual(rest(a),rest(b));assert.deepEqual(a.preferences,b.preferences);assert.deepEqual(a.receipts,b.receipts);}
function semantic(s:State){return {rows:s.rows.map(({token:_,...item})=>item),today:s.today};}
test('view is no write; exact selected read and acknowledgment persist, Today excludes acknowledged only',async t=>{
  const f=await running(t),before=f.fixture.evidence(),initial=await read(f);assert.equal(initial.rows.length,4);assert.deepEqual(initial.today.labels,['Deadline','Reply','Next step']);assert.deepEqual(f.fixture.evidence(),before);
  const marked=await state(await action(f,initial,'deadline','mark-read'));assert.equal(row(marked,'deadline').readAt,initialTime);assert.equal(row(marked,'deadline').acknowledgedAt,null);assert.deepEqual(marked.today,initial.today);assert.equal(durable(f.fixture.evidence(),events.deadline.source.eventId).read_at,initialTime);unchangedExcept(before,f.fixture.evidence(),[events.deadline.source.eventId]);
  const afterRead=f.fixture.evidence();assert.equal((await action(f,initial,'deadline','mark-read')).status,409);assert.deepEqual(f.fixture.evidence(),afterRead);const visible=await read(f);f.fixture.setNow('2026-01-01T13:00:00.000Z');await rejectMalformed(f.host,'action',{snapshotId:visible.snapshotId,token:row(visible,'deadline').token,action:'acknowledge'});assert.deepEqual(f.fixture.evidence(),afterRead);assert.ok(await rawStatus(f.host,'GET /fixture/inbox','Content-Length: 1','x')>=400);
    const acknowledged=await state(await action(f,visible,'deadline','acknowledge'));assert.equal(row(acknowledged,'deadline').readAt,initialTime);assert.equal(row(acknowledged,'deadline').acknowledgedAt,'2026-01-01T13:00:00.000Z');assert.deepEqual(acknowledged.today.labels,['Reply','Next step','Idea']);assert.equal(acknowledged.rows.length,4);
  await f.restart();const restored=await read(f);assert.notEqual(restored.snapshotId,acknowledged.snapshotId);assert.deepEqual(semantic(restored),semantic(acknowledged));unchangedExcept(before,f.fixture.evidence(),[events.deadline.source.eventId]);
});
test('latest snapshot only, wrong token and source visibility/action revocation cannot rebind',async t=>{
  const f=await running(t),before=f.fixture.evidence(),old=await read(f),newer=await read(f);assert.notEqual(old.snapshotId,newer.snapshotId);assert.equal((await action(f,old,'reply','mark-read')).status,409);assert.deepEqual(f.fixture.evidence(),before);
  const current=await read(f);assert.equal((await f.request('action','POST',JSON.stringify({snapshotId:current.snapshotId,token:randomUUID(),action:'acknowledge'}))).status,409);assert.deepEqual(f.fixture.evidence(),before);
  const visible=await read(f);f.fixture.hideSource(events.reply.source.eventId);const hidden=await action(f,visible,'reply','mark-read');assert.equal(hidden.status,403);assert.deepEqual(await hidden.json(),{code:'unavailable'});assert.deepEqual(f.fixture.evidence(),before);assert.equal((await read(f)).rows.some(x=>x.category==='reply'),false);
  f.fixture.hideSource(events.reply.source.eventId,false);const fresh=await read(f);f.fixture.denySource(events.reply.source.eventId,'read-marker');assert.equal((await action(f,fresh,'reply','mark-read')).status,403);assert.deepEqual(f.fixture.evidence(),before);f.fixture.denySource(events.reply.source.eventId,'read-marker',false);
  const allowed=await read(f);f.fixture.denyMember('acknowledge');assert.equal((await action(f,allowed,'deadline','acknowledge')).status,403);assert.deepEqual(f.fixture.evidence(),before);f.fixture.denyMember('acknowledge',false);
  const previous=await read(f);f.fixture.setRead(false);assert.equal((await f.request()).status,403);assert.equal((await action(f,previous,'reply','acknowledge')).status,403);f.fixture.setRead(true);assert.equal((await action(f,previous,'reply','acknowledge')).status,409);assert.deepEqual(f.fixture.evidence(),before);
});
test('independently changed exact item makes stale displayed action conflict without further mutation',async t=>{
  const f=await running(t),shown=await read(f),other=f.fixture.open();try{other.markRead(owner,events.deadline.source);}finally{other.close();}const changed=f.fixture.evidence();assert.equal((await action(f,shown,'deadline','acknowledge')).status,409);assert.deepEqual(f.fixture.evidence(),changed);const refreshed=await read(f);assert.equal(row(refreshed,'deadline').readAt,initialTime);assert.equal(row(refreshed,'deadline').acknowledgedAt,null);assert.deepEqual(refreshed.today.labels,['Deadline','Reply','Next step']);
});
test('omitted committed acknowledgment body requires new read; durable marker and no cross-member change',async t=>{
  const f=await running(t),before=f.fixture.evidence(),shown=await read(f);f.host.omitNextMutationBody();const omitted=await action(f,shown,'reply','acknowledge');assert.equal(omitted.status,200);assert.equal(await omitted.text(),'');const after=f.fixture.evidence();assert.equal(durable(after,events.reply.source.eventId).read_at,initialTime);assert.equal(durable(after,events.reply.source.eventId).ack_at,initialTime);assert.equal((await action(f,shown,'reply','acknowledge')).status,409);assert.deepEqual(f.fixture.evidence(),after);await f.restart();const current=await read(f);assert.equal(row(current,'reply').acknowledgedAt,initialTime);assert.deepEqual(current.today.labels,['Deadline','Next step','Idea']);unchangedExcept(before,f.fixture.evidence(),[events.reply.source.eventId]);
});
test('admitted HTML session, strict bounded commands and no delivery/source/identity route',async t=>{
  const f=await running(t),before=f.fixture.evidence();assert.equal((await fetch(f.host.url+'/')).status,403);const admitted=await fetch(f.host.url+'/',{headers:{'x-nimmee-fixture-session':f.host.session}});assert.equal(admitted.status,200);assert.match(admitted.headers.get('cache-control')??'',/no-store/u);assert.ok((await admitted.text()).includes('<meta name="nimmee-fixture-session" content="'+f.host.session+'">'));assert.ok(!(await (await fetch(f.host.url+'/panel.ts')).text()).includes(f.host.session));
  const shown=await read(f),body=JSON.stringify({snapshotId:shown.snapshotId,token:row(shown,'reply').token,action:'mark-read'});assert.equal((await f.request('inbox','GET',undefined,{'x-nimmee-fixture-session':'foreign-session'})).status,403);assert.equal((await f.request('action','POST',body,{Origin:'https://foreign.invalid'})).status,403);assert.equal((await fetch(f.host.url+'/fixture/action',{method:'POST',headers:{'x-nimmee-fixture-session':f.host.session,'Content-Type':'application/json'},body})).status,403);assert.equal((await f.request('action','POST',body,{'Content-Type':'text/plain'})).status,415);assert.equal((await f.request('action','POST','{')).status,422);assert.equal((await f.request('action','POST','x'.repeat(REQUEST_LIMIT+1))).status,413);
  assert.equal((await f.request('action','POST',JSON.stringify({...JSON.parse(body),source:events.reply.source}))).status,422);assert.equal((await f.request('action','POST',JSON.stringify({...JSON.parse(body),scope:owner}))).status,422);assert.equal((await f.request('action','POST',JSON.stringify({...JSON.parse(body),action:'deliver'}))).status,422);assert.equal((await f.request('deliver','POST',body)).status,404);assert.equal((await f.request('ingest','POST',body)).status,404);assert.deepEqual(f.fixture.evidence(),before);
});
test('actual service maximum 512 authorized rows projects bounded unique tokens without writes',async t=>{
  const f=await running(t),other=f.fixture.open();try{for(let i=0;i<ROW_LIMIT-4;i++)other.ingest(owner,notice('idea','private-bounded-'+i,'2026-01-01T06:00:00.000Z'));}finally{other.close();}const before=f.fixture.evidence(),shown=await read(f);assert.equal(shown.rows.length,ROW_LIMIT);assert.equal(new Set(shown.rows.map(x=>x.token)).size,ROW_LIMIT);assert.deepEqual(shown.today.labels,['Deadline','Reply','Next step']);assert.deepEqual(f.fixture.evidence(),before);
});
test('portable exact state refuses source fields, inconsistent timestamps, duplicate tokens and malformed action',()=>{
  const token='00000000-0000-4000-8000-000000000001',snapshotId='00000000-0000-4000-8000-000000000002',row={token,category:'deadline',occurredAt:initialTime,pinned:false,urgent:false,readAt:null,acknowledgedAt:null},valid={snapshotId,rows:[row],today:{quiet:false,labels:['Deadline']}};
  assert.deepEqual(parseState(valid),valid);assert.throws(()=>parseState({...valid,rows:[{...row,source:'private'}]}));assert.throws(()=>parseState({...valid,rows:[{...row,acknowledgedAt:initialTime}]}));assert.throws(()=>parseState({...valid,rows:[row,row]}));assert.throws(()=>parseState({...valid,rows:Array(ROW_LIMIT+1).fill(row)}));assert.throws(()=>parseState({...valid,today:{quiet:true,labels:['Deadline']}}));assert.throws(()=>parseAction({snapshotId,token,action:'acknowledge',source:'private'}));
});
test('over-limit inbox headers fail before any snapshot or marker change',async t=>{
  const r=await running(t),before=r.fixture.evidence();
  const extras=Object.fromEntries(Array.from({length:25},(_,i)=>['x-extra-'+i,'1']));
  assert.equal((await r.request('inbox','GET',undefined,extras)).status,403);
  assert.deepEqual(r.fixture.evidence(),before);
});
