import assert from 'node:assert/strict';
import { test } from 'node:test';
import { request as httpRequest } from 'node:http';
import { seedHistory } from './fixture.ts';
import { startHistoryFixture } from './server.ts';

const request=(server:Awaited<ReturnType<typeof startHistoryFixture>>,path:string,session=server.session)=>
  fetch(server.url+path,{headers:{'x-nimmee-fixture-session':session}});
const ok=async(response:Response)=>{assert.equal(response.status,200);assert.equal(response.headers.get('cache-control'),'no-store');return await response.json();};
test('actual SQLite history pages, original A/B schedule, foreign scope and durable restart with zero mutations',async()=>{
  const f=seedHistory(),server=await startHistoryFixture(f);
  try{
    const before=f.snapshot();
    const initial=await ok(await request(server,'/fixture/history'));
    assert.deepEqual(initial.rows.map((r:{kind:string;revision:number})=>[r.kind,r.revision]),[['queued',1],['late',1]]);
    assert.equal(await (await request(server,'/fixture/history','foreign')).status,404);
    assert.equal((await request(server,'/fixture/occurrence/1')).status,404);
    assert.equal((await request(server,'/fixture/history/'+initial.rows[0].handle)).status,404);
    const a=await ok(await request(server,'/fixture/occurrence/'+initial.rows[0].handle));
    assert.equal(a.schedule.timeZone,'UTC');assert.equal(a.schedule.rule.everySeconds,60);
    assert.deepEqual(a.schedule.missed,{kind:'latest',graceSeconds:120});
    assert.equal((await request(server,'/fixture/occurrence/'+initial.rows[0].handle)).status,404);
    const second=await ok(await request(server,'/fixture/history/'+initial.next));
    assert.deepEqual(second.rows.map((r:{kind:string;revision:number})=>[r.kind,r.revision]),[['skipped',1],['queued',1]]);
    const skipped=await ok(await request(server,'/fixture/occurrence/'+second.rows[0].handle));
    assert.equal(skipped.occurrence.firstDueAt,'2026-12-01T00:03:00.000Z');
    assert.equal(skipped.occurrence.throughAt,'2026-12-01T00:04:59.999Z');
    const third=await ok(await request(server,'/fixture/history/'+second.next));
    assert.deepEqual(third.rows.map((r:{kind:string;revision:number})=>[r.kind,r.revision]),[['queued',2],['skipped',2]]);
    const b=await ok(await request(server,'/fixture/occurrence/'+third.rows[0].handle));
    assert.equal(b.schedule.timeZone,'Europe/Paris');assert.equal(b.schedule.rule.everySeconds,120);
    assert.deepEqual(b.schedule.missed,{kind:'skip'});assert.equal(third.next,null);
    assert.equal(JSON.stringify([initial,a,second,skipped,third,b]).includes('private-'),false);
    assert.equal(Object.hasOwn(a.occurrence,'cursor'),false);
    f.reopen();await server.close();
    const restarted=await startHistoryFixture(f);
    try{
      assert.equal((await request(restarted,'/fixture/occurrence/'+third.rows[1].handle)).status,404);
      const fresh=await ok(await request(restarted,'/fixture/history'));
      assert.notEqual(fresh.rows[0].handle,initial.rows[0].handle);
      const original=await ok(await request(restarted,'/fixture/occurrence/'+fresh.rows[0].handle));
      assert.deepEqual(original,a);
    }finally{await restarted.close();}
    assert.deepEqual(f.snapshot(),before);assert.equal(f.clockReads(),0);
  }finally{await server.close();f.close();}
});
test('opaque expiry, read-time revocation, no raw route or mutations',async()=>{
  const f=seedHistory();let time=100;const server=await startHistoryFixture(f,()=>time);
  try{
    const before=f.snapshot(),page=await ok(await request(server,'/fixture/history'));
    time=30100;assert.equal((await request(server,'/fixture/occurrence/'+page.rows[0].handle)).status,404);
    const fresh=await ok(await request(server,'/fixture/history'));
    const raw=await request(server,'/fixture/history?routine=private-foreign-routine');assert.equal(raw.status,404);
    const denied=await fetch(server.url+'/fixture/history',{method:'POST',headers:{'x-nimmee-fixture-session':server.session}});assert.equal(denied.status,404);
    f.revokeAtNextNativeRead();
    assert.equal((await request(server,'/fixture/occurrence/'+fresh.rows[0].handle)).status,404);
    assert.equal((await request(server,'/fixture/history')).status,404);
    assert.deepEqual(f.snapshot(),before);assert.equal(f.clockReads(),0);
  }finally{await server.close();f.close();}
});

test('parent revocation after native admission fences both page and detail exposure',async()=>{
  for(const target of ['page','detail']){
    const f=seedHistory(),server=await startHistoryFixture(f);
    try{
      const before=f.snapshot(),page=await ok(await request(server,'/fixture/history'));
      f.revokeAfterNativeChecks(target==='page'?1:2);
      const response=await request(server,target==='page'?'/fixture/history/'+page.next:'/fixture/occurrence/'+page.rows[0].handle);
      assert.equal(response.status,404);assert.deepEqual(await response.json(),{kind:'unavailable'});
      assert.deepEqual(f.snapshot(),before);assert.equal(f.clockReads(),0);
    }finally{await server.close();f.close();}
  }
});

test('raw header overflow cannot truncate hidden duplicates, disclose history or retire valid handles',async()=>{
  const f=seedHistory();let samples=0;
  const server=await startHistoryFixture(f,()=>{samples++;return 100;});
  const host=new URL(server.url).host,base=['Host',host,'x-nimmee-fixture-session',server.session,'Connection','close'];
  const extras=(count:number)=>Array.from({length:count},(_,n)=>['x-fixture-padding-'+n,'1']).flat();
  const raw=(path:string,headers:string[])=>new Promise<{status:number|undefined;text:string}>((resolve,reject)=>{
    const req=httpRequest(server.url+path,{method:'GET',headers},res=>{
      let text='';res.setEncoding('utf8');res.on('data',chunk=>text+=chunk);
      res.on('end',()=>resolve({status:res.statusCode,text}));
      res.on('error',reject);
    });
    req.on('error',reject);req.setTimeout(5000,()=>req.destroy(Error('fixture deadline')));req.end();
  });
  try{
    const before=f.snapshot(),page=await ok(await request(server,'/fixture/history')),observed=samples;
    for(const [path,headers] of [
      ['/fixture/history',[...base,...extras(21),'x-nimmee-fixture-session','unadmitted']],
      ['/fixture/occurrence/'+page.rows[0].handle,[...base,...extras(22)]],
      ['/fixture/history',[...extras(24),...base]],
      ['/fixture/history',[...base,'x-nimmee-fixture-session',server.session]],
    ] as const){
      const denied=await raw(path,[...headers]);
      assert.equal(denied.status,404);assert.deepEqual(JSON.parse(denied.text),{kind:'unavailable'});
      assert.equal(samples,observed);
    }
    const detail=await ok(await request(server,'/fixture/occurrence/'+page.rows[0].handle));
    assert.equal(detail.occurrence.kind,'queued');
    const next=await ok(await request(server,'/fixture/history/'+page.next));
    assert.equal(next.rows[0].kind,'skipped');
    const atLimit=await raw('/fixture/history',[...base,...extras(21)]);
    assert.equal(atLimit.status,200);
    assert.deepEqual(f.snapshot(),before);assert.equal(f.clockReads(),0);
  }finally{await server.close();f.close();}
});
