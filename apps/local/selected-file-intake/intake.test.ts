import assert from 'node:assert/strict';
import {test,type TestContext} from 'node:test';
import {MAX_ARTIFACT_BYTES} from '../artifact-intake/service.ts';
import {createFileIntakeFixture,scope,textSource,jsonSource,bytesOf,reviewed} from './fixture.ts';
function fixture(t:TestContext){const f=createFileIntakeFixture();t.after(()=>f.close());return f;}
test('exact selected text and JSON bytes reach native ready storage; same reviewed repeat and reopen are idempotent',async t=>{
 const f=fixture(t),text=bytesOf(textSource),json=bytesOf(jsonSource),r=reviewed('selected-text',text),j=reviewed('selected-json',json,'application/json');
 assert.equal(f.tableExists(),false);const ready=await f.commit(r,text);assert.deepEqual(ready,{status:'ready',length:r.length,digest:r.digest,contentType:r.contentType});
 const row=f.rows()[0];assert.equal(row.state,'ready');assert.equal(row.workspace_id,scope.workspaceId);assert.equal(row.authorization_revision,scope.revision);assert.deepEqual(Buffer.from(row.content as Uint8Array),Buffer.from(text));
 assert.deepEqual(await f.commit(r,text),ready);assert.equal(f.rows().length,1);assert.deepEqual(f.rows()[0],row);
 const old=f.bound;f.reopen();assert.deepEqual(await old.commit(r,text),{status:'unknown'});assert.deepEqual(await f.commit(r,text),ready);assert.deepEqual(f.rows()[0],row);
 assert.equal((await f.commit(j,json)).status,'ready');assert.equal(f.rows().length,2);assert.deepEqual(Buffer.from(f.rows().find(x=>x.request_key===j.requestKey)!.content as Uint8Array),Buffer.from(json));
 assert.equal(Object.hasOwn(ready,'id'),false);assert.equal(Object.hasOwn(ready,'requestKey'),false);
});
test('invalid reviewed length/digest/type and malicious input never initialize storage; native policy rejects invalid bytes',async t=>{
 const f=fixture(t),b=bytesOf('literal'),r=reviewed('review',b);
 for(const raw of [{...r,length:r.length+1},{...r,digest:'0'.repeat(64)},{...r,contentType:'text/html'},{...r,path:'foreign'},{...r,requestKey:'x\n'}])assert.deepEqual(await f.commit(raw,b),{status:'invalid'});
 const over=new Uint8Array(MAX_ARTIFACT_BYTES+1);assert.deepEqual(await f.commit(reviewed('over',over),over),{status:'invalid'});
 const shared=new Uint8Array(new SharedArrayBuffer(b.length));shared.set(b);assert.deepEqual(await f.commit(r,shared),{status:'invalid'});
 let accessed=0;const getter={...r};Object.defineProperty(getter,'digest',{enumerable:true,get(){accessed++;return r.digest;}});assert.deepEqual(await f.commit(getter,b),{status:'invalid'});assert.equal(accessed,0);assert.equal(f.tableExists(),false);assert.equal(f.counts().calls,0);
 const malformedJson=bytesOf('{invalid'),badUtf8=new Uint8Array([255]);
 assert.deepEqual(await f.commit(reviewed('bad-json',malformedJson,'application/json'),malformedJson),{status:'rejected'});assert.deepEqual(await f.commit(reviewed('bad-utf8',badUtf8),badUtf8),{status:'rejected'});
 assert.equal(f.rows().length,2);assert.ok(f.rows().every(x=>x.state==='rejected'&&x.content===null));
 assert.deepEqual(await f.commit(reviewed('bad-json',malformedJson,'application/json'),malformedJson),{status:'rejected'});assert.equal(f.rows().length,2);
});
test('wrong session, changed exact binding or missing read/write cannot reserve; explicit concurrent repeat cannot duplicate',async t=>{
 const f=fixture(t),b=bytesOf('one selected fixture'),r=reviewed('one',b),auth=f.authority!;
 assert.deepEqual(await f.wrongSession().commit(r,b),{status:'unknown'});
 f.setAuthority({...auth,workspaceId:'foreign'});assert.deepEqual(await f.commit(r,b),{status:'unknown'});
 f.setAuthority({...auth,revision:'new-revision'});assert.deepEqual(await f.commit(r,b),{status:'unknown'});
 f.setAuthority({...auth,read:false});assert.deepEqual(await f.commit(r,b),{status:'unknown'});f.setAuthority({...auth,write:false});assert.deepEqual(await f.commit(r,b),{status:'unknown'});assert.equal(f.tableExists(),false);
 f.setAuthority({...auth,expiresAt:Date.now()-1});assert.deepEqual(await f.commit(r,b),{status:'unknown'});assert.equal(f.tableExists(),false);
 f.setAuthority(auth);const pending=f.commit(r,b);assert.deepEqual(await f.commit(r,b),{status:'unknown'});assert.equal((await pending).status,'ready');assert.equal(f.rows().length,1);
 const changed=bytesOf('different bytes');assert.deepEqual(await f.commit(reviewed('one',changed),changed),{status:'unknown'});assert.equal(f.rows().length,1);
});
test('revocation after native stage read preserves reserved record; explicit same review under restored scope recovers',async t=>{
 const f=fixture(t),b=bytesOf('stage fixture'),r=reviewed('stage',b),auth=f.authority!,before=f.counts().calls;
 f.setHook(call=>{if(call===before+5)f.setAuthority({...auth,write:false});});assert.deepEqual(await f.commit(r,b),{status:'unknown'});assert.equal(f.counts().calls,before+5);
 assert.equal(f.rows().length,1);assert.equal(f.rows()[0].state,'reserved');assert.equal(f.rows()[0].content,null);
 f.setHook(undefined);f.setAuthority(auth);f.reopen();assert.equal((await f.commit(r,b)).status,'ready');assert.equal(f.rows().length,1);assert.deepEqual(Buffer.from(f.rows()[0].content as Uint8Array),Buffer.from(b));
});
test('final disclosure authorization loss after native ready read is unknown; exact reviewed repeat recovers one immutable row',async t=>{
 const f=fixture(t),b=bytesOf('final fixture'),r=reviewed('final',b),auth=f.authority!,before=f.counts().calls;
 f.setHook(call=>{if(call===before+9)f.setAuthority({...auth,read:false});});assert.deepEqual(await f.commit(r,b),{status:'unknown'});assert.equal(f.counts().calls,before+9);
 assert.equal(f.rows().length,1);const original=f.rows()[0];assert.equal(original.state,'ready');
 f.setHook(undefined);f.setAuthority(auth);f.reopen();assert.equal((await f.commit(r,b)).status,'ready');assert.deepEqual(f.rows(),[original]);
});

