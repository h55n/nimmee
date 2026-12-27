import {test} from "node:test"
import assert from "node:assert/strict"
import {matchesDelegatedScope as match, type DelegationIntent} from "../src/delegated-policy.ts"

const now=100
const scope:DelegationIntent["scope"]={operation:"artifact.send",accountId:"account-A",resourceId:"file-17",targetId:"member-3"}
const base={workspaceId:"w1",hostId:"local-x",revision:"rev-2"}
const req: DelegationIntent={...base,initiatorId:"person",executorId:"worker",scope}
function fixture(names=["person","lead","worker"]) {
  return {...base, active:true, allowedScopes:[{...scope}], hops:names.map((subjectId,i)=>({
    ...base,subjectId,parentId:i?names[i-1]:null,active:true,notBeforeMs:90,expiresAtMs:110,
    grants:[{scope:{...scope},active:true,notBeforeMs:95,expiresAtMs:105,delegateTo:names[i+1]?[names[i+1]]:[]}],
  }))}
}
test("the authority and every hop must match the entire tuple, including explicit downstream edge",()=>{
  const full=fixture(); assert.equal(match(req,full,now),true)
  for(const k of ["accountId","resourceId","targetId"] as const) {
    assert.equal(match({...req,scope:{...scope,[k]:"different"}},full,now),false)
    for(let h=0;h<3;h++) {
      const s=fixture(); s.hops[h].grants[0].scope[k]="different"
      assert.equal(match(req,s,now),false)
    }
  }
  assert.equal(match({...req,scope:{...scope,operation:"history.read"}},full,now),false)
  const none=fixture(); none.allowedScopes=[]; assert.equal(match(req,none,now),false)
  for(const field of ["workspaceId","hostId","revision","initiatorId","executorId"] as const) {
    assert.equal(match({...req,[field]:"other"},full,now),false)
  }
})
test("partial grants cannot be combined across resource, recipient or delegation edge",()=>{
  const s=fixture(), layer=s.hops[1], g=layer.grants[0]
  layer.grants=[{...g,delegateTo:[]},{...g,scope:{...g.scope,targetId:"other"},delegateTo:["worker"]}]
  assert.equal(match(req,s,now),false)
  layer.grants.push({...g,scope:{...g.scope,resourceId:"other"}})
  assert.equal(match(req,s,now),false)
  layer.grants.push({...g,delegateTo:["worker"]}); assert.equal(match(req,s,now),true)
})
test("no cross-tenant, stale, inactive or disconnected hop",()=>{
  for(let i=0;i<3;i++) {
    for(const key of ["workspaceId","hostId","revision"] as const) {
      const s=fixture();s.hops[i][key]="other";assert.equal(match(req,s,now),false)
    }
    const s=fixture();s.hops[i].active=false;assert.equal(match(req,s,now),false)
    const r=fixture();r.hops[i].grants[0].active=false;assert.equal(match(req,r,now),false)
    const p=fixture();p.hops[i].parentId="not-parent";assert.equal(match(req,p,now),false)
  }
  const off=fixture();off.active=false;assert.equal(match(req,off,now),false)
  const c=fixture(["person","lead","person","worker"]);assert.equal(match(req,c,now),false)
  const short=fixture(["person"]);assert.equal(match({...req,executorId:"person"},short,now),false)
  const old=fixture(); old.revision="rev-3"; assert.equal(match(req,old,now),false)
})
test("expiry is exclusive and starts are inclusive on both edge and subject",()=>{
  for(const [clock,ok] of [[94,false],[95,true],[104,true],[105,false],[NaN,false],[Infinity,false],[-1,false],[1.5,false]] as const)
    assert.equal(match(req,fixture(),clock),ok)
  for(const boundary of ["notBeforeMs","expiresAtMs"] as const) {
    const s=fixture();s.hops[0][boundary]=boundary==="notBeforeMs"?101:100
    assert.equal(match(req,s,100),false)
  }
})
test("full old and new requests cannot authorize dispatch after revocation",()=>{
  let snapshot=fixture()
  const checkAtExecution=()=>match(req,snapshot,now)
  assert.equal(checkAtExecution(),true)
  snapshot=structuredClone(snapshot);snapshot.hops[1].grants=[]
  assert.equal(checkAtExecution(),false)
  snapshot=fixture();snapshot.hops[0].grants[0].delegateTo=["worker"]
  assert.equal(checkAtExecution(),false)
  assert.equal(match({...req,initiatorId:"lead"},snapshot,now),false)
})
test("strict bounded JSON policy plumbing refuses malformed data; never interpret wildcards or roles",()=>{
  for(const val of [null,[],1,"",Object.create(req),{...req,role:"administrator"},{...req,scope:{...scope,targetId:"*"}},
    {...req,scope:{...scope,accountId:"account-A\n"}},{...req,scope:{...scope,targetId:"x".repeat(97)}}])
    assert.equal(match(val,fixture(),now),false)
  const accessor={...req}; Object.defineProperty(accessor,"scope",{enumerable:true,get(){throw Error("accessor invoked")}})
  assert.equal(match(accessor,fixture(),now),false)
  for(const val of [null,fixture([]),{...fixture(),wildcard:true},{...fixture(),allowedScopes:Array(129).fill(scope)}])
    assert.equal(match(req,val,now),false)
  const sparse=fixture(); delete sparse.hops[1]; assert.equal(match(req,sparse,now),false)
  const badGrant=fixture();badGrant.hops[0].grants[0].delegateTo=Array(17).fill("lead")
  assert.equal(match(req,badGrant,now),false)
  const dup=fixture();dup.hops[0].grants[0].delegateTo=["lead","lead"];assert.equal(match(req,dup,now),false)
})
test("bounded chain length, allowlist length, and authority growth cannot repair an upstream denial",()=>{
  for(let n=2;n<=17;n++) {
    const names=["person",...Array.from({length:n-2},(_,i)=>"agent-"+i),"worker"]
    assert.equal(match(req,fixture(names),now),n<=16)
  }
  const large=fixture();large.hops[0].grants=Array(129).fill(large.hops[0].grants[0]);assert.equal(match(req,large,now),false)
  // Exhaust all 8 masks of an enabled 3-hop chain against an independent intersection oracle.
  for(let mask=0;mask<8;mask++) {
    const s=fixture()
    for(let i=0;i<3;i++) if(!(mask & (1<<i))) s.hops[i].grants=[]
    assert.equal(match(req,s,now),mask===7)
    s.hops[2].grants.push(...fixture().hops[2].grants)
    assert.equal(match(req,s,now),(mask&3)===3)
  }
})
test("only the three declared operations are recognized, and a different operation never inherits a grant",()=>{
  for(const operation of ["contact.initiate","history.read","artifact.send"] as const) {
    const s=fixture(); const q={...req,scope:{...scope,operation}}
    const scoped={...s,allowedScopes:[q.scope],hops:s.hops.map(h=>({...h,grants:h.grants.map(g=>({...g,scope:q.scope}))}))}
    assert.equal(match(q,scoped,now),true)
    assert.equal(match({...q,scope:{...q.scope,operation:"admin"}},scoped,now),false)
  }
})
