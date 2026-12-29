import {test} from 'node:test';
import assert from 'node:assert/strict';
import {planCloudAttempt,recheckCloudEstimate,type CloudAttempt,type CloudUsage} from '../../../apps/api/cloud-admission/plan.ts';
import {calendarMonthWindow,weeklyWindow,PLANS,type Plan} from '../src/budget.ts';
import type {RouteRequest,RouteSnapshot} from '../src/route-planner.ts';

const now=Date.UTC(2026,11,29);
const command:CloudAttempt={workspace:'team',run:'run',step:'plan',attempt:1,hold:'hold',request:'req',intentDigest:'a'.repeat(64)};
function fixture() {
  const usage:CloudUsage={workspace:'team',plan:'free',activeRuns:0,cloudAgents:1,expires:now+60000,
    week:{...weeklyWindow(now),limit:50000,used:0,held:0},month:{...calendarMonthWindow(now),limit:200000,used:0,held:0},
    wallet:{balance:0,held:0,monthCap:0,monthUsed:0,monthHeld:0,consent:false}};
  const routes:RouteSnapshot['routes']=[900,300].map((price,i)=>({
    binding:{route:'route'+i,revision:'r1',provider:'p'+i,account:'account'+i,model:'m'+i},
    workspace:'team',enabled:true,connected:true,healthy:true,privacyApproved:true,region:'IN',host:'cloud1',
    location:'cloud',billing:'metered',nativeSubscription:false,priceRevision:'rate1',
    features:i?['text']:['text','image'],efforts:['auto'],locales:['hi'],contextTokens:8192,remainingTokens:5000,
    quote:{request:'req',intentDigest:command.intentDigest,priceRevision:'rate1',starts:now,expires:now+30000,maximumMicroUsd:price},
    measurement:{profile:'summarize',locale:'hi',expires:now+20000,quality:i?820:970,p95Ms:500}
  }));
  const registry:RouteSnapshot={workspace:'team',revision:'registry',expires:now+50000,routes};
  const ask:RouteRequest={workspace:'team',revision:'registry',request:'req',intentDigest:command.intentDigest,
    profile:'summarize',locale:'hi',features:['text'],effort:'auto',inputTokens:1000,outputTokens:200,
    approved:routes.map(row=>row.binding),primary:null,pinned:false,allowFallback:false,allowedRegions:['IN'],
    allowedHosts:['cloud1'],localOnly:false,allowPaid:true,costCeilingMicroUsd:1000,qualityFloor:800,
    latencyTargetMs:600,hardLatencyMs:900,mode:'Intelligence'};
  const plan=(use:Partial<CloudUsage>={},req:Partial<RouteRequest>={},snap:Partial<RouteSnapshot>={},step:Partial<CloudAttempt>={})=>
    planCloudAttempt({...command,...step},{...usage,...use},{...ask,...req},{...registry,...snap},now);
  return {usage,ask,registry,plan,routes};
}

test('planner, worker and vision requests use measured routes and exact reserve parameters',()=>{
  const {plan}=fixture();
  const result=plan();
  assert.equal(result.kind,'estimate');
  assert.deepEqual(result.reserve,['hold','run','plan',1,'route0','rate1','p0','account0','900']);
  assert.equal(result.expires,now+20000);
  assert.ok(Object.isFrozen(result)&&Object.isFrozen(result.binding)&&Object.isFrozen(result.reserve));
  const worker=plan({},{mode:'Economy'});
  assert.equal(worker.kind,'estimate');
  assert.equal(worker.maximumMicroUsd,300);
  const vision=plan({},{mode:'Economy',features:['image']});
  assert.equal(vision.kind,'estimate');
  assert.equal(vision.maximumMicroUsd,900);
  assert.equal(plan({},{features:['audio']}).kind,'blocked');
});

test('affordability limits ranking without overriding a pin or inventing fallback consent',()=>{
  const {plan,usage,routes}=fixture();
  const reduced={week:{...usage.week,used:49000,held:700}};
  const primary=routes[0].binding;
  assert.equal(plan(reduced,{primary}).reason,'budget');
  assert.equal(plan(reduced,{primary,pinned:true,allowFallback:true}).kind,'blocked');
  const result=plan(reduced,{primary,allowFallback:true});
  assert.equal(result.kind,'estimate');
  assert.equal(result.reason,'explicit_fallback');
  assert.equal(result.includedMicroUsd,300);
  assert.equal(result.prepaidMicroUsd,0);
  assert.equal(plan(reduced,{features:['image']}).reason,'budget');
  assert.equal(plan(reduced,{allowPaid:false}).kind,'blocked');
});

test('month, weekly, wallet and prepaid holds are independently binding',()=>{
  const {plan,usage}=fixture();
  const month={...usage.month,limit:500,used:100,held:200};
  const wallet={consent:true,balance:140,held:40,monthCap:180,monthUsed:60,monthHeld:20};
  const result=plan({month,wallet});
  assert.equal(result.kind,'estimate');
  assert.equal(result.includedMicroUsd,200);
  assert.equal(result.prepaidMicroUsd,100);
  for(const change of [{consent:false},{balance:139},{monthCap:179},{monthHeld:21},{held:41}]){
    assert.equal(plan({month,wallet:{...wallet,...change}}).kind,'blocked');
  }
  assert.equal(plan({month:{...month,used:0,held:0,limit:299}}).reason,'budget');
  assert.equal(plan({week:{...usage.week,limit:999999,used:49701}}).reason,'budget');
});

