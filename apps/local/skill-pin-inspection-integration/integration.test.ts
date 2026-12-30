import assert from 'node:assert/strict';
import {request} from 'node:http';
import {test,type TestContext} from 'node:test';
import {createFixture,forbiddenDisplay,newer,original} from './fixture.ts';
import {INSPECTION_PATH,SESSION_HEADER,parseInspectionView} from './shape.ts';

async function fixture(t:TestContext){
  const fixture=createFixture();
  t.after(()=>fixture.dispose());
  const host=await fixture.start();
  t.after(()=>host.close());
  const get=()=>fetch(host.url+INSPECTION_PATH,{headers:{[SESSION_HEADER]:host.session},signal:AbortSignal.timeout(5000)});
  return {fixture,host,get};
}
function raw(port:number,path:string,headers:string[],method='GET'){
  return new Promise<{status:number|undefined;body:string}>((resolve,reject)=>{
    const req=request({hostname:'127.0.0.1',port,path,method,headers,setHost:false},res=>{
      let body='';
      res.setEncoding('utf8').on('data',(chunk:string)=>{body+=chunk;}).on('end',()=>resolve({status:res.statusCode,body})).on('error',reject);
    });
    req.setTimeout(5000,()=>req.destroy(new Error('Fixture request timed out')));
    req.on('error',reject).end();
  });
}

test('only explicit selected session, exact loopback host/path and bodyless GET can reach the native read',async t=>{
  const {fixture:f,host,get}=await fixture(t),before=f.evidence(),valid=['Host',new URL(host.url).host,SESSION_HEADER,host.session];
  assert.equal(f.phases.length,0);
  const requests=[
    [INSPECTION_PATH,valid.slice(0,2),403],
    ['/',valid.slice(0,2),403],
    [INSPECTION_PATH,[...valid.slice(0,2),SESSION_HEADER,'0'.repeat(64)],403],
    [INSPECTION_PATH,['Host','example.test',...valid.slice(2)],403],
    [INSPECTION_PATH,[...valid,'Host',new URL(host.url).host],403],
    [INSPECTION_PATH,[...valid,SESSION_HEADER,host.session],403],
    [INSPECTION_PATH,[...valid,'Origin','https://example.test'],403],
    [INSPECTION_PATH,[...valid,'Sec-Fetch-Site','cross-site'],403],
    [INSPECTION_PATH,[...valid,'Content-Length','0'],404],
    [INSPECTION_PATH+'?agent=another',valid,404],
    [host.url+INSPECTION_PATH,valid,404],
    [INSPECTION_PATH+'/',valid,404],
  ] as const;
  for(const [path,headers,status] of requests)assert.deepEqual(await raw(host.port,path,[...headers]),{status,body:'{"code":"unavailable"}'});
  assert.equal((await raw(host.port,INSPECTION_PATH,valid,'POST')).status,404);
  assert.equal((await raw(host.port,INSPECTION_PATH,valid,'HEAD')).status,404);
  const shell=await fetch(host.url,{headers:{[SESSION_HEADER]:host.session}});
  assert.equal(shell.status,200);
  const html=await shell.text();
  assert.ok(html.includes(host.session));
  assert.ok(!html.includes(original.title));
  assert.equal(f.phases.length,0);
  assert.equal(f.reads.length,0);
  assert.deepEqual(f.evidence(),before);

  const good=await get();
  assert.equal(good.status,200);
  assert.equal(good.headers.get('cache-control'),'no-store');
  assert.match(good.headers.get('content-security-policy')??'',/default-src 'none'/u);
  const body=await good.text(),view=parseInspectionView(JSON.parse(body));
  assert.deepEqual(view,{pinRevision:1,enabled:true,title:original.title,markdown:original.markdown,declaredTools:['draft.preview','notes.read']});
  assert.ok(Object.isFrozen(view)&&Object.isFrozen(view.declaredTools));
  for(const value of [...forbiddenDisplay,...f.versionDigests,newer.markdown,host.session])assert.ok(!body.includes(value));
  assert.deepEqual(f.phases,['before-pin-read','before-version-read','before-recheck','before-version-recheck','before-disclosure']);
  assert.ok(f.reads.some(target=>target.kind==='readVersion'));
  assert.ok(f.reads.every(target=>target.kind==='readPin'||(target.kind==='readVersion'&&target.digest===f.versionDigests[0])));
  assert.deepEqual(f.evidence(),before);
});

