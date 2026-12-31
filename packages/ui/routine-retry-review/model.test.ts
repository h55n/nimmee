import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createRetryGate,decodeReview,type Confirm} from './model.ts';
const review={workspace:'w1',principal:'p1',run:'failed1',review:'r1',revision:'2',generation:'1',authorityEpoch:'1',warning:'duplicate-effects-v1',outcome:'failed',effects:'resolved',disposition:'eligible',expiresAt:200};
test('strict eligibility, expiry, and explicit warning acknowledgment',async()=>{
  let now=100;const sent:Confirm[]=[];const g=createRetryGate(async c=>{sent.push(c);return 'submitted';},()=>now);
  for(const bad of [{...review,outcome:'unknown'},{...review,effects:'unknown'},{...review,disposition:'reconcile'},{...review,warning:'other'},{...review,extra:true}, {...review,expiresAt:100}])assert.equal(decodeReview(bad,now),null);
  g.select(review);assert.equal(await g.confirm(),'inert');g.acknowledge(true);now=200;assert.equal(await g.confirm(),'inert');
  now=100;g.select(review);g.acknowledge(true);assert.equal(await g.confirm(),'submitted');assert.equal(sent.length,1);assert.equal(sent[0].review.run,'failed1');g.select(review);g.acknowledge(true);assert.equal(await g.confirm(),'inert');
});
test('cancel, scope switch and reconnect clear confirmation with no queued mutation',async()=>{
  const sent:Confirm[]=[];const g=createRetryGate(async c=>{sent.push(c);return 'submitted';},()=>100);
  g.select(review);g.acknowledge(true);g.cancel();assert.equal(await g.confirm(),'inert');
  g.select(review);g.acknowledge(true);g.select({...review,workspace:'w2'});assert.equal(await g.confirm(),'inert');
  g.select(review);g.acknowledge(true);g.connection(false);g.select(review);assert.equal(await g.confirm(),'inert');g.connection(true);assert.equal(await g.confirm(),'inert');assert.deepEqual(sent,[]);
});
test('exact held selection, concurrent clicks and uncertain response never replay',async()=>{
  let resolve!:(value:unknown)=>void;const sent:Confirm[]=[];const g=createRetryGate(async c=>{sent.push(c);return new Promise(r=>resolve=r);},()=>100);
  g.select(review);g.acknowledge(true);const pending=g.confirm();assert.equal(await g.confirm(),'inert');g.connection(false);g.connection(true);resolve('submitted');assert.equal(await pending,'retired');assert.equal(sent.length,1);g.select(review);g.acknowledge(true);assert.equal(await g.confirm(),'inert');
  const failure=createRetryGate(async()=>{throw Error('lost');},()=>100);failure.select(review);failure.acknowledge(true);assert.equal(await failure.confirm(),'uncertain');failure.select({...review,review:'fresh-looking-review'});failure.acknowledge(true);assert.equal(await failure.confirm(),'inert');
});
