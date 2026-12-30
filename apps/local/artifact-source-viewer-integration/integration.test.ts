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
import assert from 'node:assert/strict';
import {test,type TestContext} from 'node:test';
import {ArtifactIntake} from '../artifact-intake/service.ts';
import {createFixture,prefix,textSource,jsonSource,canary,initial} from './fixture.ts';
import {parseSource,literalSegments,RESPONSE_LIMIT,PREVIEW_LIMIT,type Source} from './shape.ts';
async function running(t:TestContext){const fixture=await createFixture();let host=await fixture.start();t.after(async()=>{await host.close();});return {fixture,get host(){return host;},async restart(){const {port,session}=host;await host.close();host=await fixture.start(port,session);},request(path='/fixture/source',headers:Record<string,string>={}){return fetch(host.url+path,{headers:{'x-nimmee-fixture-session':host.session,...headers}});}};}
type Running=Awaited<ReturnType<typeof running>>;
async function read(f:Running){const r=await f.request();assert.equal(r.status,200);const text=await r.text();assert.ok(Buffer.byteLength(text)<=RESPONSE_LIMIT);assert.doesNotMatch(text,/UNSELECTED_SYNTHETIC_CANARY|fixture-workspace-private|fixture-subject-private/u);return parseSource(JSON.parse(text));}
const expected=(text:string,contentType:Source['contentType']='text/plain'):Source=>({kind:'inert-text-source',contentType,sourceByteLength:Buffer.byteLength(text),previewByteLength:Buffer.byteLength(text),truncated:false,text});