test('fresh parent proof and independent native pin and version revocation are opaque and do not write',async t=>{
  const {fixture:f,get}=await fixture(t),initial=f.evidence();
  assert.equal((await get()).status,200);
  for(const set of [f.setProof,f.setPinRead,f.setVersionRead]){
    set(false);
    const denied=await get();
    assert.equal(denied.status,403);
    assert.equal(await denied.text(),'{"code":"unavailable"}');
    assert.deepEqual(f.evidence(),initial);
    set(true);
    assert.equal((await get()).status,200);
  }
  f.setEnabled(false);
  const disabled=f.evidence();
  const view=parseInspectionView(await (await get()).json());
  assert.deepEqual(view,{pinRevision:2,enabled:false,title:original.title,markdown:original.markdown,declaredTools:['draft.preview','notes.read']});
  assert.deepEqual(f.evidence(),disabled);
});

test('real independent SQLite pin drift withholds the in-flight result, then only a fresh exact observation can disclose',async t=>{
  const {fixture:f,get}=await fixture(t),initial=f.evidence();
  f.movePinDuringNextRead();
  const stale=await get();
  assert.equal(stale.status,403);
  assert.equal(await stale.text(),'{"code":"unavailable"}');
  const changed=f.evidence();
  assert.deepEqual(changed.slice(0,2),initial.slice(0,2));
  assert.equal(changed[2].length,initial[2].length);
  assert.equal(changed[3].length,initial[3].length+1);
  assert.equal(f.pin.revision,2);
  const current=parseInspectionView(await (await get()).json());
  assert.deepEqual(current,{pinRevision:2,enabled:false,title:newer.title,markdown:newer.markdown,declaredTools:[]});
  assert.deepEqual(f.evidence(),changed);
});

test('display DTO rejects added, missing, accessor and oversized data without partial acceptance',()=>{
  const view={pinRevision:1,enabled:false,title:original.title,markdown:original.markdown,declaredTools:['notes.read']};
  let traps=0;
  for(const invalid of [
    {...view,agent:'fixture-private-agent-a'},{...view,digest:'0'.repeat(64)},{...view,pinRevision:0},
    {...view,enabled:'false'},{...view,title:'a\n'},{...view,markdown:'😀'.repeat(16385)},
    {...view,declaredTools:['notes.read','notes.read']},{...view,declaredTools:['bad tool']},
    {...view,declaredTools:Array(2)},{...view,declaredTools:Object.assign(['notes.read'],{extra:true})},
    {...view,get title(){traps++;return original.title;}},{...view,declaredTools:undefined},
    {pinRevision:1,enabled:false,title:original.title,markdown:original.markdown},null,
  ])assert.throws(()=>parseInspectionView(invalid),{message:'Invalid pinned skill display data'});
  assert.equal(traps,0);
});

test('close releases only its own ephemeral loopback session, not the borrowed registry',async t=>{
  const {fixture:f,host,get}=await fixture(t),initial=f.evidence(),other=await f.start();
  t.after(()=>other.close());
  assert.notEqual(other.session,host.session);
  assert.equal((await fetch(other.url+INSPECTION_PATH,{headers:{[SESSION_HEADER]:host.session}})).status,403);
  await host.close();
  await assert.rejects(get());
  assert.equal((await fetch(other.url+INSPECTION_PATH,{headers:{[SESSION_HEADER]:other.session}})).status,200);
  assert.deepEqual(f.evidence(),initial);
});
