import type {RouteRequest,RouteSnapshot} from '../../../packages/core/src/route-planner.ts';
export type Scenario='pinned'|'fallback'|'ranked';
type Mutable<T>={-readonly [P in keyof T]:T[P]};
type Route=Mutable<RouteSnapshot['routes'][number]>;
export function syntheticRouteFixture(scenario:Scenario,mode:RouteRequest['mode']='Economy'){
  const workspace='private-synthetic-workspace',requestId='private-synthetic-request',digest='a'.repeat(64);
  function route(name:string,quality:number,cost:number,p95Ms:number):Route{
    return {binding:{route:'private-route-'+name,revision:'private-route-revision',provider:'synthetic-provider-'+name,account:'private-account-'+name,model:'synthetic-model-'+name},workspace,enabled:true,connected:true,healthy:true,privacyApproved:true,region:'synthetic-region',location:'cloud',host:'private-synthetic-device',billing:'metered',nativeSubscription:false,priceRevision:'private-price-revision',features:['text','tools'],efforts:['high','auto'],locales:['en'],contextTokens:16000,remainingTokens:16000,quote:{request:requestId,intentDigest:digest,priceRevision:'private-price-revision',starts:90,expires:120,maximumMicroUsd:cost},measurement:{profile:'code',locale:'en',expires:120,quality,p95Ms}};
  }
  const routes=[route('a',900,1200,800),route('b',850,600,500),route('c',950,1800,300)];
  if(scenario==='fallback')routes[0].connected=false;
  const snapshot:RouteSnapshot={workspace,revision:'private-registry-revision',expires:115,routes};
  const request:RouteRequest={workspace,revision:snapshot.revision,request:requestId,intentDigest:digest,profile:'code',locale:'en',features:['text','tools'],effort:'high',inputTokens:2000,outputTokens:1000,approved:routes.map(r=>r.binding),primary:scenario==='ranked'?null:routes[0].binding,pinned:scenario==='pinned',allowFallback:scenario==='fallback',allowedRegions:['synthetic-region'],allowedHosts:['private-synthetic-device'],localOnly:false,allowPaid:true,costCeilingMicroUsd:2000,qualityFloor:800,latencyTargetMs:600,hardLatencyMs:1000,mode};
  const approved={scope:'private-synthetic-scope',authorityRevision:1,request};
  const observe=()=>({...approved,snapshot});
  return {approved,observe,request,snapshot,routes,hasPrivate:(value:string)=>['private-',digest,'synthetic-region'].some(part=>value.includes(part))};
}
