type Binding = Readonly<{route: string; revision: string; provider: string; account: string; model: string}>;
type Mode = "Economy"|"Balanced"|"Intelligence";
type Billing = "local"|"subscription"|"metered";
type Location = "local"|"cloud";
type Quote = Readonly<{request: string; intentDigest:string; priceRevision: string; starts: number; expires: number; maximumMicroUsd: number}>;
type Measurement = Readonly<{profile: string; locale:string; expires:number; quality: number; p95Ms: number}>;
type Route = Readonly<{
  binding: Binding; workspace: string; enabled: boolean; connected: boolean; healthy: boolean; privacyApproved: boolean;
  region: string; location: Location; host: string; billing: Billing; nativeSubscription: boolean; priceRevision:string;
  features: readonly string[]; efforts: readonly string[]; locales: readonly string[];
  contextTokens: number; remainingTokens: number; quote: Quote|null; measurement: Measurement|null;
}>;
export type RouteSnapshot = Readonly<{workspace:string; revision:string; expires:number; routes:readonly Route[]}>;
export type RouteRequest = Readonly<{
  workspace:string; revision:string; request:string; intentDigest:string; profile:string; locale:string;
  features:readonly string[]; effort:string; inputTokens:number; outputTokens:number;
  approved:readonly Binding[]; primary:Binding|null; pinned:boolean; allowFallback:boolean;
  allowedRegions:readonly string[]; allowedHosts:readonly string[]; localOnly:boolean; allowPaid:boolean;
  costCeilingMicroUsd:number; qualityFloor:number; latencyTargetMs:number; hardLatencyMs:number; mode:Mode;
}>;
type Failure = "invalid"|"stale"|"missing_route"|"binding_changed"|"unavailable"|"privacy"|"location"|"features"|"quota"|"price"|"cost"|"measurement"|"quality"|"latency"|"no_eligible_route";
export type RouteDecision =
  | Readonly<{kind:"unavailable"; reason:Failure}>
  | Readonly<{kind:"selected"; binding:Binding; registryRevision:string; priceRevision:string; maximumMicroUsd:number;
      p95Ms:number; quality:number; reason:"primary"|"explicit_fallback"|"ranked"}>;

