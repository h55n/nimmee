import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createServer} from 'node:http';
import {randomBytes,timingSafeEqual} from 'node:crypto';
import {scopedRetryHistoryProposal,type FixtureReader,type ReadBody,type ReaderBinding,type TrustedFixtureSource} from './adapter.ts';
import type {Scope} from './model.ts';
const uuid=(n:number)=>'00000000-0000-0000-0000-'+n.toString(16).padStart(12,'0');
const ui:Scope={actor:uuid(1),workspace:uuid(2),task:uuid(3),authorityEpoch:'1',revision:'1',grantRevision:'1'};
const host={workspace:ui.workspace,owner:ui.actor,routine:ui.task,worker:uuid(4),epoch:'1',revision:'1',grantRevision:'1',generation:'fixture-one'};
const cursor='0'.repeat(63)+'1';
const row=(n:number)=>({child:uuid(n),parent:uuid(n+100),status:'waiting'});
const page={rows:[row(30),row(29)],next:cursor};
const binding=(reader:FixtureReader,expiresAtMs=1000):ReaderBinding=>Object.freeze({scope:Object.freeze({...host}),
 grant:Object.freeze({...host,expiresAtMs,canRead:true,canWake:false,canAdmit:false,canReconcile:false}),
 enrollment:Object.freeze({device:1,memberRevision:1,deviceRevision:2,active:true}),readRetryHistory:reader});
