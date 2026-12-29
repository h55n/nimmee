import {test} from "node:test";
import assert from "node:assert/strict";
import {selectRoute as pick,type RouteRequest,type RouteSnapshot} from "../src/route-planner.ts";
type Route=RouteSnapshot["routes"][number];
type Mutable<T>={-readonly [P in keyof T]:T[P]};
type MutableRoute=Mutable<Route>;
const q=(route:string,provider:string,model:string)=>({route,revision:"route-rev-1",provider,account:"account-"+route,model});
const now=100;
function candidate(route:string,quality:number,price:number,latency:number):MutableRoute{
  return {binding:q(route,"provider-"+route,"model-"+route),workspace:"workspace",enabled:true,connected:true,healthy:true,privacyApproved:true,
    region:"IN",location:"cloud",host:"host-cloud",billing:"metered",nativeSubscription:false,priceRevision:"price-1",
    features:["text","tools"],efforts:["high","auto"],locales:["en","hi"],
    contextTokens:16000,remainingTokens:16000,quote:{request:"request-1",intentDigest:"a".repeat(64),priceRevision:"price-1",starts:90,expires:120,maximumMicroUsd:price},
    measurement:{profile:"code",locale:"en",expires:120,quality,p95Ms:latency}};
}
const fixture=()=>{
  const routes=[candidate("a",900,1200,800),candidate("b",850,600,500),candidate("c",950,1800,300)];
  const snapshot:RouteSnapshot={workspace:"workspace",revision:"snapshot-1",expires:115,routes};
  const ask:RouteRequest={workspace:"workspace",revision:"snapshot-1",request:"request-1",intentDigest:"a".repeat(64),profile:"code",locale:"en",
    features:["text","tools"],effort:"high",inputTokens:2000,outputTokens:1000,approved:routes.map(x=>x.binding),
    primary:null,pinned:false,allowFallback:false,allowedRegions:["IN"],allowedHosts:["host-cloud"],localOnly:false,allowPaid:true,
    costCeilingMicroUsd:2000,qualityFloor:800,latencyTargetMs:600,hardLatencyMs:1000,mode:"Economy"};
  return {routes,snapshot,ask};
};
function selected(ask:unknown,s:unknown,expected:string,why?:string){
  const r=pick(ask,s,now);assert.equal(r.kind,"selected");
  if(r.kind!=="selected")assert.fail();
  assert.equal(r.binding.route,expected);
  if(why)assert.equal(r.reason,why);
  return r;
}
function primary(r:RouteRequest,s:RouteSnapshot,focus:Route){
  return {...r,approved:s.routes.map(x=>x.binding),primary:focus.binding,pinned:true};
}