function object(v:unknown,fields:readonly string[]):v is Record<string,unknown>{
  return v!==null&&typeof v==="object"&&(Object.getPrototypeOf(v)===Object.prototype||Object.getPrototypeOf(v)===null)&&
    Reflect.ownKeys(v).length===fields.length&&fields.every(k=>{
      const d=Object.getOwnPropertyDescriptor(v,k);return !!d&&d.enumerable===true&&"value" in d;
    });
}
const id=(v:unknown):v is string=>typeof v==="string"&&v.length>0&&v.length<=96&&!/[^A-Za-z0-9_.:-]/.test(v)&&/^[A-Za-z0-9]/.test(v);
const digest=(v:unknown):v is string=>typeof v==="string"&&v.length===64&&!/[^a-f0-9]/.test(v);
const amount=(n:unknown):n is number=>typeof n==="number"&&Number.isSafeInteger(n)&&n>=0;
const flag=(n:unknown):n is boolean=>typeof n==="boolean";
const quality=(n:unknown):n is number=>amount(n)&&n<=1000;
const positive=(n:unknown):n is number=>amount(n)&&n>0;
function arrayOf<T>(v:unknown,max:number,p:(n:unknown)=>n is T):v is readonly T[]{
  if(!Array.isArray(v)||Object.getPrototypeOf(v)!==Array.prototype||v.length>max)return false;
  for(let i=0;i<v.length;i++){
    const d=Object.getOwnPropertyDescriptor(v,i);if(!d||!("value" in d)||!p(d.value))return false;
  }
  return true;
}
const ids=(v:unknown):v is readonly string[]=>arrayOf(v,64,id)&&new Set(v).size===v.length;
function binding(v:unknown):v is Binding{
  return object(v,["route","revision","provider","account","model"])&&id(v.route)&&id(v.revision)&&id(v.provider)&&id(v.account)&&id(v.model);
}
const same=(a:Binding,b:Binding):boolean=>a.route===b.route&&a.revision===b.revision&&a.provider===b.provider&&a.account===b.account&&a.model===b.model;
function quote(v:unknown):v is Quote{
  return object(v,["request","intentDigest","priceRevision","starts","expires","maximumMicroUsd"])&&id(v.request)&&digest(v.intentDigest)&&id(v.priceRevision)&&
    amount(v.starts)&&amount(v.expires)&&v.starts<v.expires&&amount(v.maximumMicroUsd);
}
function measured(v:unknown):v is Measurement{
  return object(v,["profile","locale","expires","quality","p95Ms"])&&id(v.profile)&&id(v.locale)&&amount(v.expires)&&quality(v.quality)&&positive(v.p95Ms);
}
function route(v:unknown):v is Route{
  return object(v,["binding","workspace","enabled","connected","healthy","privacyApproved","region","location","host","billing","nativeSubscription","priceRevision",
      "features","efforts","locales","contextTokens","remainingTokens","quote","measurement"])&&binding(v.binding)&&id(v.workspace)&&
    flag(v.enabled)&&flag(v.connected)&&flag(v.healthy)&&flag(v.privacyApproved)&&id(v.region)&&(v.location==="local"||v.location==="cloud")&&id(v.host)&&
    (v.billing==="local"||v.billing==="subscription"||v.billing==="metered")&&flag(v.nativeSubscription)&&id(v.priceRevision)&&ids(v.features)&&ids(v.efforts)&&ids(v.locales)&&
    positive(v.contextTokens)&&amount(v.remainingTokens)&&(v.quote===null||quote(v.quote))&&(v.measurement===null||measured(v.measurement));
}
function snapshot(v:unknown):v is RouteSnapshot{
  return object(v,["workspace","revision","expires","routes"])&&id(v.workspace)&&id(v.revision)&&amount(v.expires)&&arrayOf(v.routes,256,route)&&
    new Set(v.routes.map(x=>x.binding.route)).size===v.routes.length&&v.routes.every(x=>x.workspace===v.workspace);
}
function request(v:unknown):v is RouteRequest{
  return object(v,["workspace","revision","request","intentDigest","profile","locale","features","effort","inputTokens","outputTokens","approved","primary",
      "pinned","allowFallback","allowedRegions","allowedHosts","localOnly","allowPaid","costCeilingMicroUsd","qualityFloor","latencyTargetMs","hardLatencyMs","mode"])&&
    id(v.workspace)&&id(v.revision)&&id(v.request)&&digest(v.intentDigest)&&id(v.profile)&&id(v.locale)&&ids(v.features)&&id(v.effort)&&amount(v.inputTokens)&&positive(v.outputTokens)&&
    amount(v.inputTokens+v.outputTokens)&&arrayOf(v.approved,64,binding)&&new Set(v.approved.map(x=>x.route)).size===v.approved.length&&
    (v.primary===null||binding(v.primary))&&flag(v.pinned)&&flag(v.allowFallback)&&(!v.pinned||v.primary!==null)&&ids(v.allowedRegions)&&ids(v.allowedHosts)&&
    flag(v.localOnly)&&flag(v.allowPaid)&&amount(v.costCeilingMicroUsd)&&quality(v.qualityFloor)&&positive(v.latencyTargetMs)&&positive(v.hardLatencyMs)&&
    v.latencyTargetMs<=v.hardLatencyMs&&(v.mode==="Economy"||v.mode==="Balanced"||v.mode==="Intelligence");
}
type Eligible = {route:Route;quote:Quote;measurement:Measurement};

