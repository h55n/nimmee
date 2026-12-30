import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {test} from 'node:test';
import {createAcpWorkerSupervisor,type Evidence,type Grant,type WorkerHandle,type WorkerIdentity,type WorkerScope} from './supervisor.ts';

const a:WorkerIdentity={workspace:'fixture-a',member:'fixture-member-a',agent:'fixture-agent-a',host:'fixture-host-a',workerId:'fixture-worker-a'};
const b:WorkerIdentity={workspace:'fixture-b',member:'fixture-member-b',agent:'fixture-agent-b',host:'fixture-host-b',workerId:'fixture-worker-b'};
const first=(i:WorkerIdentity,generation=1):WorkerScope=>({...i,generation});
const a1=first(a),b1=first(b);
const defaults={requestTimeoutMs:4000,cancelTimeoutMs:120,idleMs:4000};
function lab(scenarioA:Grant['scenario'],scenarioB:Grant['scenario']='normal',options=defaults){
  const grants=new Map<string,Grant>([[a.workerId,{scope:a1,scenario:scenarioA}],[b.workerId,{scope:b1,scenario:scenarioB}]]);
  const supervisor=createAcpWorkerSupervisor([a,b],worker=>grants.get(worker),options);
  const handles:WorkerHandle[]=[];
  async function start(s:WorkerScope){const result=await supervisor.start(s);assert.equal(result.kind,'ready');if(result.kind!=='ready')return assert.fail('Fixture start failed');handles.push(result.handle);return result.handle;}
  return {supervisor,grants,start,async close(){await Promise.all(handles.map(h=>h.close()));await supervisor.close();}};
}
const reap=(proof:Evidence)=>{
  assert.ok(proof.pid!==null&&proof.pid>0);assert.ok(proof.cwd);assert.equal(proof.closed,true);assert.equal(proof.reaped,true);assert.equal(proof.cleaned,true);assert.equal(proof.phase,'closed');assert.ok(proof.code!==null||proof.signal!==null);assert.equal(existsSync(proof.cwd),false);
};
function deferred(){let resolve!:()=>void;const promise=new Promise<void>(r=>{resolve=r;});return {promise,resolve};}
async function bounded<T>(promise:Promise<T>,ms=7500){let timer:ReturnType<typeof setTimeout>|undefined;try{return await Promise.race([promise,new Promise<never>((_resolve,reject)=>{timer=setTimeout(()=>reject(Error('Fixture proof deadline')),ms);})]);}finally{if(timer)clearTimeout(timer);}}

