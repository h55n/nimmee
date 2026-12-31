import assert from 'node:assert/strict';
import test from 'node:test';
import {createReview,deliveryLabel,parseProjection,type Scope} from './model.ts';
const scope:Scope={workspace:'sample-workspace',principal:'sample-owner',task:'task-1',run:'run-1',routineConversation:'routine-1',originConversation:'origin-1'};
const row={scope,messageId:'reserved-1',outcome:'succeeded',summary:'Example scan finished'};
const projection={scope,mode:'full',outcome:'succeeded',summary:row.summary,outbox:[row]};
test('stable reserved identity is deduplicated, but competing IDs or changed payload are rejected',()=>{
 const s=parseProjection({...projection,outbox:[row,{...row}]},scope);assert.ok(s?.outbox);assert.equal(s.outbox.messageId,'reserved-1');assert.match(deliveryLabel(s),/not delivered/);
 assert.equal(parseProjection({...projection,outbox:[row,{...row,messageId:'reserved-2'}]},scope),null);
 assert.equal(parseProjection({...projection,outbox:[row,{...row,summary:'changed'}]},scope),null);
 assert.equal(parseProjection({...projection,outbox:[]},scope),null);
 assert.equal(parseProjection({...projection,outbox:[{...row,delivered:true}]},scope),null);
});
test('exact workspace, principal, task, run, routine and origin are checked on snapshot and envelope',()=>{
 for(const k of Object.keys(scope) as (keyof Scope)[]){
  const foreign={...scope,[k]:'foreign'};
  assert.equal(parseProjection({...projection,scope:foreign},scope),null);
  assert.equal(parseProjection({...projection,outbox:[{...row,scope:foreign}]},scope),null);
 }
 assert.equal(parseProjection({...projection,summary:'bad\ntext'},scope),null);
 assert.equal(parseProjection({...projection,outbox:Array(17).fill(row)},scope),null);
});
test('quiet success, visible failure, comparison unavailable and unknown remain distinct',()=>{
 const quiet=parseProjection({...projection,mode:'silent-success',outbox:[]},scope);assert.ok(quiet);assert.match(deliveryLabel(quiet),/Quiet success/);
 assert.equal(parseProjection({...projection,mode:'silent-success'},scope),null);
 const failed=parseProjection({...projection,mode:'silent-success',outcome:'failed',outbox:[{...row,outcome:'failed'}]},scope);assert.ok(failed);assert.match(deliveryLabel(failed),/not delivered/);
 const change=parseProjection({...projection,mode:'change-only',outbox:[]},scope);assert.ok(change);assert.match(deliveryLabel(change),/not available/);
 assert.equal(parseProjection({...projection,mode:'change-only'},scope),null);
 for(const outcome of ['waiting','reconciling','cancelled','skipped']){const s=parseProjection({...projection,outcome,outbox:[]},scope);assert.ok(s);assert.equal(s.outbox,null);}
});
test('reconnect and scope changes retire held read, no auto-read; explicit fresh read works',async()=>{
 let resolve:(value:unknown)=>void=()=>{};let calls=0;
 const c=createReview(scope,async()=>{calls++;return new Promise(r=>resolve=r);},()=>{});
 const first=c.refresh();assert.equal(c.current().status,'loading');c.connect(false);c.connect(true);assert.equal(calls,1);resolve(projection);await first;assert.equal(c.current().snapshot,null);
 const second=c.refresh();c.select({...scope,run:'another'});c.select(scope);resolve(projection);await second;assert.equal(c.current().snapshot,null);
 const third=c.refresh();resolve({...projection,outbox:[row,row]});await third;assert.equal(c.current().snapshot?.outbox?.messageId,'reserved-1');assert.equal(calls,3);
 c.connect(false);assert.equal(c.current().snapshot,null);await c.refresh();assert.equal(calls,3);
});
test('transport failure and malformed view fail closed with no stale result',async()=>{
 let fail=false;const c=createReview(scope,async()=>{if(fail)throw Error('unknown');return projection;},()=>{});
 await c.refresh();assert.ok(c.current().snapshot);fail=true;await c.refresh();assert.equal(c.current().status,'unavailable');assert.equal(c.current().snapshot,null);
});
test('terminal scope witness rejects contradictory message, summary, mode, outcome and missing envelope across refresh and reconnect',async()=>{
 let next:unknown=projection;const controller=createReview(scope,async()=>next,()=>{});
 await controller.refresh();assert.equal(controller.current().status,'ready');
 const variants=[
  {...projection,outbox:[{...row,messageId:'reserved-x'}]},
  {...projection,summary:'different summary',outbox:[{...row,summary:'different summary'}]},
  {...projection,mode:'silent-success',outbox:[]},
  {...projection,outcome:'waiting',outbox:[]},
  {...projection,outcome:'failed',outbox:[{...row,outcome:'failed'}]},
 ];
 for(const candidate of variants){controller.connect(false);controller.connect(true);controller.select({...scope,run:'other-run'});controller.select(scope);next=candidate;await controller.refresh();assert.equal(controller.current().status,'unavailable');assert.equal(controller.current().snapshot,null);}
 next=projection;await controller.refresh();assert.equal(controller.current().status,'ready');
});
test('invalid scope selection retires ready data and a held read before rejection',async()=>{
 let release:(value:unknown)=>void=()=>{};let hold=false;
 const c=createReview(scope,async()=>hold?new Promise(r=>release=r):projection,()=>{});
 await c.refresh();assert.equal(c.current().status,'ready');
 assert.throws(()=>c.select({...scope,originConversation:scope.routineConversation}));
 assert.equal(c.current().status,'unavailable');assert.equal(c.current().snapshot,null);
 c.select(scope);hold=true;const pending=c.refresh();assert.equal(c.current().status,'loading');
 assert.throws(()=>c.select(null));release(projection);await pending;assert.equal(c.current().snapshot,null);assert.equal(c.current().status,'unavailable');
});
test('bounded witness storage never evicts earlier terminal observations to accept a contradiction',async()=>{
 let next:unknown=projection;const c=createReview(scope,async()=>next,()=>{});
 await c.refresh();
 for(let i=0;i<130;i++){const nextScope={...scope,run:'sample-'+i};c.select(nextScope);next={...projection,scope:nextScope,outbox:[{...row,scope:nextScope,messageId:'reserved-'+i}]};await c.refresh();}
 assert.equal(c.current().status,'unavailable');
 c.select(scope);next={...projection,outbox:[{...row,messageId:'different-id'}]};await c.refresh();assert.equal(c.current().status,'unavailable');
 next=projection;await c.refresh();assert.equal(c.current().status,'ready');
});