test("actual routing modes apply deterministic quality, latency and maximum-cost limits",()=>{
  const {ask,snapshot}=fixture();
  assert.equal(selected(ask,snapshot,"b","ranked").maximumMicroUsd,600);
  selected({...ask,mode:"Intelligence"},snapshot,"c");
  selected({...ask,mode:"Balanced",latencyTargetMs:450},snapshot,"c");
  assert.deepEqual(pick({...ask,mode:"Intelligence",costCeilingMicroUsd:500},snapshot,now),{kind:"unavailable",reason:"no_eligible_route"});
  assert.deepEqual(pick({...ask,mode:"Balanced",latencyTargetMs:200},snapshot,now),{kind:"unavailable",reason:"no_eligible_route"});
});
test("pin chooses exact binding even if cheaper or stronger alternatives exist, no implicit fallback",()=>{
  const {ask,snapshot,routes}=fixture();const a=primary(ask,snapshot,routes[0]);
  selected({...a,mode:"Intelligence",allowFallback:true},snapshot,"a","primary");
  routes[0].connected=false;
  assert.deepEqual(pick({...a,allowFallback:true},snapshot,now),{kind:"unavailable",reason:"unavailable"});
  assert.equal(pick({...a,pinned:false,allowFallback:false},snapshot,now).kind,"unavailable");
  selected({...a,pinned:false,allowFallback:true},snapshot,"b","explicit_fallback");
  assert.equal(pick({...a,pinned:false,allowFallback:true,approved:[a.primary]},snapshot,now).kind,"unavailable");
});
test("only the full route revision/provider/account/model binding authorizes selection",()=>{
  for(const k of ["revision","provider","account","model"] as const){
    const {ask,snapshot,routes}=fixture();const a=primary(ask,snapshot,routes[0]);
    routes[0].binding={...routes[0].binding,[k]:"changed-id"};
    assert.deepEqual(pick(a,snapshot,now),{kind:"unavailable",reason:"binding_changed"});
  }
  const {ask,snapshot,routes}=fixture();
  assert.deepEqual(pick({...ask,primary:routes[0].binding,pinned:true,approved:[routes[1].binding]},snapshot,now),{kind:"unavailable",reason:"missing_route"});
});
test("provider readiness, role privacy, region and approved host are non-negotiable",()=>{
  for(const [key,value,reason] of [["enabled",false,"unavailable"],["healthy",false,"unavailable"],["privacyApproved",false,"privacy"],
    ["region","other","privacy"],["host","other","location"]] as const){
    const {ask,snapshot,routes}=fixture();const a=primary(ask,snapshot,routes[0]);
    const changed={...routes[0],[key]:value};
    assert.deepEqual(pick(a,{...snapshot,routes:[changed,...routes.slice(1)]},now),{kind:"unavailable",reason});
  }
});
test("local and native subscription workflows require exact authorized host and no relayed subscription",()=>{
  const {ask,snapshot,routes}=fixture();const p=primary(ask,snapshot,routes[0]);
  assert.deepEqual(pick({...p,localOnly:true},snapshot,now),{kind:"unavailable",reason:"location"});
  const sub={...routes[0],billing:"subscription" as const,nativeSubscription:true,quote:{...routes[0].quote!,maximumMicroUsd:0}};
  assert.deepEqual(pick(p,{...snapshot,routes:[sub]},now),{kind:"unavailable",reason:"location"});
  const local={...sub,host:"device-x",location:"local" as const};
  assert.deepEqual(pick({...p,localOnly:true},{...snapshot,routes:[local]},now),{kind:"unavailable",reason:"location"});
  selected({...p,allowedHosts:["device-x"],localOnly:true,allowPaid:false},{...snapshot,routes:[local]},"a");
  assert.deepEqual(pick({...p,allowedHosts:["device-x"],allowPaid:false},{...snapshot,routes:[{...local,nativeSubscription:false}]},now),{kind:"unavailable",reason:"location"});
});
test("paid fallback is never authorized by a zero quote, even on a metered candidate",()=>{
  const {ask,snapshot,routes}=fixture();const p=primary(ask,snapshot,routes[0]);
  routes[0].quote={...routes[0].quote!,maximumMicroUsd:0};
  assert.deepEqual(pick({...p,allowPaid:false},snapshot,now),{kind:"unavailable",reason:"cost"});
  selected({...p,allowPaid:true,costCeilingMicroUsd:0},snapshot,"a");
});
test("quote must bind exact logical request and price revision, validity is end-exclusive",()=>{
  for(const q of [null,{request:"other"},{intentDigest:"b".repeat(64)},{priceRevision:"old"},{starts:101},{expires:100}] as const){
    const {ask,snapshot,routes}=fixture();const p=primary(ask,snapshot,routes[0]);
    routes[0].quote=q===null?null:{...routes[0].quote!,...q};
    assert.deepEqual(pick(p,snapshot,now),{kind:"unavailable",reason:"price"});
  }
  const {ask,snapshot,routes}=fixture();const p=primary(ask,snapshot,routes[0]);
  assert.deepEqual(pick({...p,intentDigest:"b".repeat(64)},snapshot,now),{kind:"unavailable",reason:"price"});
  routes[0].quote={...routes[0].quote!,starts:now,maximumMicroUsd:ask.costCeilingMicroUsd};
  selected(p,snapshot,"a");
});
test("modality, locale, exact reasoning effort and full input/output token quota are checked",()=>{
  const {ask,snapshot,routes}=fixture();const p=primary(ask,snapshot,routes[0]);
  for(const change of [{features:["image"]},{locale:"fr"},{effort:"unsupported"}])
    assert.deepEqual(pick({...p,...change},snapshot,now),{kind:"unavailable",reason:"features"});
  for(const field of ["remainingTokens","contextTokens"] as const){
    const changed={...routes[0],[field]:2999};
    assert.deepEqual(pick(p,{...snapshot,routes:[changed]},now),{kind:"unavailable",reason:"quota"});
    selected(p,{...snapshot,routes:[{...routes[0],[field]:3000}]},"a");
  }
  assert.equal(pick({...p,inputTokens:Number.MAX_SAFE_INTEGER},snapshot,now).kind,"unavailable");
});
test("unmeasured, stale or wrong-profile observations must not be used for quality ranking",()=>{
  for(const m of [null,{locale:"hi"},{profile:"chat"},{expires:now}] as const){
    const {ask,snapshot,routes}=fixture();const p=primary(ask,snapshot,routes[0]);
    routes[0].measurement=m===null?null:{...routes[0].measurement!,...m};
    assert.deepEqual(pick(p,snapshot,now),{kind:"unavailable",reason:"measurement"});
  }
  const {ask,snapshot,routes}=fixture();
  assert.deepEqual(pick({...primary(ask,snapshot,routes[0]),qualityFloor:901},snapshot,now),{kind:"unavailable",reason:"quality"});
  assert.deepEqual(pick({...primary(ask,snapshot,routes[0]),hardLatencyMs:700},snapshot,now),{kind:"unavailable",reason:"latency"});
});
test("a stale workspace/registry/clock or unapproved route cannot leak another tenant choice",()=>{
  const {ask,snapshot,routes}=fixture();
  for(const s of [{...snapshot,workspace:"other"},{...snapshot,revision:"new"},{...snapshot,expires:100}])
    assert.equal(pick(ask,s,now).kind,"unavailable");
  const foreign={...routes[0],workspace:"victim"};assert.deepEqual(pick(ask,{...snapshot,routes:[foreign]},now),{kind:"unavailable",reason:"invalid"});
  assert.deepEqual(pick({...ask,approved:[{...routes[0].binding,account:"other"}]},snapshot,now),{kind:"unavailable",reason:"no_eligible_route"});
});
test("invalid integer values, duplicate routes/consents, max rows and unknown restrictions fail closed",()=>{
  const {ask,snapshot,routes}=fixture();
  for(const p of [{...ask,costCeilingMicroUsd:NaN},{...ask,mode:"untrusted"},
    {...ask,approved:[routes[0].binding,routes[0].binding]},{...ask,paidOverride:true},{...ask,effort:"*"}])
    assert.deepEqual(pick(p,snapshot,now),{kind:"unavailable",reason:"invalid"});
  assert.deepEqual(pick(ask,{...snapshot,routes:[routes[0],routes[0]]},now),{kind:"unavailable",reason:"invalid"});
  assert.deepEqual(pick(ask,{...snapshot,routes:Array(257).fill(routes[0])},now),{kind:"unavailable",reason:"invalid"});
  assert.deepEqual(pick(ask,snapshot,-1),{kind:"unavailable",reason:"invalid"});
});
test("tie ordering is bytewise and independent of registry/list order, no private metadata escapes",()=>{
  const {ask,snapshot,routes}=fixture();
  for(const r of routes){r.quote={...r.quote!,maximumMicroUsd:0};r.measurement={...r.measurement!,quality:900,p95Ms:400};}
  for(const mode of ["Economy","Balanced","Intelligence"] as const)
    for(const reversed of [false,true]){
      const ordered=reversed?[...routes].reverse():routes;
      const r=selected({...ask,mode,approved:ordered.map(x=>x.binding)},{...snapshot,routes:ordered},"a");
      assert.deepEqual(Object.keys(r).sort(),["binding","kind","maximumMicroUsd","p95Ms","priceRevision","quality","reason","registryRevision"].sort());
    }
});
