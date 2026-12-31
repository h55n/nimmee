import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readPage,readScope,retryHistory,type Scope,type Request} from './model.ts';
const u=(n:number)=>'00000000-0000-0000-0000-'+n.toString(16).padStart(12,'0');
const cur=(n:number)=>n.toString(16).padStart(64,'0');
const a:Scope={actor:u(1),workspace:u(2),task:u(3),authorityEpoch:'1',revision:'1',grantRevision:'1'};
const row=(n:number,status='waiting')=>({child:u(n),parent:u(n+100),status});
const page=(numbers:number[],next:string|null=null)=>({rows:numbers.map(n=>row(n)),next});
test('exact #494 page shape, UUID lexical order, eligible statuses, bounds',()=>{
 assert.ok(readPage({rows:['waiting','leased','reconciling','settled','unavailable'].map((status,i)=>row(10-i,status)),next:null},5));
 for(const raw of [null,{rows:[],next:cur(1)},page([4,4]),page([4,5]),{rows:[{...row(9),child:u(9).toUpperCase().replace('9','A')}],next:null},{rows:[{...row(9),parent:u(9)}],next:null},{rows:[row(4,'completed')],next:null},{rows:[{...row(4),receipt:'not permitted'}],next:null},{...page([4]),actor:u(1)},page([5,4,3]),{rows:[row(4)],next:'not-a-cursor'}])assert.equal(readPage(raw,2),undefined);
 assert.equal(readPage(page([4]),2,u(4)),undefined);
 assert.ok(readPage(page([]),2,u(4)));
 assert.ok(readScope(a));assert.equal(readScope({...a,revision:'9223372036854775808'}),undefined);assert.equal(readScope({...a,actor:'bad'}),undefined);
});
test('explicit refresh and continuation attach exact immutable scope and opaque cursor, never auto load',async()=>{
 const requests:Request[]=[];const vm=retryHistory(async request=>{requests.push(request);return request.cursor===null?page([20,19],cur(1)):page([18]);},2);
 assert.ok(vm.select(a));assert.equal(requests.length,0);assert.equal(vm.read().mode,'ready');
 await vm.refresh();assert.equal(vm.read().rows.length,2);assert.equal(vm.read().hasMore,true);
 await vm.loadMore();assert.deepEqual(vm.read().rows.map(r=>r.child),[u(20),u(19),u(18)]);assert.equal(vm.read().hasMore,false);
 assert.equal(await vm.loadMore(),false);assert.deepEqual(requests,[{scope:a,cursor:null,limit:2},{scope:a,cursor:cur(1),limit:2}]);assert.ok(Object.isFrozen(requests[0]?.scope));assert.ok(Object.isFrozen(vm.read().rows));
});
test('duplicate/reordered pages, cursor cycle, and failed/expired continuation fail closed',async()=>{
 for(const bad of [page([19,18],cur(2)),page([18,17],cur(1)),page([18,19],cur(2)),{rows:[row(18)],next:cur(2)},new Error('expired')]){
  let n=0;const vm=retryHistory(async()=>{if(n++===0)return page([20,19],cur(1));if(bad instanceof Error)throw bad;return bad},2);
  vm.select(a);await vm.refresh();await vm.loadMore();assert.equal(vm.read().mode,'error');assert.deepEqual(vm.read().rows,[]);assert.equal(vm.read().hasMore,false);
  assert.equal(await vm.loadMore(),false);
 }
});
test('stale actor/workspace/task/revision switches (including ABA), disconnect, and explicit refresh reject late replies',async()=>{
 type Pending={resolve:(value:unknown)=>void;signal:AbortSignal;request:Request};
 const pending:Pending[]=[];const vm=retryHistory((request,signal)=>new Promise(resolve=>pending.push({resolve,signal,request})),2);
 for(const changed of [{...a,actor:u(9)},{...a,workspace:u(9)},{...a,task:u(9)},{...a,revision:'2'},{...a,authorityEpoch:'2'},{...a,grantRevision:'2'}]){
  vm.select(a);const first=vm.refresh();const old=pending.at(-1)!;vm.select(changed);vm.select(a);assert.equal(old.signal.aborted,true);
  old.resolve(page([20]));assert.equal(await first,false);assert.deepEqual(vm.read().rows,[]);assert.equal(vm.read().mode,'ready');
 }
 vm.select(a);const oldRefresh=vm.refresh();const old=pending.at(-1)!;const newer=vm.refresh();const latest=pending.at(-1)!;
 old.resolve(page([20]));assert.equal(await oldRefresh,false);latest.resolve(page([19]));assert.equal(await newer,true);assert.equal(vm.read().rows[0]?.child,u(19));
 const inFlight=vm.refresh();const stale=pending.at(-1)!;vm.setOnline(false);vm.setOnline(true);stale.resolve(page([18]));assert.equal(await inFlight,false);assert.deepEqual(vm.read().rows,[]);assert.equal(vm.read().mode,'ready');
});
test('bounded traversal stops locally without implicit fetch and max cap preserves only validated rows',async()=>{
 let reads=0;const vm=retryHistory(async()=>{reads++;return page([30,29],cur(1));},2,2);
 vm.select(a);await vm.refresh();assert.equal(vm.read().mode,'bounded');assert.equal(vm.read().rows.length,2);assert.equal(await vm.loadMore(),false);assert.equal(reads,1);
});
test('held continuation never overwrites a fresh pass or reopens an abandoned scope',async()=>{
 const pending:Array<{resolve:(v:unknown)=>void;signal:AbortSignal;request:Request}>=[];
 const vm=retryHistory((request,signal)=>new Promise(resolve=>pending.push({resolve,signal,request})),2);
 vm.select(a);const first=vm.refresh();pending.at(-1)!.resolve(page([20,19],cur(1)));await first;
 const held=vm.loadMore(),old=pending.at(-1)!;assert.equal(old.request.cursor,cur(1));
 const fresh=vm.refresh();assert.equal(old.signal.aborted,true);const current=pending.at(-1)!;
 current.resolve(page([25]));await fresh;old.resolve(page([18]));assert.equal(await held,false);assert.deepEqual(vm.read().rows,[row(25)]);
});
test('non-adjacent cursor reuse clears the complete visible pass',async()=>{
 let calls=0;const data=[page([20,19],cur(1)),page([18,17],cur(2)),page([16,15],cur(1))];
 const vm=retryHistory(async()=>data[calls++],2);
 vm.select(a);await vm.refresh();await vm.loadMore();assert.equal(vm.read().rows.length,4);
 await vm.loadMore();assert.equal(vm.read().mode,'error');assert.deepEqual(vm.read().rows,[]);
});
