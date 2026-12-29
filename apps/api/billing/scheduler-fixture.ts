import type {CloudAttempt,CloudUsage} from '../cloud-admission/plan.ts';
import {calendarMonthWindow,weeklyWindow} from '../../../packages/core/src/budget.ts';
import type {RouteRequest,RouteSnapshot} from '../../../packages/core/src/route-planner.ts';

export const now=Date.UTC(2027,1,1);
export const command:CloudAttempt={workspace:'scheduled',run:'run',step:'plan',attempt:1,hold:'hold',request:'req',intentDigest:'a'.repeat(64)};
export function fixture() {
  const usage:CloudUsage={workspace:'scheduled',plan:'free',activeRuns:0,cloudAgents:1,expires:now+60000,
    week:{...weeklyWindow(now),limit:100,used:0,held:0},month:{...calendarMonthWindow(now),limit:100,used:0,held:0},
    wallet:{balance:0,held:0,monthCap:0,monthUsed:0,monthHeld:0,consent:false}};
  const routes:RouteSnapshot['routes']=[12,8].map((price,i)=>({
    binding:{route:i?'alt':'r',revision:'r1',provider:'synthetic',account:'account'+i,model:'m'+i},
    workspace:'scheduled',enabled:true,connected:true,healthy:true,privacyApproved:true,region:'IN',host:'cloud1',
    location:'cloud',billing:'metered',nativeSubscription:false,priceRevision:'v1',
    features:i?['text']:['text','image'],efforts:['auto'],locales:['hi'],contextTokens:8192,remainingTokens:5000,
    quote:{request:'req',intentDigest:command.intentDigest,priceRevision:'v1',starts:now,expires:now+30000,maximumMicroUsd:price},
    measurement:{profile:'summarize',locale:'hi',expires:now+20000,quality:i?820:970,p95Ms:500}
  }));
  const registry:RouteSnapshot={workspace:'scheduled',revision:'registry',expires:now+50000,routes};
  const ask:RouteRequest={workspace:'scheduled',revision:'registry',request:'req',intentDigest:command.intentDigest,
    profile:'summarize',locale:'hi',features:['text'],effort:'auto',inputTokens:1000,outputTokens:200,
    approved:routes.map(row=>row.binding),primary:null,pinned:false,allowFallback:false,allowedRegions:['IN'],
    allowedHosts:['cloud1'],localOnly:false,allowPaid:true,costCeilingMicroUsd:1000,qualityFloor:800,
    latencyTargetMs:600,hardLatencyMs:900,mode:'Intelligence'};
  return {usage,request:ask,registry,now,due:now};
}
