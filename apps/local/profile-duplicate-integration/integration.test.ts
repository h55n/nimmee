import assert from 'node:assert/strict';
import test from 'node:test';
import {existsSync} from 'node:fs';
import {createConnection} from 'node:net';
import {createFixture,original,source,destination} from './fixture.ts';
import {startPreview} from './server.ts';
import {parseReview,parseState} from './shape.ts';
const command=(name:string,copyInstructions=false,revision=1)=>({name,copyInstructions,revision});
test('fixed two-workspace duplicate requires independent approval; default exact profile and no new grants',()=>{
  const f=createFixture();try{
    const before=f.evidence(),state=f.read(),first=f.prepare(command('My copy'));
    assert.deepEqual(state,{sourceName:original.name,sourceRevision:1,lastCopy:null});
    assert.deepEqual(first.profile,{...original,name:'My copy',instructions:'',notifications:'off'});
    assert.deepEqual(f.evidence(),before);
    assert.throws(()=>f.apply(first.plan),/not-approved/);assert.deepEqual(f.evidence(),before);
    const next=f.prepare(command('My copy'));f.approveSeparateReview();assert.deepEqual(f.apply(next.plan),{name:'My copy',revision:1,observation:next.observation});
    const after=f.evidence(),copy=after.agents.find(a=>a.workspace===destination.workspaceId);
    assert.ok(copy);assert.equal(copy.owner,destination.subjectId);assert.notEqual(copy.id,before.agents.find(a=>a.workspace===source.workspaceId&&a.owner===source.subjectId)?.id);
    assert.equal(copy.current,1);assert.deepEqual(after.agents.filter(a=>a.workspace!==destination.workspaceId),before.agents);
    assert.equal(after.versions.length,before.versions.length+1);assert.equal(after.receipts.length,before.receipts.length+1);
    assert.deepEqual(JSON.parse(String(after.versions.find(v=>v.id===copy.id)?.profile)),first.profile);
    assert.deepEqual(f.read().lastCopy,{name:'My copy',revision:1,observation:next.observation});
    f.reopen();assert.deepEqual(f.nativeReplay(),{id:copy.id,revision:1,replay:true});assert.deepEqual(f.evidence(),after);
    f.setSourceCopy(false);assert.throws(()=>f.nativeReplay(),/not_authorized/);assert.throws(()=>f.read(),/unavailable/);assert.deepEqual(f.evidence(),after);
    f.setSourceCopy(true);f.setDestinationCreate(false);assert.throws(()=>f.nativeReplay(),/not_authorized/);assert.deepEqual(f.evidence(),after);
  }finally{f.close();}
});
test('explicit instructions, cancel, source revision and current permissions bind the exact one-time plan',()=>{
  const f=createFixture();try{
    const before=f.evidence(),first=f.prepare(command('Explicit',true));assert.equal(first.profile.instructions,original.instructions);assert.equal(first.profile.notifications,'off');
    f.approveSeparateReview();f.cancel(first.plan);assert.throws(()=>f.apply(first.plan),/changed/);assert.deepEqual(f.evidence(),before);
    const old=f.prepare(command('Old',true));f.approveSeparateReview();const changed=f.prepare(command('New'));assert.notEqual(old.plan,changed.plan);assert.throws(()=>f.apply(changed.plan),/not-approved/);assert.deepEqual(f.evidence(),before);
    const stale=f.prepare(command('Stale',true));f.approveSeparateReview();f.competingEdit();const edited=f.evidence();assert.throws(()=>f.apply(stale.plan),/changed/);assert.deepEqual(f.evidence(),edited);
    assert.throws(()=>f.prepare(command('Stale')),/changed/);
    const next=f.prepare(command('Fresh',true,2));f.approveSeparateReview();f.setDestinationCreate(false);assert.throws(()=>f.apply(next.plan),/unavailable/);assert.deepEqual(f.evidence(),edited);
    f.setDestinationCreate(true);const approved=f.prepare(command('Fresh',true,2));f.approveSeparateReview();assert.deepEqual(f.apply(approved.plan),{name:'Fresh',revision:1,observation:approved.observation});assert.throws(()=>f.apply(approved.plan),/changed/);
    assert.equal(f.evidence().versions.length,edited.versions.length+1);
  }finally{f.close();}
});
test('HTTP fixed session: forged scope/approval, omitted committed body, only read-only manual reconciliation',async()=>{
  const h=await startPreview();try{
    const headers={'x-nimmee-fixture-session':h.session,origin:h.url,'content-type':'application/json'};
    const post=(path:string,body:unknown)=>fetch(h.url+'/fixture/'+path,{method:'POST',headers,body:JSON.stringify(body)});
    const get=()=>fetch(h.url+'/fixture/state',{headers:{'x-nimmee-fixture-session':h.session}});
    const before=h.fixture.evidence();
    assert.equal((await fetch(h.url+'/fixture/state')).status,403);
    assert.equal((await fetch(h.url+'/')).status,403);
    assert.equal((await post('approve',{})).status,404);
    assert.equal((await post('prepare',{...command('Forged'),sourceId:'foreign'})).status,400);
    const raw=(body:string,extra:Record<string,string>={})=>fetch(h.url+'/fixture/prepare',{method:'POST',headers:{...headers,...extra},body});
    assert.equal((await raw('{"revision":1,"revision":1,"name":"Duplicate member","copyInstructions":false}')).status,400);
    assert.equal((await raw(JSON.stringify(command('Encoded')),{'content-encoding':'identity'})).status,400);
    assert.equal((await raw('\uFEFF'+JSON.stringify(command('BOM')))).status,400);
    await new Promise<void>((resolve,reject)=>{
      const target=new URL(h.url),socket=createConnection({host:target.hostname,port:Number(target.port)});let response='';
      const timer=setTimeout(()=>{socket.destroy();reject(new Error('Held body socket did not close'));},8000);
      socket.on('connect',()=>socket.write(['POST /fixture/prepare HTTP/1.1','Host: '+target.host,'Origin: '+h.url,'X-Nimmee-Fixture-Session: '+h.session,'Content-Type: application/json','Content-Length: 100','Connection: close','','{"revision":1'].join('\r\n')));
      socket.on('data',chunk=>{response+=String(chunk);});
      socket.on('error',error=>{if((error as NodeJS.ErrnoException).code!=='ECONNRESET'){clearTimeout(timer);reject(error);}});
      socket.on('close',()=>{clearTimeout(timer);try{assert.ok(!response.includes(' 200 '));resolve();}catch(error){reject(error);}});
    });
    assert.deepEqual(h.fixture.evidence(),before);
    const review=parseReview(await (await post('prepare',command('Missing receipt'))).json());
    assert.equal((await post('apply',{plan:review.plan,reviewId:'forged'})).status,400);
    assert.equal((await post('apply',{plan:review.plan,digest:'forged'})).status,400);
    assert.equal((await post('apply',{plan:review.plan,destination:'foreign'})).status,400);
    assert.deepEqual(h.fixture.evidence(),before);
    h.fixture.approveSeparateReview();
    async function wireGet(wireHeaders:string[],body='',fragment=false){
      return new Promise<string>((resolve,reject)=>{
        const target=new URL(h.url),socket=createConnection({host:target.hostname,port:Number(target.port)});let response='';
        const timer=setTimeout(()=>{socket.destroy();reject(new Error('Framed GET did not close'));},8000);
        socket.on('connect',()=>{
          const lines=['GET /fixture/state HTTP/1.1','Host: '+target.host,...wireHeaders,'Connection: keep-alive','',body];
          if(!fragment){socket.write(lines.join('\r\n'));return;}
          socket.setNoDelay(true);let offset=0;
          function send(){if(socket.destroyed||offset>=lines.length)return;const next=Math.min(lines.length,offset+8);socket.write(lines.slice(offset,next).join('\r\n')+(next<lines.length?'\r\n':''));offset=next;if(offset<lines.length)setTimeout(send,15);}
          send();
        });
        socket.on('data',chunk=>{response+=String(chunk);});
        socket.on('error',error=>{if((error as NodeJS.ErrnoException).code!=='ECONNRESET'){clearTimeout(timer);reject(error);}});
        socket.on('close',()=>{clearTimeout(timer);resolve(response);});
      });
    }
    const authHeader='X-Nimmee-Fixture-Session: '+h.session;
    const rawGet=(framing:string[],body='')=>wireGet([authHeader,...framing],body);
    for(const framed of [
      await rawGet(['Content-Length: 2'],'{}'),
      await rawGet(['Content-Length: 0','Content-Length: 0']),
      await rawGet(['Transfer-Encoding: chunked'],'0\r\n\r\n'),
      await rawGet(['Content-Encoding: identity'])
    ])assert.match(framed,/HTTP\/1\.1 400/u);
    const padding=Array.from({length:300},(_,i)=>'X-'+i+':x');
    for(const overflow of [
      await wireGet([authHeader,...padding.slice(0,22)]),
      await wireGet([...padding.slice(0,23),authHeader]),
      await wireGet([authHeader,...padding.slice(0,22),'X-Nimmee-Fixture-Session: foreign']),
      await wireGet([authHeader,...padding],'',true),
      await wireGet([...padding,authHeader],'',true),
      await wireGet([authHeader,...padding.slice(0,22),'X-Nimmee-Fixture-Session: foreign',...padding.slice(22)],'',true)
    ]){
      assert.match(overflow,/HTTP\/1\.1 431/u);
      assert.match(overflow,/Cache-Control: no-store/iu);
      assert.match(overflow,/Content-Type: application\/json; charset=utf-8/iu);
      assert.ok(overflow.endsWith('{"code":"unavailable"}'));
    }
    assert.deepEqual(h.fixture.evidence(),before);
    h.omitNextApplyBody();const response=await post('apply',{plan:review.plan});assert.equal(response.status,200);assert.equal(await response.text(),'');
    const after=h.fixture.evidence();assert.equal(after.agents.length,before.agents.length+1);assert.equal(after.receipts.length,before.receipts.length+1);
    h.fixture.reopen();assert.deepEqual(parseState(await (await get()).json()).lastCopy,{name:'Missing receipt',revision:1,observation:review.observation});assert.deepEqual(h.fixture.evidence(),after);
    assert.equal((await post('apply',{plan:review.plan})).status,409);assert.deepEqual(h.fixture.evidence(),after);
    h.fixture.setDestinationRead(false);assert.equal((await get()).status,403);assert.deepEqual(h.fixture.evidence(),after);
  }finally{await h.close();}
});
test('browser DTO rejects hidden fields, forged notifications, and instructions without opt-in',()=>{
  const f=createFixture();try{const read=f.read(),review=f.prepare(command('Copy'));
    assert.throws(()=>parseState({...read,workspace:'private'}));assert.throws(()=>parseReview({...review,digest:'secret'}));
    assert.throws(()=>parseReview({...review,profile:{...review.profile,notifications:'all'}}));assert.throws(()=>parseReview({...review,profile:{...review.profile,instructions:'not reviewed'}}));
  }finally{f.close();}
});

