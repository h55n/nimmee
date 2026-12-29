import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createModelRouteReview} from './index.ts';
import {syntheticRouteFixture} from './fixture-data.ts';
import type {RouteReview} from '../../../packages/ui/model-route-review/model.ts';
function view(f:ReturnType<typeof syntheticRouteFixture>,clock:()=>unknown=()=>100){return createModelRouteReview(f.approved,f.observe,clock);}
function selected(name:string,reason:'primary'|'explicit_fallback'|'ranked',pinned:boolean,mode:'Economy'|'Balanced'|'Intelligence',maximumMicroUsd:number,p95Ms:number,quality:number):RouteReview{
  return {kind:'selected',provider:'synthetic-provider-'+name,model:'synthetic-model-'+name,mode,pinned,reason,maximumMicroUsd,p95Ms,quality};
}
test('actual selector preserves pinned primary and independently approved fallback/rank outcomes without private binding disclosure',()=>{
  const cases=[
    [syntheticRouteFixture('pinned'),selected('a','primary',true,'Economy',1200,800,900)],
    [syntheticRouteFixture('fallback'),selected('b','explicit_fallback',false,'Economy',600,500,850)],
    [syntheticRouteFixture('ranked'),selected('b','ranked',false,'Economy',600,500,850)],
    [syntheticRouteFixture('ranked','Balanced'),selected('b','ranked',false,'Balanced',600,500,850)],
    [syntheticRouteFixture('ranked','Intelligence'),selected('c','ranked',false,'Intelligence',1800,300,950)],
  ] as const;
  for(const [fixture,expected] of cases){const result=view(fixture).inspect();assert.deepEqual(result,expected);assert.equal(fixture.hasPrivate(JSON.stringify(result)),false);}
});
test('a fresh check reflects changed current readiness but never silently moves a pin',()=>{
  const f=syntheticRouteFixture('pinned');const review=view(f);
  assert.deepEqual(review.inspect(),selected('a','primary',true,'Economy',1200,800,900));
  f.routes[0].connected=false;assert.deepEqual(review.inspect(),{kind:'unavailable',reason:'unavailable'});
  assert.equal(f.routes[1].connected,true);assert.equal(f.routes[2].connected,true);
  f.routes[0].connected=true;f.routes[0].binding={...f.routes[0].binding,account:'private-other-account'};
  assert.deepEqual(review.inspect(),{kind:'unavailable',reason:'binding_changed'});
});
test('actual selector surfaces privacy, feature, quota, quote and measurement failures without claiming service readiness',()=>{
  const f=syntheticRouteFixture('pinned');const review=view(f);const a=f.routes[0];const original={...a};assert.ok(original.quote);assert.ok(original.measurement);
  const cases=[
    [{privacyApproved:false},'privacy'],[{host:'different-synthetic-host'},'location'],[{features:['text']},'features'],[{remainingTokens:2999},'quota'],[{quote:null},'price'],[{quote:{...original.quote,maximumMicroUsd:2001}},'cost'],[{measurement:null},'measurement'],[{measurement:{...original.measurement,quality:799}},'quality'],[{measurement:{...original.measurement,p95Ms:1001}},'latency'],
  ] as const;
  for(const [change,reason] of cases){Object.assign(a,original,change);assert.deepEqual(review.inspect(),{kind:'unavailable',reason});}
  Object.assign(a,original);assert.deepEqual(view(f,()=>115).inspect(),{kind:'unavailable',reason:'stale'});
  assert.ok(f.routes[0].quote);a.quote={...original.quote,expires:105};assert.deepEqual(view(f,()=>105).inspect(),{kind:'unavailable',reason:'price'});
});
test('fixed exact request and scope are independently observed before and after native selection',()=>{
  const f=syntheticRouteFixture('pinned'),base=f.observe();
  const variants=[{...base,scope:'foreign-scope'},{...base,authorityRevision:2},{...base,request:{...base.request,allowPaid:false}},{...base,request:{...base.request,pinned:false,allowFallback:true}},{...base,request:{...base.request,approved:[f.routes[1].binding]}}];
  for(const other of variants){let calls=0,clocks=0;assert.deepEqual(createModelRouteReview(f.approved,()=>{calls++;return other;},()=>{clocks++;return 100;}).inspect(),{kind:'denied'});assert.equal(calls,1);assert.equal(clocks,0);
    calls=0;clocks=0;assert.deepEqual(createModelRouteReview(f.approved,()=>++calls===1?base:other,()=>{clocks++;return 100;}).inspect(),{kind:'denied'});assert.equal(calls,2);assert.equal(clocks,1);}
  const review=createModelRouteReview(f.approved,()=>({...base,request:f.approved.request}),()=>100);
  f.approved.request={...f.request,pinned:false,allowFallback:true};assert.deepEqual(review.inspect(),{kind:'denied'});
});
test('changed registry observations and clock expiry conceal both decisions; no implicit retry',()=>{
  const f=syntheticRouteFixture('pinned'),base=f.observe();let observations=0,clocks=0;
  const newer={...base,snapshot:{...base.snapshot,routes:[{...f.routes[0],connected:false},...f.routes.slice(1)]}};
  assert.deepEqual(createModelRouteReview(f.approved,()=>++observations===1?base:newer,()=>{clocks++;return 100;}).inspect(),{kind:'unavailable',reason:'observation-changed'});
  assert.equal(observations,2);assert.equal(clocks,1);
  assert.ok(f.routes[0].quote);f.routes[0].quote={...f.routes[0].quote,expires:105};clocks=0;
  assert.deepEqual(view(f,()=>++clocks===1?104:105).inspect(),{kind:'unavailable',reason:'observation-changed'});assert.equal(clocks,2);
  clocks=0;assert.deepEqual(view(f,()=>++clocks===1?101:100).inspect(),{kind:'unavailable',reason:'observation-unavailable'});assert.equal(clocks,2);
  assert.deepEqual(view(f,()=>1.5).inspect(),{kind:'unavailable',reason:'observation-unavailable'});
});
test('foreign registry, malformed host data, getter and proxy refuse without exposing input',()=>{
  const f=syntheticRouteFixture('pinned'),base=f.observe();
  const foreign={...base,snapshot:{...base.snapshot,workspace:'another-workspace',routes:base.snapshot.routes.map(r=>({...r,workspace:'another-workspace'}))}};
  assert.deepEqual(createModelRouteReview(f.approved,()=>foreign,()=>100).inspect(),{kind:'unavailable',reason:'stale'});
  const wrongRoute={...base,snapshot:{...base.snapshot,routes:[{...f.routes[0],workspace:'other-workspace'},...f.routes.slice(1)]}};
  assert.deepEqual(createModelRouteReview(f.approved,()=>wrongRoute,()=>100).inspect(),{kind:'unavailable',reason:'invalid'});
  let reads=0;
  const getter={...f.approved,get request(){reads++;return f.request;}};
  const proxy=new Proxy(f.approved,{ownKeys(){reads++;return [];},get(){reads++;return undefined;}});
  for(const invalid of [getter,proxy,{...f.approved,authorityRevision:0},{...f.approved,extra:'private'}])assert.deepEqual(createModelRouteReview(invalid,()=>{reads++;return base;},()=>100).inspect(),{kind:'denied'});
  const nested={...base,snapshot:{...base.snapshot,get routes(){reads++;return f.routes;}}};
  assert.deepEqual(createModelRouteReview(f.approved,()=>nested,()=>100).inspect(),{kind:'unavailable',reason:'observation-unavailable'});
  const sparse={...base,snapshot:{...base.snapshot,routes:new Array(1)}};
  assert.deepEqual(createModelRouteReview(f.approved,()=>sparse,()=>100).inspect(),{kind:'unavailable',reason:'observation-unavailable'});
  assert.deepEqual(createModelRouteReview(f.approved,()=>{throw new Error('private');},()=>100).inspect(),{kind:'unavailable',reason:'observation-unavailable'});
  assert.equal(reads,0);
});
test('authority and registry changes during final clock observation suppress the route',()=>{
  const a=syntheticRouteFixture('pinned');let revision=1,clocks=0,reads=0;
  const bound=createModelRouteReview(a.approved,()=>{reads++;return {...a.observe(),authorityRevision:revision};},()=>{if(++clocks===2)revision++;return 100;});
  assert.deepEqual(bound.inspect(),{kind:'denied'});assert.equal(reads,3);assert.equal(clocks,2);
});
test('registry drift during final clock observation conceals selected route',()=>{
  const b=syntheticRouteFixture('pinned');let clocks=0,reads=0;
  const drifting=createModelRouteReview(b.approved,()=>{reads++;return b.observe();},()=>{if(++clocks===2)b.routes[0].connected=false;return 100;});
  assert.deepEqual(drifting.inspect(),{kind:'unavailable',reason:'observation-changed'});assert.equal(reads,3);assert.equal(clocks,2);
});