test('all four tiers enforce concurrency and agent counts with no extra run at the cap',()=>{
  const {plan}=fixture();
  for(const tier of Object.keys(PLANS) as Plan[]){
    const limits=PLANS[tier];
    assert.equal(plan({plan:tier,activeRuns:limits.concurrentRuns-1,cloudAgents:limits.cloudAgents}).kind,'estimate');
    assert.equal(plan({plan:tier,activeRuns:limits.concurrentRuns}).reason,'capacity');
    assert.equal(plan({plan:tier,cloudAgents:limits.cloudAgents+1}).reason,'capacity');
  }
});

test('expired entitlement, changed request or route, and unsafe quantities never yield an estimate',()=>{
  const {plan,usage,routes}=fixture();
  for(const changed of [{workspace:'foreign'},{request:'other'},{intentDigest:'b'.repeat(64)},{attempt:0},{attempt:2147483648},{hold:''}]){
    assert.equal(plan({},{},{},changed).kind,'blocked');
  }
  assert.equal(plan({expires:now}).reason,'expired');
  assert.equal(plan({week:{...usage.week,startMs:usage.week.startMs-1}}).reason,'expired');
  assert.equal(plan({month:{...usage.month,endMs:now+1}}).reason,'expired');
  const paid=plan({plan:'pro',month:{...usage.month,endMs:now+1}});
  assert.equal(paid.kind,'estimate');
  assert.equal(paid.expires,now+1);
  assert.equal(plan({week:{...usage.week,held:NaN}}).reason,'invalid');
  assert.equal(plan({},{},{expires:now}).kind,'blocked');
  assert.equal(plan({},{allowedRegions:['UK']}).kind,'blocked');
  assert.equal(plan({},{},{routes:routes.map(row=>({...row,location:'local'}))}).kind,'blocked');
  assert.equal(plan({},{},{routes:routes.map(row=>({...row,priceRevision:'changed'}))}).kind,'blocked');
  assert.equal(plan({},{},{routes:routes.map(row=>({...row,privacyApproved:false}))}).kind,'blocked');
});

test('a delayed proposal cannot switch route, attempt, account or funding silently',()=>{
  const {plan,usage,ask,registry,routes}=fixture();
  const first=plan();
  assert.equal(first.kind,'estimate');
  assert.equal(recheckCloudEstimate(first,command,usage,ask,registry,now+1).kind,'estimate');
  assert.equal(recheckCloudEstimate(first,command,usage,ask,registry,now-1).reason,'expired');
  assert.equal(recheckCloudEstimate(first,command,usage,ask,registry,first.expires).reason,'expired');
  for(const delta of [{run:'changed'},{step:'next'},{hold:'different'},{attempt:2}]){
    assert.equal(recheckCloudEstimate(first,{...command,...delta},usage,ask,registry,now).kind,'blocked');
  }
  const newFunding={...usage,week:{...usage.week,held:49500},
    wallet:{...usage.wallet,monthCap:500,balance:500,consent:true}};
  assert.equal(plan(newFunding).kind,'estimate');
  assert.equal(recheckCloudEstimate(first,command,newFunding,ask,registry,now).kind,'blocked');
  const changed=routes.map(row=>({...row,binding:{...row.binding,account:'new-account'}}));
  assert.equal(recheckCloudEstimate(first,command,usage,{...ask,approved:changed.map(r=>r.binding)},
    {...registry,routes:changed},now).kind,'blocked');
  assert.equal(recheckCloudEstimate(first,command,usage,{...ask,mode:'Economy'},registry,now).kind,'blocked');
});

test('included and prepaid estimates conserve exact integer cost over plan edges',()=>{
  const {plan,usage}=fixture();
  for (const used of [0,49099,49100,49101,49700,50000]) {
    for (const balance of [0,1,299,300,899,900]) {
      const decision=plan({week:{...usage.week,used},wallet:{...usage.wallet,consent:true,balance,monthCap:900}});
      const available=50000-used+balance;
      if(available<300){assert.equal(decision.kind,'blocked');continue;}
      assert.equal(decision.kind,'estimate');
      assert.equal(decision.maximumMicroUsd,available>=900?900:300);
      assert.equal(decision.includedMicroUsd+decision.prepaidMicroUsd,decision.maximumMicroUsd);
      assert.ok(decision.prepaidMicroUsd<=balance);
    }
  }
});

test('ledger identifiers preserve opaque scalars without changing routing scope',()=>{
  const {plan}=fixture();
  for (const key of ['run','step','hold']) {
    for (const value of ['作業42','x'.repeat(97),'😀'.repeat(256),'e\u0301']) {
      const result=plan({},{},{},{[key]:value});
      assert.equal(result.kind,'estimate');
      assert.ok(result.reserve.includes(value));
    }
    for (const value of ['','\0','\n','\x7f','\ud800','x'.repeat(257)]) {
      assert.equal(plan({},{},{},{[key]:value}).kind,'blocked');
    }
  }
  assert.equal(plan({},{},{},{request:'作業42'}).kind,'blocked');
});
