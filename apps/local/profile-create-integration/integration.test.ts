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
import {createFixture,owner,sample} from './fixture.ts';
import {parseApproval,parseCancelled,parseCommit,parsePending,parseProfile,parseSaved,sameProfile,type PendingView} from './shape.ts';
type Fixture=ReturnType<typeof createFixture>;type Host=Awaited<ReturnType<Fixture['start']>>;
const canonical=parseProfile(sample);
async function call(host:Host,path:string,body?:unknown,previewTicket?:string){const headers=new Headers({'x-nimmee-fixture-session':host.session});if(previewTicket)headers.set('x-nimmee-preview-ticket',previewTicket);if(body!==undefined){headers.set('Origin',host.url);headers.set('Content-Type','application/json');}return fetch(host.url+'/fixture/'+path,{method:body===undefined?'GET':'POST',headers,...(body!==undefined?{body:JSON.stringify(body)}:{})});}
async function pending(host:Host,profile:unknown=sample):Promise<PendingView>{const response=await call(host,'preview',profile);assert.equal(response.status,200);return parsePending(await response.json());}
async function approval(host:Host,p:PendingView,expected:boolean){const response=await call(host,'approval',undefined,p.ticket);assert.equal(response.status,200);assert.deepEqual(parseApproval(await response.json()),{ticket:p.ticket,approved:expected});}
async function unavailable(response:Response,status=403){assert.equal(response.status,status);assert.ok(await response.text()==='{"code":"unavailable"}');}
async function using<T>(f:Fixture,run:(host:Host)=>Promise<T>):Promise<T>{const host=await f.start();try{return await run(host);}finally{await host.close();}}

test('native independently approved create commits exactly one profile, version and receipt; exact replay/reopen',async()=>{
  const f=createFixture();try{const before=f.evidence();assert.deepEqual(before.counts,[0,0,0]);
    const known=await using(f,async host=>{const p=await pending(host);assert.ok(sameProfile(p.profile,canonical));assert.deepEqual(f.evidence(),before);await approval(host,p,false);await unavailable(await call(host,'create',{ticket:p.ticket}));assert.equal(f.confirmations(),0);assert.deepEqual(f.evidence(),before);
      f.approve(host);await approval(host,p,true);await rejectMalformed(host,'create',{ticket:p.ticket});assert.deepEqual(f.evidence(),before);
    const first=await call(host,'create',{ticket:p.ticket});assert.equal(first.status,200);assert.equal(first.headers.get('cache-control'),'no-store');const raw=await first.text(),result=parseCommit(JSON.parse(raw));
      assert.equal(result.replay,false);assert.equal(result.revision,1);assert.ok(sameProfile(result.profile,canonical));const record=host.knownCommit();assert.ok(record);assert.ok(!raw.includes(record.id)&&!raw.includes(record.proof.reviewDigest)&&!raw.includes(record.proof.reviewId)&&!raw.includes(record.key));
      const after=f.evidence();assert.deepEqual(after.counts,[1,1,1]);const replay=await call(host,'create',{ticket:p.ticket});assert.equal(replay.status,200);const repeated=parseCommit(await replay.json());assert.equal(repeated.replay,true);assert.ok(sameProfile(repeated.profile,canonical));assert.equal(f.confirmations(),1);assert.deepEqual(f.evidence(),after);
      const manual=await call(host,'result',undefined,p.ticket);assert.equal(manual.status,200);assert.ok(sameProfile(parseSaved(await manual.json()).profile,canonical));assert.deepEqual(f.evidence(),after);return record;
    });
    const saved=f.evidence();f.reopen();assert.deepEqual(f.evidence(),saved);const current=f.store.get(owner,known.id);assert.equal(current.revision,1);assert.ok(sameProfile(current.profile,canonical));assert.deepEqual(f.store.history(owner,known.id).map(v=>v.revision),[1]);
    const replay=f.store.apply(owner,known.command,{key:known.key,digest:known.proof.reviewDigest,reviewId:known.proof.reviewId});assert.ok(replay.id===known.id&&replay.revision===1&&replay.replay);assert.deepEqual(f.evidence(),saved);
  }finally{f.close();}
});

