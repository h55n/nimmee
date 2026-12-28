import assert from 'node:assert/strict';
import {test} from 'node:test';
import {decodeRouteReview,quotedUsd,unavailableReasons} from './model.ts';
function chosen(){return {kind:'selected',provider:'synthetic-provider',model:'synthetic-model',mode:'Balanced',pinned:false,reason:'ranked',maximumMicroUsd:600,p95Ms:500,quality:850};}
test('portable decoder detaches exact bounded projection; quote formatting is exact integer arithmetic',()=>{
  const input=chosen(),parsed=decodeRouteReview(input);assert.deepEqual(parsed,input);input.model='changed';assert.deepEqual(parsed,chosen());
  assert.equal(quotedUsd(0),'USD 0.000000');assert.equal(quotedUsd(600),'USD 0.000600');assert.equal(quotedUsd(1000001),'USD 1.000001');assert.equal(quotedUsd(Number.MAX_SAFE_INTEGER),'USD 9007199254.740991');assert.throws(()=>quotedUsd(-1));assert.throws(()=>quotedUsd(.5));
  assert.deepEqual(decodeRouteReview({kind:'denied'}),{kind:'denied'});
  for(const reason of unavailableReasons)assert.deepEqual(decodeRouteReview({kind:'unavailable',reason}),{kind:'unavailable',reason});
});
test('portable decoder rejects raw bindings, unknown or contradictory evidence and getter fields',()=>{
  const invalid=[{...chosen(),binding:{route:'private'}},{...chosen(),account:'private'},{...chosen(),provider:'x\n'},{...chosen(),model:'x'.repeat(97)},{...chosen(),mode:'other'},{...chosen(),pinned:true},{...chosen(),reason:'implicit_fallback'},{...chosen(),maximumMicroUsd:-1},{...chosen(),maximumMicroUsd:2.5},{...chosen(),p95Ms:0},{...chosen(),quality:1001},{kind:'denied',reason:'private'},{kind:'unavailable',reason:'other'},{kind:'unavailable',reason:'cost',binding:'private'}];
  for(const value of invalid)assert.equal(decodeRouteReview(value),undefined);
  let calls=0;assert.equal(decodeRouteReview({...chosen(),get model(){calls++;return 'hidden';}}),undefined);assert.equal(calls,0);
});