test('two actual concurrent independent processes, acknowledged cancellation fences late deltas while the other completes',async()=>{
  const h=lab('cancel-ack');
  try{
    const [one,two]=await Promise.all([h.start(a1),h.start(b1)]);
    const beforeA=one.evidence(),beforeB=two.evidence();assert.ok(beforeA.pid&&beforeB.pid);assert.notEqual(beforeA.pid,beforeB.pid);assert.ok(beforeA.cwd&&beforeB.cwd);assert.notEqual(beforeA.cwd,beforeB.cwd);assert.ok(existsSync(beforeA.cwd)&&existsSync(beforeB.cwd));
    const seenA:string[]=[],seenB:string[]=[];
    const oneTurn=one.prompt('synthetic first',text=>{seenA.push(text);assert.equal(one.cancel(),true);assert.equal(one.cancel(),false);});
    const twoTurn=two.prompt('synthetic second',text=>seenB.push(text));
    const [cancelled,normal]=await Promise.all([oneTurn,twoTurn]);
    assert.equal(cancelled.kind,'stopped');if(cancelled.kind!=='stopped')return assert.fail();assert.equal(cancelled.turn.stopReason,'cancelled');assert.equal(cancelled.turn.cancelRequested,true);assert.deepEqual(seenA,['before cancel']);
    assert.equal(normal.kind,'stopped');if(normal.kind!=='stopped')return assert.fail();assert.equal(normal.turn.stopReason,'end_turn');assert.equal(normal.turn.cancelRequested,false);assert.deepEqual(seenB,['normal synthetic 🧱']);
    reap(await one.waitClosed());reap(await two.waitClosed());assert.equal(h.supervisor.activeCount(),0);assert.deepEqual(await one.prompt('no repeat',()=>{}),{kind:'denied',reaped:true});assert.equal(one.cancel(),false);
  }finally{await h.close();}
});
test('unacknowledged cancellation remains unknown, ignored TERM is truly reaped, and explicit higher generation is a new child',async()=>{
  const h=lab('ignore-cancel','normal');
  try{
    const [old,other]=await Promise.all([h.start(a1),h.start(b1)]);const oldProof=old.evidence();const seen:string[]=[];
    const pending=old.prompt('synthetic unknown',text=>{seen.push(text);assert.equal(old.cancel(),true);});
    const independent=other.prompt('independent normal',()=>{});
    assert.deepEqual(await pending,{kind:'unknown',reaped:true});assert.deepEqual(seen,['before cancel']);const terminated=await old.waitClosed();reap(terminated);
    if(process.platform!=='win32'){assert.equal(terminated.termSent,true);assert.equal(terminated.killSent,true);assert.equal(terminated.signal,'SIGKILL');}
    const separate=await independent;assert.equal(separate.kind,'stopped');if(separate.kind!=='stopped')return assert.fail();assert.equal(separate.turn.stopReason,'end_turn');reap(await other.waitClosed());
    assert.deepEqual(await h.supervisor.start(a1),{kind:'denied'});
    const a2=first(a,2);h.grants.set(a.workerId,{scope:a2,scenario:'normal'});const fresh=await h.start(a2);assert.notEqual(fresh.evidence().cwd,oldProof.cwd);
    assert.deepEqual(await old.prompt('old generation',()=>{}),{kind:'denied',reaped:true});assert.equal(old.cancel(),false);reap(await old.close());assert.equal(h.supervisor.activeCount(),1);
    const newText:string[]=[];const result=await fresh.prompt('explicit new action',text=>newText.push(text));assert.equal(result.kind,'stopped');assert.deepEqual(newText,['normal synthetic 🧱']);reap(await fresh.waitClosed());
  }finally{await h.close();}
});
test('native end turn after a cancellation request is not relabelled cancelled',async()=>{
  const h=lab('cancel-end-turn');
  try{const one=await h.start(a1);const text:string[]=[];const result=await one.prompt('synthetic',s=>{text.push(s);assert.equal(one.cancel(),true);});assert.equal(result.kind,'stopped');if(result.kind!=='stopped')return assert.fail();assert.equal(result.turn.stopReason,'end_turn');assert.equal(result.turn.cancelRequested,true);assert.deepEqual(text,['before cancel']);reap(await one.waitClosed());}
  finally{await h.close();}
});
test('idle expiry and startup protocol failure reap owned children and leave no live slot',async()=>{
  const idle=lab('idle-linger','normal',{...defaults,idleMs:80});
  try{const handle=await idle.start(a1);const proof=await bounded(handle.waitClosed());reap(proof);assert.equal(idle.supervisor.activeCount(),0);assert.deepEqual(await handle.prompt('expired',()=>{}),{kind:'denied',reaped:true});}
  finally{await idle.close();}
  const startup=lab('startup-fail');
  try{const result=await startup.supervisor.start(a1);assert.equal(result.kind,'unavailable');if(result.kind!=='unavailable')return assert.fail();reap(result.cleanup);assert.equal(startup.supervisor.activeCount(),0);assert.deepEqual(await startup.supervisor.start(a1),{kind:'denied'});}
  finally{await startup.close();}
});
test('wrong scope and duplicate start are denied; held authority drift fences result and no stale generation affects the next worker',async()=>{
  const h=lab('ignore-cancel');
  try{
    assert.deepEqual(await h.supervisor.start({...a1,member:'wrong'}),{kind:'denied'});assert.deepEqual(await h.supervisor.start({...a1,workerId:'unknown'}),{kind:'denied'});assert.equal(h.supervisor.activeCount(),0);
    const launching=h.start(a1);assert.deepEqual(await h.supervisor.start(a1),{kind:'denied'});const old=await launching;
    const began=deferred();const output:string[]=[];const result=old.prompt('synthetic held',text=>{output.push(text);began.resolve();});
    await bounded(began.promise);const a2=first(a,2);h.grants.set(a.workerId,{scope:a2,scenario:'normal'});
    assert.deepEqual(await bounded(result),{kind:'unknown',reaped:true});assert.deepEqual(output,['before cancel']);reap(await old.waitClosed());
    assert.deepEqual(await h.supervisor.start(a1),{kind:'denied'});const newer=await h.start(a2);assert.equal(old.cancel(),false);assert.deepEqual(await old.prompt('old',()=>{}),{kind:'denied',reaped:true});
    const done=await newer.prompt('new synthetic',()=>{});assert.equal(done.kind,'stopped');reap(await newer.waitClosed());
  }finally{await h.close();}
});
test('actual unresponsive prompt deadline and early child exit remain unknown and cannot replay',async()=>{
  const hung=lab('ignore-cancel','normal',{...defaults,requestTimeoutMs:2000});
  try{const handle=await hung.start(a1);const seen:string[]=[];assert.deepEqual(await bounded(handle.prompt('synthetic no acknowledgement',s=>seen.push(s))),{kind:'unknown',reaped:true});assert.deepEqual(seen,['before cancel']);reap(await handle.waitClosed());assert.deepEqual(await hung.supervisor.start(a1),{kind:'denied'});}
  finally{await hung.close();}
  const crashed=lab('exit');
  try{const handle=await crashed.start(a1);const seen:string[]=[];assert.deepEqual(await handle.prompt('synthetic crash',s=>seen.push(s)),{kind:'unknown',reaped:true});assert.deepEqual(seen,['before exit']);const proof=await handle.waitClosed();reap(proof);assert.equal(proof.code,37);}
  finally{await crashed.close();}
});
test('explicit close during a held prompt fences output and is never cancellation acknowledgement',async()=>{
  const h=lab('ignore-cancel');
  try{const handle=await h.start(a1),began=deferred();const result=handle.prompt('synthetic held',()=>began.resolve());await bounded(began.promise);reap(await handle.close());assert.deepEqual(await result,{kind:'unknown',reaped:true});assert.equal(handle.cancel(),false);assert.equal(h.supervisor.activeCount(),0);}
  finally{await h.close();}
});