function source(initial?:ReaderBinding){
 let current=initial,now=100;
 const listeners=new Set<()=>void>();
 const value:TrustedFixtureSource={current:()=>current,now:()=>now,subscribe(listener){listeners.add(listener);return()=>{listeners.delete(listener);};}};
 return {value,set(next:ReaderBinding|undefined,notify=true){current=next;if(notify){for(const listener of listeners)listener();}},clock(next:number,notify=false){now=next;if(notify){for(const listener of listeners)listener();}},notify(){for(const listener of listeners)listener();},count:()=>listeners.size};
}
test('missing authority, wrong actor/workspace/routine/revision, broader capability and mismatched enrollment deny before I/O',async()=>{
 let calls=0;const good=binding(async()=>{calls++;return page});
 const authority=source();const adapter=scopedRetryHistoryProposal(authority.value,()=>{},2);
 assert.equal(adapter.select(ui),false);assert.equal(await adapter.refresh(),false);
 authority.set(good);
 for(const scope of [{...ui,actor:uuid(7)},{...ui,workspace:uuid(7)},{...ui,task:uuid(7)},{...ui,authorityEpoch:'2'},{...ui,revision:'2'},{...ui,grantRevision:'2'}]){
  assert.equal(adapter.select(scope),false);assert.equal(await adapter.refresh(),false);
 }
 for(const invalid of [{...good,grant:{...good.grant,canRead:false}},{...good,grant:{...good.grant,canWake:true}},{...good,grant:{...good.grant,canAdmit:true}},{...good,grant:{...good.grant,canReconcile:true}},{...good,grant:{...good.grant,worker:uuid(8)}},{...good,enrollment:{...good.enrollment,active:false}},{...good,enrollment:{...good.enrollment,deviceRevision:0}},{...good,enrollment:{...good.enrollment,device:2147483648}},{...good,grant:{...good.grant,expiresAtMs:100}}]){
  authority.set(invalid);assert.equal(adapter.select(ui),false);assert.equal(await adapter.refresh(),false);
 }
 assert.equal(calls,0);adapter.close();assert.equal(authority.count(),0);
});
test('trusted binding gives exact host-projection body and immutable model pages; no implicit requests',async()=>{
 const bodies:ReadBody[]=[];
 const authority=source(binding(async body=>{bodies.push(body);return body.cursor===null?page:{rows:[row(28)],next:null}}));
 const adapter=scopedRetryHistoryProposal(authority.value,()=>{},2);
 assert.ok(adapter.select(ui));assert.equal(bodies.length,0);assert.equal(await adapter.refresh(),true);
 assert.equal(adapter.read().rows.length,2);assert.equal(await adapter.loadMore(),true);
 assert.deepEqual(adapter.read().rows,[row(30),row(29),row(28)]);
 assert.deepEqual(bodies,[{cursor:null,limit:2},{cursor,limit:2}]);assert.ok(Object.isFrozen(bodies[0]));assert.equal(await adapter.loadMore(),false);
 adapter.close();
});
test('revocation, host rotation, grant expiry, enrollment change, and observation rollback hide all rows; never silently reselect',async()=>{
 const reader:FixtureReader=async()=>page;
 const active=binding(reader);
 const authority=source(active);let invalidations=0;const adapter=scopedRetryHistoryProposal(authority.value,()=>{invalidations++},2);
 assert.ok(adapter.select(ui));await adapter.refresh();assert.equal(adapter.read().rows.length,2);
 authority.set(undefined);assert.equal(adapter.read().rows.length,0);assert.ok(invalidations>0);assert.equal(await adapter.refresh(),false);
 authority.set(active);assert.equal(await adapter.refresh(),false);assert.ok(adapter.select(ui));await adapter.refresh();
 authority.set(binding(reader),false);assert.equal(adapter.read().rows.length,0);assert.equal(await adapter.refresh(),false);
 assert.ok(adapter.select(ui));await adapter.refresh();
 const current=authority.value.current()!;authority.set({...current,enrollment:{...current.enrollment,deviceRevision:3}},false);assert.equal(adapter.read().rows.length,0);
 assert.ok(adapter.select(ui));await adapter.refresh();authority.clock(1000);assert.equal(adapter.read().rows.length,0);assert.equal(await adapter.refresh(),false);
 authority.clock(50);assert.equal(adapter.select(ui),false);adapter.close();
});
test('held request cannot reveal pages after authority ABA or offline/reconnect, including transports ignoring abort',async()=>{
 const pending:Array<{resolve:(value:unknown)=>void;signal:AbortSignal}>=[];
 const active=binding((_body,signal)=>new Promise(resolve=>pending.push({resolve,signal})));
 const authority=source(active);const adapter=scopedRetryHistoryProposal(authority.value,()=>{},2);
 assert.ok(adapter.select(ui));const old=adapter.refresh();const first=pending.at(-1)!;authority.set(undefined);authority.set(active);assert.ok(first.signal.aborted);
 assert.ok(adapter.select(ui));const fresh=adapter.refresh();const second=pending.at(-1)!;second.resolve(page);assert.equal(await fresh,true);
 first.resolve({rows:[row(50)],next:null});assert.equal(await old,false);assert.deepEqual(adapter.read().rows,[row(30),row(29)]);
 const next=adapter.loadMore(),held=pending.at(-1)!;adapter.setOnline(false);adapter.setOnline(true);held.resolve({rows:[row(28)],next:null});
 assert.equal(await next,false);assert.deepEqual(adapter.read().rows,[]);assert.equal(await adapter.refresh(),false);
 adapter.close();
});
test('malformed projection and transport errors clear pass; source errors are sanitized',async()=>{
 let count=0;const authority=source(binding(async()=>{if(count++===0)return page;throw Error('private synthetic exception')}));
 const adapter=scopedRetryHistoryProposal(authority.value,()=>{},2);
 adapter.select(ui);await adapter.refresh();assert.equal(await adapter.loadMore(),true);assert.equal(adapter.read().mode,'error');assert.deepEqual(adapter.read().rows,[]);
 authority.set(binding(async()=>({rows:[{...row(30),receipt:'unexpected'}],next:null})));adapter.select(ui);await adapter.refresh();assert.equal(adapter.read().mode,'error');assert.deepEqual(adapter.read().rows,[]);
 adapter.close();
});
test('real loopback synthetic read transport: exact POST shape, continuation and denial without other operation',async t=>{
 const session=randomBytes(32).toString('hex');const requests:ReadBody[]=[];let permitted=true;
 const server=createServer(async(req,res)=>{
  const reply=(status:number,value:unknown)=>{res.writeHead(status,{'content-type':'application/json; charset=utf-8','cache-control':'no-store'});res.end(JSON.stringify(value));};
  const supplied=req.headers['x-nimmee-fixture-session'];
  if(!permitted||typeof supplied!=='string'||!/^[a-f0-9]{64}$/u.test(supplied)||!timingSafeEqual(Buffer.from(supplied),Buffer.from(session))||req.method!=='POST'||req.url!=='/fixture/retryHistory'||req.headers.origin!==origin||req.headers['content-type']!=='application/json; charset=utf-8'){
    req.resume();reply(403,{code:'unavailable'});return;
  }
  try{
    const chunks:Buffer[]=[];let bytes=0;for await(const chunk of req){bytes+=(chunk as Buffer).length;if(bytes>4096)throw Error('Invalid');chunks.push(chunk as Buffer);}
    const body=JSON.parse(Buffer.concat(chunks).toString('utf8')) as ReadBody;
    if(!body||Object.keys(body).length!==2||!Object.hasOwn(body,'cursor')||!Object.hasOwn(body,'limit')||body.limit!==2||body.cursor!==null&&body.cursor!==cursor)throw Error('Invalid');
    requests.push(body);reply(200,body.cursor===null?page:{rows:[row(28)],next:null});
  }catch{reply(403,{code:'unavailable'});}
 });
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
 const address=server.address();assert.ok(address&&typeof address!=='string');const origin='http://127.0.0.1:'+address.port;
 t.after(()=>new Promise<void>(resolve=>{server.close(()=>resolve());server.closeAllConnections()}));
 const readOnly:FixtureReader=async(body,signal)=>{
  const response=await fetch(origin+'/fixture/retryHistory',{method:'POST',redirect:'error',credentials:'omit',signal:AbortSignal.any([signal,AbortSignal.timeout(5000)]),
    headers:{origin,'x-nimmee-fixture-session':session,'content-type':'application/json; charset=utf-8'},body:JSON.stringify(body)});
  if(response.status!==200||response.headers.get('content-type')!=='application/json; charset=utf-8')throw Error('Unavailable');
  return response.json();
 };
 const authority=source(binding(readOnly));const adapter=scopedRetryHistoryProposal(authority.value,()=>{},2);
 adapter.select(ui);await adapter.refresh();await adapter.loadMore();assert.deepEqual(adapter.read().rows,[row(30),row(29),row(28)]);
 permitted=false;await adapter.refresh();assert.deepEqual(adapter.read().rows,[]);assert.equal(adapter.read().mode,'error');
 assert.deepEqual(requests,[{cursor:null,limit:2},{cursor,limit:2}]);adapter.close();
});
test('revocation callback during current-snapshot observation invalidates selection and never crashes or leaks',async()=>{
 let event:()=>void=()=>{},fire=false;
 const active=binding(async()=>page);
 const source:TrustedFixtureSource={now:()=>100,current(){if(fire){fire=false;event();}return active;},subscribe(listener){event=listener;return()=>{event=()=>{};}}};
 const adapter=scopedRetryHistoryProposal(source,()=>{},2);
 fire=true;assert.equal(adapter.select(ui),false);
 assert.ok(adapter.select(ui));await adapter.refresh();assert.equal(adapter.read().rows.length,2);
 fire=true;assert.deepEqual(adapter.read().rows,[]);assert.equal(await adapter.refresh(),false);adapter.close();
});

