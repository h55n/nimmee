import assert from 'node:assert/strict';
import {chmodSync,existsSync,mkdirSync,mkdtempSync,readdirSync,realpathSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import type {Provider} from '../../../packages/connectors/provider-inventory/index.ts';
import {createProviderCandidateReview} from './index.ts';
const linux={skip:process.platform!=='linux'};
function fixture(){
  const dir=mkdtempSync(join(realpathSync(tmpdir()),'nimmee-candidate-review-'));
  const a=join(dir,'a'),b=join(dir,'b');mkdirSync(a);mkdirSync(b);
  return {dir,a,b};
}
function approval(roots:string[],providers:Provider[],custom?:Partial<Record<Provider,string>>){
  return {scope:'synthetic-scope',revision:1,context:{host:'private-synthetic-host',consent:true,roots},selection:custom===undefined?{providers}:{providers,custom}};
}
function candidate(path:string,contents='synthetic executable metadata only') {writeFileSync(path,contents,{mode:0o700});chmodSync(path,0o700);}
function data(approved:ReturnType<typeof approval>){return createProviderCandidateReview(approved,()=>approved).inspect();}
test('real local candidate review projects ordered bounded metadata, not paths or readiness',linux,()=>{
  const {dir,a,b}=fixture();const marker=join(dir,'ran');
  candidate(join(a,'codex'),'#!/bin/sh\n: > '+JSON.stringify(marker)+'\n');
  writeFileSync(join(b,'codex'),'ordinary file',{mode:0o600});chmodSync(join(b,'codex'),0o600);
  symlinkSync(join(a,'codex'),join(a,'claude'));mkdirSync(join(b,'claude'));
  const approved=approval([a,b],['codex','claude','gemini']);
  const result=data(approved);
  assert.deepEqual(result,{kind:'inventory',version:'unverified',connection:'untested',providers:[
    {provider:'codex',state:'candidate-found',attempts:[{root:0,source:'documented',state:'candidate'},{root:1,source:'documented',state:'not-executable'}]},
    {provider:'claude',state:'indeterminate',attempts:[{root:0,source:'documented',state:'unsafe-file'},{root:1,source:'documented',state:'unsafe-file'}]},
    {provider:'gemini',state:'no-candidate',attempts:[{root:0,source:'documented',state:'missing'},{root:1,source:'documented',state:'missing'}]},
  ]});
  assert.ok(!JSON.stringify(result).includes(dir));assert.ok(!JSON.stringify(result).includes(approved.context.host));assert.ok(!JSON.stringify(result).includes(approved.scope));
  assert.equal(existsSync(marker),false);
});
test('custom exact selected file never falls back; missing root is indeterminate',linux,()=>{
  const {dir,a,b}=fixture();candidate(join(a,'codex'));candidate(join(b,'wrapper'));
  const selection=approval([a,b],['codex'],{codex:join(b,'wrapper')});
  assert.deepEqual(data(selection),{kind:'inventory',version:'unverified',connection:'untested',providers:[{provider:'codex',state:'candidate-found',attempts:[{root:1,source:'custom',state:'candidate'}]}]});
  const missing=approval([a,b],['codex'],{codex:join(b,'absent')});
  assert.deepEqual(data(missing),{kind:'inventory',version:'unverified',connection:'untested',providers:[{provider:'codex',state:'no-candidate',attempts:[{root:1,source:'custom',state:'missing'}]}]});
  assert.deepEqual(data(approval([a],['codex'],{codex:join(b,'wrapper')})),{kind:'denied'});
  assert.deepEqual(data(approval([join(dir,'absent')],['ollama'])),{kind:'inventory',version:'unverified',connection:'untested',providers:[{provider:'ollama',state:'indeterminate',attempts:[{root:0,source:'documented',state:'root-unavailable'}]}]});
});
test('fresh exact consent is required both before and after real native inspection',linux,()=>{
  const {a,b}=fixture();candidate(join(a,'codex'));
  const approved=approval([a,b],['codex']);
  for(const changed of [
    {...approved,scope:'foreign-scope'}, {...approved,revision:2},
    {...approved,context:{...approved.context,consent:false}},
    {...approved,context:{...approved.context,roots:[b,a]}},
    {...approved,selection:{providers:['gemini']}},
    {...approved,selection:{providers:['codex'],custom:{codex:join(b,'other')}}},
  ]){
    let reads=0;
    assert.deepEqual(createProviderCandidateReview(approved,()=>{reads++;return changed;}).inspect(),{kind:'denied'});assert.equal(reads,1);
    reads=0;
    assert.deepEqual(createProviderCandidateReview(approved,()=>++reads===1?approved:changed).inspect(),{kind:'denied'});assert.equal(reads,2);
  }
  let reads=0;
  assert.deepEqual(createProviderCandidateReview(approved,()=>{if(++reads===2)throw new Error('private synthetic error');return approved;}).inspect(),{kind:'unavailable'});
  assert.equal(reads,2);
  const detached=createProviderCandidateReview(approved,()=>approved);
  approved.context.roots.reverse();assert.deepEqual(detached.inspect(),{kind:'denied'});
});
test('native handles close on repeated review; no execution remains true',linux,()=>{
  const {dir,a}=fixture();const marker=join(dir,'ran');candidate(join(a,'codex'),'#!/bin/sh\n: > '+JSON.stringify(marker)+'\n');
  const approved=approval([a],['codex']);const review=createProviderCandidateReview(approved,()=>approved);
  assert.equal(review.inspect().kind,'inventory');
  const fdCount=readdirSync('/proc/self/fd').length;
  for(let i=0;i<30;i++)assert.equal(review.inspect().kind,'inventory');
  assert.equal(readdirSync('/proc/self/fd').length,fdCount);assert.equal(existsSync(marker),false);
});
test('malformed and non-data host observations deny without invoking getters or proxies',()=>{
  const approved=approval(['/nimmee-disposable-fixture'],['codex']);let accesses=0;
  const getter={...approved,get context(){accesses++;return approved.context;}};
  const proxy=new Proxy(approved,{get(){accesses++;return undefined;},ownKeys(){accesses++;return [];}});
  const sparse=new Array(1);
  const invalid=[getter,proxy,{...approved,revision:0},{...approved,context:{...approved.context,consent:false}},{...approved,context:{...approved.context,roots:sparse}},{...approved,context:{...approved.context,roots:['/']}},{...approved,selection:{providers:['codex','codex']}},{...approved,selection:{providers:['other']}},{...approved,selection:{providers:['codex'],custom:{ollama:'/nimmee-disposable-fixture/w'}}},{...approved,selection:{providers:['codex'],custom:{codex:'/nimmee-disposable-fixture/nested/w'}}},{...approved,extra:'unused'}];
  for(const value of invalid){
    let reads=0;assert.deepEqual(createProviderCandidateReview(value,()=>{reads++;return approved;}).inspect(),{kind:'denied'});assert.equal(reads,0);
    assert.deepEqual(createProviderCandidateReview(approved,()=>value).inspect(),{kind:'denied'});
  }
  assert.equal(accesses,0);
});
test('unsupported native platforms explicitly refuse the exact synthetic selection',{skip:process.platform==='linux'},()=>{
  const approved=approval(['/nimmee-disposable-fixture'],['codex']);let reads=0;
  assert.deepEqual(createProviderCandidateReview(approved,()=>{reads++;return approved;}).inspect(),{kind:'unsupported-host'});assert.equal(reads,2);
});