test('reentrant supervisor close during final parent lookup cannot release the old stopped outcome',async()=>{
  let handle:WorkerHandle|undefined,triggered=false,closePromise:Promise<void>|undefined;
  const supervisor:ReturnType<typeof createAcpWorkerSupervisor> = createAcpWorkerSupervisor([a],worker=>{
    if(worker!==a.workerId)return undefined;
    if(handle?.evidence().phase==='closed'&&!triggered){triggered=true;closePromise=supervisor.close();}
    return {scope:a1,scenario:'normal'};
  },defaults);
  try{
    const start=await supervisor.start(a1);assert.equal(start.kind,'ready');if(start.kind!=='ready')return assert.fail();handle=start.handle;
    const visible:string[]=[];const result=await handle.prompt('synthetic final fence',fragment=>visible.push(fragment));
    assert.equal(triggered,true);assert.ok(closePromise);await closePromise;
    assert.deepEqual(result,{kind:'unknown',reaped:true});assert.deepEqual(visible,['normal synthetic 🧱']);reap(await handle.waitClosed());assert.equal(supervisor.activeCount(),0);
    assert.equal(handle.cancel(),false);assert.deepEqual(await supervisor.start(first(a,2)),{kind:'denied'});
  }finally{await supervisor.close();}
});

test('reentrant higher generation during final lookup fences the retired result without touching the other worker',async()=>{
  const a2=first(a,2);let old:WorkerHandle|undefined,switched=false;let currentA=a1;
  const handoff:{next?:ReturnType<ReturnType<typeof createAcpWorkerSupervisor>['start']>}={};
  const supervisor:ReturnType<typeof createAcpWorkerSupervisor> = createAcpWorkerSupervisor([a,b],worker=>{
    if(worker===b.workerId)return {scope:b1,scenario:'normal'};
    if(worker!==a.workerId)return undefined;
    if(old?.evidence().phase==='closed'&&!switched){switched=true;currentA=a2;handoff.next=supervisor.start(a2);return {scope:a1,scenario:'normal'};}
    return {scope:currentA,scenario:'normal'};
  },defaults);
  try{
    const started=await supervisor.start(a1);assert.equal(started.kind,'ready');if(started.kind!=='ready')return assert.fail();old=started.handle;
    const sibling=await supervisor.start(b1);assert.equal(sibling.kind,'ready');if(sibling.kind!=='ready')return assert.fail();
    const independent=sibling.handle.prompt('synthetic independent',()=>{});
    assert.deepEqual(await old.prompt('synthetic stale result',()=>{}),{kind:'unknown',reaped:true});assert.equal(switched,true);assert.ok(handoff.next);
    const fresh=await handoff.next;assert.equal(fresh.kind,'ready');if(fresh.kind!=='ready')return assert.fail();assert.equal(old.cancel(),false);reap(await old.close());
    assert.equal((await independent).kind,'stopped');reap(await sibling.handle.waitClosed());assert.equal((await fresh.handle.prompt('new synthetic generation',()=>{})).kind,'stopped');reap(await fresh.handle.waitClosed());
  }finally{await supervisor.close();}
});