function check(r:Route,ask:RouteRequest,approved:Binding,now:number):Eligible|Failure{
  if(!same(r.binding,approved))return "binding_changed";
  if(!r.enabled||!r.connected||!r.healthy)return "unavailable";
  if(!r.privacyApproved||!ask.allowedRegions.includes(r.region))return "privacy";
  if(!ask.allowedHosts.includes(r.host)||(ask.localOnly&&r.location!=="local")||
    (r.billing==="subscription"&&(r.location!=="local"||!r.nativeSubscription))||
    (r.billing==="local"&&r.location!=="local")||
    (r.billing!=="subscription"&&r.nativeSubscription))return "location";
  if(!r.locales.includes(ask.locale)||!r.efforts.includes(ask.effort)||!ask.features.every(x=>r.features.includes(x)))return "features";
  const total=ask.inputTokens+ask.outputTokens;
  if(total>r.contextTokens||total>r.remainingTokens)return "quota";
  const q=r.quote;
  if(!q||q.request!==ask.request||q.intentDigest!==ask.intentDigest||q.priceRevision!==r.priceRevision||now<q.starts||now>=q.expires||
    (r.billing!=="metered"&&q.maximumMicroUsd!==0))return "price";
  if((r.billing==="metered"&&!ask.allowPaid)||q.maximumMicroUsd>ask.costCeilingMicroUsd)return "cost";
  const m=r.measurement;
  if(!m||m.profile!==ask.profile||m.locale!==ask.locale||now>=m.expires)return "measurement";
  if(m.quality<ask.qualityFloor)return "quality";
  if(m.p95Ms>ask.hardLatencyMs||(ask.mode==="Balanced"&&m.p95Ms>ask.latencyTargetMs))return "latency";
  return {route:r,quote:q,measurement:m};
}
const fail=(reason:Failure):RouteDecision=>({kind:"unavailable",reason});
const choose=(r:Eligible,revision:string,reason:"primary"|"explicit_fallback"|"ranked"):RouteDecision=>({
  kind:"selected",binding:{...r.route.binding},registryRevision:revision,priceRevision:r.quote.priceRevision,
  maximumMicroUsd:r.quote.maximumMicroUsd,p95Ms:r.measurement.p95Ms,quality:r.measurement.quality,reason
});
const ascii=(a:string,b:string)=>a<b?-1:a>b?1:0;
const cmp=(a:number,b:number)=>a<b?-1:a>b?1:0;
function rank(a:Eligible,b:Eligible,mode:Mode):number{
  const byQuality=cmp(b.measurement.quality,a.measurement.quality);
  const byCost=cmp(a.quote.maximumMicroUsd,b.quote.maximumMicroUsd);
  const byLatency=cmp(a.measurement.p95Ms,b.measurement.p95Ms);
  return (mode==="Intelligence"?byQuality||byCost:byCost||byQuality)||byLatency||ascii(a.route.binding.route,b.route.binding.route);
}

/** Consume an authority-filtered JSON snapshot, not a client policy or a reusable permission. */
export function selectRoute(askValue:unknown,snapshotValue:unknown,now:number):RouteDecision{
  if(!amount(now)||!request(askValue)||!snapshot(snapshotValue))return fail("invalid");
  const ask=askValue,snap=snapshotValue;
  if(ask.workspace!==snap.workspace||ask.revision!==snap.revision||now>=snap.expires)return fail("stale");
  const routes=new Map(snap.routes.map(x=>[x.binding.route,x]));
  const evaluate=(allowed:Binding):Eligible|Failure=>{const found=routes.get(allowed.route);return found?check(found,ask,allowed,now):"missing_route"};
  if(ask.primary){
    const approved=ask.approved.find(x=>same(x,ask.primary!));
    if(!approved)return fail("missing_route");
    const value=evaluate(approved);
    if(typeof value!=="string")return choose(value,snap.revision,"primary");
    if(ask.pinned||!ask.allowFallback)return fail(value);
  }
  const eligible:Eligible[]=[];
  for(const b of ask.approved){
    if(ask.primary&&b.route===ask.primary.route)continue;
    const candidate=evaluate(b);
    if(typeof candidate!=="string")eligible.push(candidate);
  }
  eligible.sort((a,b)=>rank(a,b,ask.mode));
  return eligible.length?choose(eligible[0],snap.revision,ask.primary?"explicit_fallback":"ranked"):fail("no_eligible_route");
}