test('cancelled and superseded previews cannot consume earlier independent approvals',async()=>{
  const f=createFixture();try{const before=f.evidence();await using(f,async host=>{const first=await pending(host);f.approve(host);await approval(host,first,true);
    const cancelled=await call(host,'cancel',{ticket:first.ticket});assert.equal(cancelled.status,200);assert.equal(parseCancelled(await cancelled.json()),true);await unavailable(await call(host,'create',{ticket:first.ticket}),409);
    const second=await pending(host,{...sample,name:'Revised private helper'});assert.notEqual(second.ticket,first.ticket);await approval(host,second,false);await unavailable(await call(host,'create',{ticket:second.ticket}));f.approve(host);
    const third=await pending(host,{...sample,name:'Another private helper'});await unavailable(await call(host,'create',{ticket:second.ticket}),409);await unavailable(await call(host,'approval',undefined,second.ticket),409);await approval(host,third,false);await unavailable(await call(host,'create',{ticket:third.ticket}));f.approve(host);await approval(host,third,true);await unavailable(await call(host,'create',{ticket:second.ticket}),409);assert.deepEqual(f.evidence(),before);assert.equal(f.confirmations(),0);
  });}finally{f.close();}
});

test('current selected host and native independent confirmation remain authoritative',async()=>{
  const f=createFixture();try{const before=f.evidence();await using(f,async host=>{const p=await pending(host);f.approve(host);
    f.setVisible(false);await unavailable(await call(host,'approval',undefined,p.ticket));await unavailable(await call(host,'create',{ticket:p.ticket}));f.setVisible(true);
    f.setCreate(false);await unavailable(await call(host,'approval',undefined,p.ticket));await unavailable(await call(host,'create',{ticket:p.ticket}));f.setCreate(true);await approval(host,p,true);
    f.setNativeReview(false);await unavailable(await call(host,'create',{ticket:p.ticket}));assert.equal(f.confirmations(),1);assert.deepEqual(f.evidence(),before);f.setNativeReview(true);
    f.revokeApproval(host);await approval(host,p,false);await unavailable(await call(host,'create',{ticket:p.ticket}));assert.deepEqual(f.evidence(),before);
  });}finally{f.close();}
});

test('committed response body omitted: manual current exact known result does not create again',async()=>{
  const f=createFixture();try{await using(f,async host=>{const p=await pending(host);f.approve(host);host.omitNextCommitBody();const response=await call(host,'create',{ticket:p.ticket});assert.equal(response.status,200);assert.equal(await response.text(),'');const after=f.evidence();assert.deepEqual(after.counts,[1,1,1]);
    const lookup=await call(host,'result',undefined,p.ticket);assert.equal(lookup.status,200);const result=parseSaved(await lookup.json());assert.equal(result.revision,1);assert.ok(sameProfile(result.profile,canonical));assert.deepEqual(f.evidence(),after);
    await unavailable(await call(host,'preview',{...sample,name:'No second configuration'}),409);await unavailable(await call(host,'cancel',{ticket:p.ticket}),409);assert.deepEqual(f.evidence(),after);assert.equal(f.confirmations(),1);
  });}finally{f.close();}
});

test('commit can precede denied selected read; current manual result still requires native read permission',async()=>{
  const f=createFixture();try{await using(f,async host=>{const p=await pending(host);f.approve(host);f.setRead(false);await unavailable(await call(host,'create',{ticket:p.ticket}));const after=f.evidence();assert.deepEqual(after.counts,[1,1,1]);await unavailable(await call(host,'result',undefined,p.ticket));await unavailable(await call(host,'preview',sample),409);assert.deepEqual(f.evidence(),after);
    f.setRead(true);const read=await call(host,'result',undefined,p.ticket);assert.equal(read.status,200);assert.ok(sameProfile(parseSaved(await read.json()).profile,canonical));assert.deepEqual(f.evidence(),after);
  });}finally{f.close();}
});