test('reopened ready 10KiB selected source exactly verified, prefix has no split emoji, no unselected read or durable write',async t=>{
  const f=await running(t);await f.restart();const before=f.fixture.evidence(),readOriginal=ArtifactIntake.prototype.read,observed:string[]=[];
  ArtifactIntake.prototype.read=function(session,id){observed.push(String(id));return readOriginal.call(this,session,id);};
  try{const value=await read(f);assert.deepEqual(value,{kind:'inert-text-source',contentType:'text/plain',sourceByteLength:Buffer.byteLength(textSource),previewByteLength:8190,truncated:true,text:prefix});assert.equal(value.text.charCodeAt(0),0xfeff);assert.ok(value.text.includes('\r\n')&&!value.text.includes('�')&&!value.text.includes(canary));assert.deepEqual(observed,[f.fixture.ids.text.id]);assert.ok(!observed.includes(f.fixture.ids.unselected.id));assert.deepEqual(f.fixture.evidence(),before);}finally{ArtifactIntake.prototype.read=readOriginal;}
});
test('current parent-selected JSON literal, empty and not ready remain distinct with unchanged rows and bytes',async t=>{
  const f=await running(t),before=f.fixture.evidence();f.fixture.select(f.fixture.ids.json.id);assert.deepEqual(await read(f),expected(jsonSource,'application/json'));f.fixture.select(f.fixture.ids.empty.id);assert.deepEqual(await read(f),expected(''));for(const item of [f.fixture.ids.reserved,f.fixture.ids.quarantine]){f.fixture.select(item.id);const r=await f.request();assert.equal(r.status,403);assert.deepEqual(await r.json(),{code:'unavailable'});}assert.deepEqual(f.fixture.evidence(),before);
});
test('outer selected/read/preview checks deny before existing artifact read; underlying scope and expiration independent',async t=>{
  const f=await running(t),before=f.fixture.evidence(),checks=f.fixture.checks(),binding=f.fixture.binding();assert.ok(binding);
  f.fixture.setSelected(false);assert.equal((await f.request()).status,403);f.fixture.setSelected(true);f.fixture.setRead(false);assert.equal((await f.request()).status,403);f.fixture.setRead(true);f.fixture.setPreview(false);assert.equal((await f.request()).status,403);f.fixture.setPreview(true);f.fixture.setBinding(null);assert.equal((await f.request()).status,403);f.fixture.setBinding(binding);assert.equal(f.fixture.checks(),checks);
  for(const changed of [{...initial,read:false},{...initial,expiresAt:1},{...initial,workspaceId:'foreign-workspace'}]){f.fixture.setAuthority(changed);assert.equal((await f.request()).status,403);}f.fixture.setAuthority(null);assert.equal((await f.request()).status,403);f.fixture.setAuthority({...initial,write:false});assert.equal((await read(f)).previewByteLength,8190);assert.deepEqual(f.fixture.evidence(),before);
});
test('fresh final selection change after exact actual read withholds data',async t=>{
  const f=await running(t),before=f.fixture.evidence(),original=ArtifactIntake.prototype.read,selectedId=f.fixture.ids.text.id,observed:string[]=[];
  ArtifactIntake.prototype.read=function(session,id){observed.push(String(id));return original.call(this,session,id);};
  try{f.fixture.driftOnDisclosure();const r=await f.request();assert.equal(r.status,403);assert.deepEqual(await r.json(),{code:'unavailable'});assert.deepEqual(observed,[selectedId]);assert.deepEqual(f.fixture.phases.slice(-2),['before-read','before-disclosure']);assert.deepEqual(f.fixture.evidence(),before);}finally{ArtifactIntake.prototype.read=original;}
});
test('admitted synthetic HTML and GET only selected source; no identity/path/download or mutation route',async t=>{
  const f=await running(t),before=f.fixture.evidence(),checks=f.fixture.checks();assert.equal((await fetch(f.host.url+'/')).status,403);const html=await f.request('/');assert.equal(html.status,200);assert.match(html.headers.get('cache-control')??'',/no-store/u);assert.match(html.headers.get('content-security-policy')??'',/script-src 'self'/u);assert.ok((await html.text()).includes('<meta name="nimmee-fixture-session" content="'+f.host.session+'">'));assert.ok(!(await(await fetch(f.host.url+'/panel.ts')).text()).includes(f.host.session));
  assert.equal((await f.request('/fixture/source',{'x-nimmee-fixture-session':'foreign-session'})).status,403);assert.equal((await f.request('/fixture/source',{Origin:'https://foreign.invalid'})).status,403);assert.equal((await f.request('/fixture/source?artifactId='+f.fixture.ids.unselected.id)).status,404);assert.equal((await f.request('/fixture/download')).status,404);assert.equal((await f.request('/fixture/list')).status,404);assert.equal((await fetch(f.host.url+'/fixture/source',{method:'POST',headers:{'x-nimmee-fixture-session':f.host.session,Origin:f.host.url,'Content-Type':'application/json'},body:JSON.stringify({artifactId:f.fixture.ids.unselected.id})})).status,404);assert.equal(f.fixture.checks(),checks);assert.deepEqual(f.fixture.evidence(),before);
});
test('portable exact source shape and visible marker representation retain literal markup without hidden controls',()=>{
  const sample='\uFEFF<script>literal</script>\r\nhttps://example.invalid\r\t\u202Eabc\u202C\u200B\u2028\u2029\n',value=expected(sample),parsed=parseSource(value);assert.equal(parsed.text,sample);const segments=literalSegments(parsed),markers=segments.filter(s=>s.kind==='marker').map(s=>s.text).join(''),ordinary=segments.filter(s=>s.kind==='text').map(s=>s.text).join('');
  for(const label of ['U+FEFF BOM','CRLF','CR','TAB','U+202E BIDI CONTROL','U+202C BIDI CONTROL','U+200B FORMAT CONTROL','U+2028 LINE SEPARATOR','U+2029 PARAGRAPH SEPARATOR','LF'])assert.ok(markers.includes('⟦'+label+'⟧'));
  assert.ok(ordinary.includes('<script>literal</script>')&&ordinary.includes('https://example.invalid'));assert.doesNotMatch(segments.map(s=>s.text).join(''),/\p{Cf}|[\r\t\u2028\u2029]/u);assert.deepEqual(literalSegments(expected('')),[]);
  assert.throws(()=>parseSource({...value,artifactId:'private'}));assert.throws(()=>parseSource({...value,previewByteLength:1}));assert.throws(()=>parseSource({...value,truncated:true}));assert.throws(()=>parseSource({...expected('x'),sourceByteLength:PREVIEW_LIMIT+1,truncated:true}));assert.throws(()=>parseSource({...expected('x'),text:'\ud800'}));assert.throws(()=>parseSource({...expected('x'),text:'\u0000'}));
});
test('overflow is rejected before selected artifact access and does not retire the selection',async t=>{
  const f=await running(t);
  const before=f.fixture.evidence(),checks=f.fixture.checks();
  const padding=Object.fromEntries(Array.from({length:25},(_,i)=>['x-padding-'+i,'1']));
  const response=await f.request('/fixture/source',padding);
  assert.equal(response.status,403);
  assert.deepEqual(await response.json(),{code:'unavailable'});
  assert.equal(f.fixture.checks(),checks);
  assert.deepEqual(f.fixture.evidence(),before);
  assert.equal((await read(f)).text,prefix);
});

test('bodied GET never invokes selected source resolution',async t=>{
  const f=await running(t),before=f.fixture.checks();
  assert.ok(await rawStatus(f.host,'GET /fixture/source','Content-Length: 1','x')>=400);
  assert.deepEqual(f.fixture.checks(),before);
  await read(f);
});