test('own buffer descriptor cannot disguise shared selected bytes as detached ordinary backing',async t=>{
 const f=fixture(t),b=bytesOf('synthetic shared disguise'),r=reviewed('shadowed-shared',b);
 const shared=new Uint8Array(new SharedArrayBuffer(b.length));shared.set(b);
 Object.defineProperty(shared,'buffer',{value:new ArrayBuffer(b.length)});
 assert.deepEqual({result:await f.commit(r,shared),calls:f.counts().calls,initialized:f.tableExists(),rows:f.rows().length},
  {result:{status:'invalid'},calls:0,initialized:false,rows:0});
 const good=await f.commit(reviewed('ordinary-after-shared',b),new Uint8Array(b));
 assert.equal(good.status,'ready');assert.equal(f.rows().length,1);assert.deepEqual(Buffer.from(f.rows()[0].content as Uint8Array),Buffer.from(b));
});
test('typed array shadow accessors never run during selected-byte validation',async t=>{
 const f=fixture(t),b=bytesOf('synthetic accessor probe'),r=reviewed('shadowed-accessors',b),raw=new Uint8Array(b);
 let bufferReads=0,lengthReads=0;
 Object.defineProperty(raw,'buffer',{get(){bufferReads++;return new ArrayBuffer(b.length);}});
 Object.defineProperty(raw,'byteLength',{get(){lengthReads++;return b.length;}});
 assert.deepEqual({result:await f.commit(r,raw),bufferReads,lengthReads,calls:f.counts().calls,initialized:f.tableExists(),rows:f.rows().length},
  {result:{status:'invalid'},bufferReads:0,lengthReads:0,calls:0,initialized:false,rows:0});
 const good=await f.commit(reviewed('ordinary-after-accessors',b),new Uint8Array(b));
 assert.equal(good.status,'ready');assert.equal(f.rows().length,1);assert.deepEqual(Buffer.from(f.rows()[0].content as Uint8Array),Buffer.from(b));
});