test('fixed admitted HTTP wizard has no browser approval, identity or agent-start path',async()=>{
  const f=createFixture();try{const before=f.evidence();await using(f,async host=>{
    await unavailable(await fetch(host.url));const headers={'x-nimmee-fixture-session':host.session};const page=await fetch(host.url,{headers});assert.equal(page.status,200);assert.ok((await page.text()).includes('<meta name="nimmee-fixture-session" content="'+host.session+'">'));assert.ok(page.headers.get('content-security-policy')?.includes("default-src 'none'"));
    await unavailable(await fetch(host.url+'/fixture/preview',{method:'POST',headers:{...headers,'Content-Type':'application/json'},body:JSON.stringify(sample)}));await unavailable(await call(host,'preview',{...sample,role:'owner'}),422);
    const p=await pending(host);await unavailable(await call(host,'create',{ticket:p.ticket,digest:'caller-value'}),422);await unavailable(await call(host,'result',undefined,p.ticket),503);
    for(const path of ['approve','grant','start-agent','provider','profiles'])await unavailable(await call(host,path,{}),404);assert.deepEqual(f.evidence(),before);
  });}finally{f.close();}
});

test('unexpected native return loss locks wizard without claiming a saved result or replaying',async()=>{
  const f=createFixture();try{await using(f,async host=>{const p=await pending(host);f.approve(host);const service=f.store,original=service.apply;
    service.apply=function(...args:Parameters<typeof original>){original.apply(this,args);throw new Error('Synthetic lost native return');};
    try{await unavailable(await call(host,'create',{ticket:p.ticket}),503);}finally{service.apply=original;}
    const after=f.evidence();assert.deepEqual(after.counts,[1,1,1]);assert.equal(host.knownCommit(),null);await unavailable(await call(host,'result',undefined,p.ticket),503);
    await unavailable(await call(host,'create',{ticket:p.ticket}),409);await unavailable(await call(host,'preview',sample),409);await unavailable(await call(host,'cancel',{ticket:p.ticket}),409);assert.deepEqual(f.evidence(),after);assert.equal(f.confirmations(),1);
  });}finally{f.close();}
});

test('portable strict form and projection preserve exact supported fields and reject untrusted extras',()=>{
  assert.ok(canonical.color==='#aaca11'&&canonical.instructions===sample.instructions);const ticket='01234567-89ab-4cde-8f01-23456789abcd';assert.ok(sameProfile(parsePending({ticket,profile:canonical}).profile,canonical));
  for(const bad of [{...sample,name:''},{...sample,job:'bad\njob'},{...sample,instructions:'x'.repeat(16385)},{...sample,avatar:'custom'},{...sample,color:'blue'},{...sample,notifications:'send'},{...sample,workspaceId:'other'}])assert.throws(()=>parseProfile(bad),/Invalid profile/);
  for(const bad of [{ticket,profile:canonical,digest:'external'},{ticket,profile:sample}])assert.throws(()=>parsePending(bad),/Invalid profile/);assert.throws(()=>parseCommit({ticket,revision:2,profile:canonical,replay:false}),/Invalid profile/);assert.throws(()=>parseApproval({ticket,approved:'yes'}),/Invalid profile/);
});

test('native completion with absent result locks wizard before any further creation decision',async()=>{
  const f=createFixture();try{await using(f,async host=>{
    const p=await pending(host);f.approve(host);const service=f.store,original=service.apply;
    service.apply=function(...args:Parameters<typeof original>){original.apply(this,args);return undefined as unknown as ReturnType<typeof original>;};
    try{await unavailable(await call(host,'create',{ticket:p.ticket}),503);}finally{service.apply=original;}
    const after=f.evidence();assert.deepEqual(after.counts,[1,1,1]);assert.equal(host.knownCommit(),null);
    await unavailable(await call(host,'result',undefined,p.ticket),503);
    await unavailable(await call(host,'preview',sample),409);
    await unavailable(await call(host,'cancel',{ticket:p.ticket}),409);
    await unavailable(await call(host,'create',{ticket:p.ticket}),409);
    assert.deepEqual(f.evidence(),after);assert.equal(f.confirmations(),1);
  });}finally{f.close();}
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
