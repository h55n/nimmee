import assert from 'node:assert/strict';
import {test} from 'node:test';
import {randomUUID,createHash} from 'node:crypto';
import {existsSync} from 'node:fs';
import {connect} from 'node:net';
import {createWorkflowFixture,scope} from './fixture.ts';
import {startPreview} from './server.ts';
import {observedOf,openedOf,workbookOf} from './shape.ts';
export const sample='{"sheets":[{"id":"overview","title":"Overview","columns":["Name","Value"],"rows":[["Alpha",-0],["Line\\nBreak",7],["<img src=x>","=blocked"]]},{"id":"empty","title":"Empty sheet","columns":["Note"],"rows":[]}]}';
const bytesOf=(source:string)=>new TextEncoder().encode(source);
function reviewed(source:string,contentType:'application/json'|'text/plain'='application/json'){
 const bytes=bytesOf(source);return {bytes,review:{requestKey:randomUUID(),length:bytes.byteLength,digest:createHash('sha256').update(bytes).digest('hex'),contentType}};
}
function ready(value:Awaited<ReturnType<ReturnType<typeof createWorkflowFixture>['commit']>>){assert.equal(value.result.status,'ready');assert.ok(value.observation);return value.observation;}
test('actual exact selected native receipt, separate preview permission, same digest isolation and immutable reads',async()=>{
 const f=createWorkflowFixture();try{
  const first=reviewed(sample),second=reviewed(sample),foreign=reviewed(sample);
  assert.equal((await f.seedForeign(foreign.review,foreign.bytes)).status,'ready');
  const a=ready(await f.commit(first.review,first.bytes)),oldRows=f.rows();
  f.setPreviewAllowed(false);assert.throws(()=>f.open(a),/unavailable/i);assert.deepEqual(f.rows(),oldRows);
  f.setPreviewAllowed(true);
  const open=f.open(a);assert.equal(f.read(open.selectionKey).source,sample);
  const id=f.selectedIdentity();assert.equal(id,f.rows().find(r=>r.request_key===first.review.requestKey)?.id);
  assert.equal(f.reconcile(foreign.review).result.status,'unknown');
  assert.deepEqual(f.rows(),oldRows);
  const b=ready(await f.commit(second.review,second.bytes));assert.notEqual(a,b);
  assert.throws(()=>f.open(a),/unavailable/i);assert.throws(()=>f.read(open.selectionKey),/unavailable/i);
  assert.equal(f.reconcile(first.review).result.status,'unknown');
  const next=f.open(b),after=f.rows();
  assert.notEqual(f.selectedIdentity(),id);assert.equal(f.selectedIdentity(),after.find(r=>r.request_key===second.review.requestKey)?.id);
  assert.notEqual(f.selectedIdentity(),after.find(r=>r.request_key===foreign.review.requestKey)?.id);
  f.retire(open.selectionKey);assert.equal(f.read(next.selectionKey).source,sample);assert.deepEqual(f.rows(),after);
  f.setPreviewAllowed(false);assert.throws(()=>f.read(next.selectionKey),/unavailable/i);
  f.setPreviewAllowed(true);assert.throws(()=>f.read(next.selectionKey),/unavailable/i);
  const again=f.open(b);f.setAuthority({...f.authority!,revision:'new-revision'});
  assert.throws(()=>f.read(again.selectionKey),/unavailable/i);assert.equal(f.reconcile(second.review).result.status,'unknown');assert.deepEqual(f.rows(),after);
 }finally{f.close();}
});
test('only complete 8192-byte JSON workbook opens; unsupported stored data is not disclosed',async()=>{
 const f=createWorkflowFixture();try{
  const exact=sample+' '.repeat(8192-bytesOf(sample).byteLength),good=reviewed(exact),a=ready(await f.commit(good.review,good.bytes));
  assert.equal(bytesOf(f.read(f.open(a).selectionKey).source).byteLength,8192);
  for(const input of [reviewed(exact+' '),reviewed(sample,'text/plain'),reviewed('{"not":"workbook"}')]){
   const m=ready(await f.commit(input.review,input.bytes)),before=f.rows();
   assert.throws(()=>f.open(m),/unavailable/i);assert.deepEqual(f.rows(),before);
  }
 }finally{f.close();}
});
test('native reopen retains storage but clears host receipt; no implicit reserve or retry',async()=>{
 const f=createWorkflowFixture(),directory=f.directory;try{
  const a=reviewed(sample),m=ready(await f.commit(a.review,a.bytes)),key=f.open(m).selectionKey,before=f.rows();
  f.reopen();assert.equal(f.reconcile(a.review).result.status,'unknown');assert.throws(()=>f.open(m),/unavailable/i);assert.throws(()=>f.read(key),/unavailable/i);
  assert.deepEqual(f.rows(),before);
 }finally{f.close();}assert.equal(existsSync(directory),false);
});
test('actual loopback lost response is reconciled exactly, not by digest or new commit; forged framing and keys denied',async()=>{
 const h=await startPreview();try{
  const a=reviewed(sample),b=reviewed(sample),base={'x-fixture-token':h.session};
  const headers=(r:typeof a.review)=>({'x-reviewed-key':r.requestKey,'x-reviewed-length':String(r.length),'x-reviewed-sha':r.digest,'x-reviewed-type':r.contentType});
  const commit=(r:typeof a)=>fetch(h.url+'/fixture/commit',{method:'POST',headers:{...base,...headers(r.review),origin:h.url,'content-type':'application/octet-stream'},body:r.bytes});
  const get=(r:typeof a)=>fetch(h.url+'/fixture/reconcile',{headers:{...base,...headers(r.review)}});
  const post=(path:string,body:unknown)=>fetch(h.url+'/fixture/'+path,{method:'POST',headers:{...base,origin:h.url,'content-type':'application/json'},body:JSON.stringify(body)});
  h.omitNextCommitBody();const response=await commit(a);assert.equal(response.status,200);assert.equal(await response.text(),'');
  const before=h.fixture.rows(),m=observedOf(await (await get(a)).json(),a.review);assert.equal(m.result.status,'ready');assert.ok(m.observation);
  assert.equal(observedOf(await (await get(b)).json(),b.review).result.status,'unknown');assert.deepEqual(h.fixture.rows(),before);assert.equal(h.fixture.counts().commits,1);
  assert.equal((await post('open',{observation:m.observation,artifactId:'forged'})).status,400);
  assert.equal((await post('grant',{})).status,404);
  const key=openedOf(await (await post('open',{observation:m.observation})).json()).selectionKey;
  assert.equal((await fetch(h.url+'/fixture/workbook',{headers:{'x-selection-key':key}})).status,403);
  assert.equal((await fetch(h.url+'/fixture/workbook',{headers:{...base,'x-selection-key':'0'.repeat(64)}})).status,403);
  const workbook=await (await fetch(h.url+'/fixture/workbook',{headers:{...base,'x-selection-key':key}})).json();
  assert.deepEqual(workbook,{selectionKey:key,source:sample});assert.deepEqual(h.fixture.rows(),before);
  assert.equal((await fetch(h.url+'/fixture/reconcile',{headers:{...base,...headers(a.review),'content-encoding':'identity'}})).status,400);
  assert.equal((await fetch(h.url+'/fixture/commit',{method:'POST',headers:{...base,...headers(a.review),origin:h.url,'content-type':'application/octet-stream','content-encoding':'identity'},body:a.bytes})).status,400);

  const endpoint=new URL(h.url),beforeRaw=h.fixture.counts();
  async function raw(extra:string,suffix=''){
   return new Promise<number>((resolve,reject)=>{
    const peer=connect(Number(endpoint.port),'127.0.0.1');let data='';
    peer.setTimeout(5000,()=>peer.destroy(Error('Fixture deadline')));
    peer.on('error',reject);peer.on('data',part=>{data+=String(part);if(data.length>65536)peer.destroy(Error('Fixture bound'));});
    peer.on('end',()=>resolve(Number(data.match(/^HTTP\/1\.1 (\d{3})/)?.[1])));
    peer.on('connect',()=>peer.write('GET /fixture/workbook HTTP/1.1\r\nHost: '+endpoint.host+'\r\nConnection: close\r\nX-Fixture-Token: '+h.session+'\r\nX-Selection-Key: '+key+'\r\n'+extra+'\r\n'+suffix));
   });
  }
  assert.equal(await raw(Array.from({length:24},(_,i)=>'X-Extra-'+i+': a\r\n').join('')),431);
  assert.equal(await raw('X-Fixture-Token: wrong\r\n'),400);
  assert.equal(await raw('Origin: '+h.url+'\r\nOrigin: '+h.url+'\r\n'),400);
  assert.equal(await raw('Content-Length: 0\r\nContent-Length: 0\r\n'),400);
  assert.equal(await raw('Content-Length: 1\r\n','x'),400);
  assert.deepEqual(h.fixture.counts(),beforeRaw);
  assert.equal((await fetch(h.url+'/fixture/workbook',{headers:{...base,'x-selection-key':key}})).status,200);
  assert.deepEqual(h.fixture.rows(),before);assert.equal(h.fixture.counts().commits,1);
 }finally{await h.close();}
});

test('viewer response requires the exact opened key and bounded literal source',()=>{
 const key='a'.repeat(64),wrong='b'.repeat(64),source=sample;
 assert.deepEqual(workbookOf({selectionKey:key,source},key),{selectionKey:key,source});
 assert.throws(()=>workbookOf({selectionKey:wrong,source},key));
 assert.throws(()=>workbookOf({selectionKey:key,source,id:'private'},key));
 const exact='🌱'.repeat(2048);assert.equal(workbookOf({selectionKey:key,source:exact},key).source,exact);
 assert.throws(()=>workbookOf({selectionKey:key,source:exact+'x'},key));
});
