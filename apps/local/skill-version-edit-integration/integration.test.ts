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
import {test} from 'node:test';
import {createFixture,request,owner,skill,agent,original,candidate,type Host} from './fixture.ts';
import {parseLoaded,parseReview,parseApproval,parseResult,parseCancelled,type Text} from './shape.ts';
async function current(h:Host){const r=await request(h,'/fixture/current');assert.equal(r.status,200);return parseLoaded(await r.json());}
async function preview(h:Host,selection:string,text:Text){const r=await request(h,'/fixture/preview',{selection,...text});assert.equal(r.status,200);return parseReview(await r.json());}
async function approval(h:Host,ticket:string){const r=await request(h,'/fixture/approval',undefined,ticket);assert.equal(r.status,200);return parseApproval(await r.json());}
async function refused(r:Response,status:number,code='unavailable'){assert.equal(r.status,status);assert.deepEqual(await r.json(),{code});}
test('exact edit, discard, independent approval, durable version and pin retention, explicit read and restart replay',async()=>{
  const f=createFixture(),h=await f.start();try{
    const before=f.evidence(),saved=await current(h);assert.deepEqual(before.counts,[1,1,1,2]);assert.deepEqual(saved.text,original);assert.equal(saved.revision,1);
    const first=await preview(h,saved.ticket,candidate);assert.deepEqual(first.previous.text,original);assert.deepEqual(first.candidate,candidate);assert.deepEqual(f.evidence(),before);
    assert.equal((await approval(h,first.ticket)).approved,false);f.approve(h);
    const discard=await request(h,'/fixture/cancel',{ticket:first.ticket});assert.equal(discard.status,200);assert.equal(parseCancelled(await discard.json()),true);await refused(await request(h,'/fixture/save',{ticket:first.ticket}),409);assert.deepEqual(f.evidence(),before);
    const p=await preview(h,saved.ticket,candidate);assert.notEqual(p.ticket,first.ticket);assert.equal((await approval(h,p.ticket)).approved,false);f.approve(h);assert.equal((await approval(h,p.ticket)).approved,true);
    await rejectMalformed(h,'save',{ticket:p.ticket});assert.deepEqual(f.evidence(),before);
    const r=await request(h,'/fixture/save',{ticket:p.ticket});assert.equal(r.status,200);const result=parseResult(await r.json());assert.deepEqual(result,{ticket:p.ticket,state:'confirmed',current:{revision:2,digest:p.contentDigest,text:candidate}});
    const after=f.evidence();assert.deepEqual(after.counts,[2,1,1,3]);assert.deepEqual(f.store.readVersion(owner,skill,f.seeded.digest),{...original,declaredTools:[]});assert.deepEqual(f.store.readPin(owner,skill,agent),{revision:1,digest:f.seeded.digest,enabled:true});
    await refused(await request(h,'/fixture/save',{ticket:p.ticket}),409);
    const read=await request(h,'/fixture/result',undefined,p.ticket);assert.equal(read.status,200);assert.deepEqual(parseResult(await read.json()),result);assert.deepEqual(f.evidence(),after);
    const commit=h.knownCommit();assert.ok(commit);await h.close();f.reopen();
    assert.deepEqual(f.store.readHead(owner,skill),{revision:2,digest:p.contentDigest});assert.deepEqual(f.store.readVersion(owner,skill,p.contentDigest),{...candidate,declaredTools:[]});
    assert.deepEqual(f.store.apply(owner,commit.intent,commit.proof.reviewId,commit.proof.reviewDigest,commit.key),commit.receipt);assert.deepEqual(f.evidence(),after);
  }finally{await h.close();f.close();}
});
test('stale displayed revision and stale independently approved review cannot overwrite competing native head',async()=>{
  const f=createFixture(),h=await f.start();try{
    const first=await current(h);f.competing({title:'Competing version',markdown:'Ordinary competing text.'});const changed=f.evidence();
    await refused(await request(h,'/fixture/preview',{selection:first.ticket,...candidate}),409,'stale');assert.deepEqual(f.evidence(),changed);
    const second=await current(h);assert.equal(second.revision,2);const p=await preview(h,second.ticket,candidate);f.approve(h);
    const third=f.competing({title:'Another version',markdown:'Another ordinary text.'}),newCurrent=f.evidence();
    await refused(await request(h,'/fixture/save',{ticket:p.ticket}),409,'stale');assert.deepEqual(f.evidence(),newCurrent);assert.deepEqual(f.store.readHead(owner,skill),{revision:3,digest:third.digest});
    const refreshed=await current(h),again=await preview(h,refreshed.ticket,candidate);assert.notEqual(again.ticket,p.ticket);assert.equal((await approval(h,again.ticket)).approved,false);f.approve(h);
    const done=await request(h,'/fixture/save',{ticket:again.ticket});assert.equal(done.status,200);assert.equal(parseResult(await done.json()).current.revision,4);assert.equal(f.store.readPin(owner,skill,agent)?.digest,f.seeded.digest);
  }finally{await h.close();f.close();}
});
test('malformed payloads, revoked read/authority, native review denial and opaque outcome fail closed',async()=>{
  const f=createFixture(),h=await f.start();try{
    const before=f.evidence(),s=await current(h);
    await refused(await request(h,'/fixture/current',undefined,undefined,{'x-nimmee-fixture-session':'wrong'}),403);
    await refused(await request(h,'/fixture/preview',{selection:s.ticket,...candidate},undefined,{origin:'http://127.0.0.1:1'}),403);
    for(const invalid of [{selection:s.ticket,...candidate,declaredTools:['anything']},{selection:s.ticket,...candidate,markdown:'CR\r\nLF'},{selection:s.ticket,...candidate,title:'😀'.repeat(129)}])await refused(await request(h,'/fixture/preview',invalid),422);
    const utf=await fetch(h.url+'/fixture/preview',{method:'POST',headers:{origin:h.url,'x-nimmee-fixture-session':h.session,'content-type':'application/json'},body:Uint8Array.from([0xff]),signal:AbortSignal.timeout(5000)});await refused(utf,422);
    const p=await preview(h,s.ticket,candidate);f.approve(h);f.setVisible(false);await refused(await request(h,'/fixture/approval',undefined,p.ticket),403);f.setVisible(true);
    f.setRead(false);await refused(await request(h,'/fixture/approval',undefined,p.ticket),503);await refused(await request(h,'/fixture/cancel',{ticket:p.ticket}),503);f.setRead(true);assert.deepEqual(f.evidence(),before);
    f.setNativeReview(false);await refused(await request(h,'/fixture/save',{ticket:p.ticket}),503);assert.deepEqual(f.evidence(),before);f.setNativeReview(true);
    await refused(await request(h,'/fixture/save',{ticket:p.ticket}),409);await refused(await request(h,'/fixture/current'),409);
    const read=await request(h,'/fixture/result',undefined,p.ticket);assert.equal(read.status,200);assert.deepEqual(parseResult(await read.json()),{ticket:p.ticket,state:'observed',current:{revision:1,digest:s.digest,text:original}});
    f.setVisible(false);await refused(await request(h,'/fixture/result',undefined,p.ticket),403);f.setVisible(true);assert.deepEqual(f.evidence(),before);
  }finally{await h.close();f.close();}
});
test('premature or revoked exact save is terminal, explicit current observation is not replay authority',async()=>{
  for(const revoke of [false,true]){
    const f=createFixture(),h=await f.start();try{const before=f.evidence(),s=await current(h),p=await preview(h,s.ticket,candidate);if(revoke){f.approve(h);f.setVisible(false);}
      await refused(await request(h,'/fixture/save',{ticket:p.ticket}),403);f.setVisible(true);assert.deepEqual(f.evidence(),before);
      await refused(await request(h,'/fixture/save',{ticket:p.ticket}),409);await refused(await request(h,'/fixture/current'),409);const read=await request(h,'/fixture/result',undefined,p.ticket);assert.equal(read.status,200);assert.equal(parseResult(await read.json()).state,'observed');assert.equal(h.knownCommit(),null);assert.deepEqual(f.evidence(),before);
    }finally{await h.close();f.close();}
  }
});
test('lost successful response reconciles by explicit current read without a second apply',async()=>{
  const f=createFixture(),h=await f.start();try{const s=await current(h),p=await preview(h,s.ticket,candidate);f.approve(h);h.omitNextCommitBody();const response=await request(h,'/fixture/save',{ticket:p.ticket});assert.equal(response.status,200);assert.equal(await response.text(),'');
    const after=f.evidence();assert.deepEqual(after.counts,[2,1,1,3]);await refused(await request(h,'/fixture/save',{ticket:p.ticket}),409);f.setVisible(false);await refused(await request(h,'/fixture/result',undefined,p.ticket),403);f.setVisible(true);
    const read=await request(h,'/fixture/result',undefined,p.ticket);assert.equal(read.status,200);assert.equal(parseResult(await read.json()).state,'confirmed');assert.deepEqual(f.evidence(),after);
  }finally{await h.close();f.close();}
});
test('excess request headers deny access before creating a review or writing rows',async()=>{
  const f=createFixture(),h=await f.start();
  try{
    const before=f.evidence();
    const extras=Object.fromEntries(Array.from({length:25},(_,i)=>['x-extra-'+i,'1']));
    const response=await fetch(h.url,{headers:{'x-nimmee-fixture-session':h.session,...extras}});
    assert.equal(response.status,403);
    assert.equal(h.currentReview(),null);
    assert.deepEqual(f.evidence(),before);
  }finally{await h.close();f.close();}
});