test('fixture owns and removes its private synthetic directory only after final close',()=>{
  const f=createFixture(),directory=f.directory;
  try{assert.ok(existsSync(directory));const before=f.evidence();f.reopen();assert.ok(existsSync(directory));assert.deepEqual(f.evidence(),before);}
  finally{f.close();}
  assert.ok(!existsSync(directory));f.close();
});

test('same-name duplicate observations identify only the exact committed attempt',()=>{
  const f=createFixture();try{
    const first=f.prepare(command('Same name'));f.approveSeparateReview();
    assert.deepEqual(f.apply(first.plan),{name:'Same name',revision:1,observation:first.observation});
    const before=f.evidence(),second=f.prepare(command('Same name'));
    assert.notEqual(first.observation,second.observation);assert.notEqual(second.plan,second.observation);
    assert.throws(()=>f.apply(second.plan),/not-approved/);
    assert.equal(f.read().lastCopy?.observation,first.observation);assert.deepEqual(f.evidence(),before);
    const third=f.prepare(command('Same name'));f.approveSeparateReview();f.apply(third.plan);
    f.reopen();const exact=f.read().lastCopy;
    assert.deepEqual(exact,{name:'Same name',revision:1,observation:third.observation});
    assert.notEqual(exact?.observation,first.observation);assert.notEqual(exact?.observation,second.observation);
    assert.equal(f.evidence().agents.length,before.agents.length+1);assert.equal(f.evidence().receipts.length,before.receipts.length+1);
  }finally{f.close();}
});