test('retirement publishes only an empty view and refuses replacement work during notification',async()=>{
 let requests=0;
 const authority=source(binding(async()=>{requests++;return page;}));
 const adapter=scopedRetryHistoryProposal(authority.value,()=>{
   observations.push(adapter.read()); selections.push(adapter.select(ui)); work.push(adapter.refresh(),adapter.loadMore());
 },2);
 const observations:ReturnType<typeof adapter.read>[]=[],selections:boolean[]=[],work:Promise<boolean>[]=[];
 assert.equal(adapter.select(ui),true);assert.equal(await adapter.refresh(),true);
 authority.notify();
 assert.equal(observations.length,1);assert.deepEqual(observations[0],{scope:undefined,online:true,mode:'unselected',rows:[],hasMore:false});
 assert.deepEqual(selections,[false]);assert.deepEqual(await Promise.all(work),[false,false]);assert.equal(requests,1);
 assert.equal(adapter.select(ui),true);adapter.close();
});

test('cancellation observers see empty state and cannot start reads while authority changes',async()=>{
 for(const action of ['revoke','close','refresh'] as const){
  let count=0,observed:ReturnType<typeof adapter.read>|undefined,reselected:boolean|undefined;
  const nested:Promise<boolean>[]=[];
  const authority=source(binding(async(_body,signal)=>{
    count++;
    if(count!==2)return page;
    return new Promise(resolve=>signal.addEventListener('abort',()=>{
      observed=adapter.read();reselected=adapter.select(ui);nested.push(adapter.refresh(),adapter.loadMore());resolve(page);
    },{once:true}));
  }));
  const adapter=scopedRetryHistoryProposal(authority.value,()=>{},2);
  assert.equal(adapter.select(ui),true);assert.equal(await adapter.refresh(),true);
  const retired=adapter.loadMore();
  if(action==='refresh')assert.equal(await adapter.refresh(),true);
  else if(action==='close')adapter.close();else authority.set(undefined);
  assert.deepEqual(observed,{scope:undefined,online:true,mode:'unselected',rows:[],hasMore:false});
  assert.equal(reselected,false);assert.deepEqual(await Promise.all(nested),[false,false]);
  assert.equal(await retired,false);assert.equal(count,action==='refresh'?3:2);adapter.close();
 }
});
