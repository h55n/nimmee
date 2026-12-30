import assert from "node:assert/strict";
import {execFile} from "node:child_process";
import {mkdtempSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {DatabaseSync} from "node:sqlite";
import {test} from "node:test";
import type {TestContext} from "node:test";
import {promisify} from "node:util";
import {AgentProfiles} from "../agent-profiles/index.ts";
import type {Authority,Confirmation,Permission,Preview} from "../agent-profiles/index.ts";
import type {Profile,Request} from "../agent-profiles/spec.ts";
import {inspectProfileConflict,prepareResolvedProfileEdit,profileConflictFingerprint,ProfileConflictUnavailable} from "./index.ts";
import type {ConflictAuthorityRequest,CurrentConflictAuthority,ProfileConflictBinding,ConflictChoices} from "./index.ts";

const scope:Authority=Object.freeze({workspaceId:"fixture-workspace",subjectId:"fixture-subject",authorizationRevision:1,policyRevision:1});
const initial:Profile=Object.freeze({name:"Research helper",job:"Review documents",instructions:"Read public sources only.\nSynthetic original.",
  avatar:"leaf",color:"#aaca11",backdrop:"linen",notifications:"all"});
const clock=()=>Date.parse("2026-12-01T10:00:00.000Z");
const privateCanary="SYNTHETIC_PRIVATE_PROFILE_CANARY";
const child=promisify(execFile);
const sameScope=(a:Authority,b:Authority)=>Object.keys(scope).every(key=>a[key as keyof Authority]===b[key as keyof Authority]);
const code=(error:unknown)=>error instanceof ProfileConflictUnavailable&&error.code==="unavailable"&&error.message==="Profile conflict review unavailable"&&!Object.hasOwn(error,"cause");

function fixture(t:TestContext){
  const file=join(mkdtempSync(join(tmpdir(),"nimmee-profile-conflict-")),"private.sqlite");
  const approved=new Map<string,string>();
  let underlying:(authority:Authority,operation:Permission)=>boolean=(authority)=>sameScope(scope,authority);
  const make=()=>new AgentProfiles(file,{clock,authorize:(a,p)=>underlying(a,p),
    confirmReview:(proof:Confirmation)=>approved.get(proof.reviewId)===proof.reviewDigest&&sameScope(proof.destination,scope)&&proof.source===null});
  let store=make(),other=make();
  const create:Request={kind:"create",profile:initial};
  function proof(p:Preview,key:string){const reviewId="review-"+key;approved.set(reviewId,p.digest);return {key,reviewId,digest:p.digest};}
  const seed=store.apply(scope,create,proof(store.preview(scope,create),"seed"));
  function edit(p:Profile,expected:number,key:string,service=other){
    const request:Request={kind:"edit",id:seed.id,expected,profile:p};
    return service.apply(scope,request,proof(service.preview(scope,request),key));
  }
  function binding(proposed:Profile,baseRevision=1,base=initial):ProfileConflictBinding{
    return Object.freeze({...scope,agentId:seed.id,storeRef:"store-a",editRef:"edit-origin",
      baseRevision,baseDigest:profileConflictFingerprint(base),proposedDigest:profileConflictFingerprint(proposed)});
  }
  let currentBinding:ProfileConflictBinding|undefined,currentStore:AgentProfiles|undefined,inspect=true,prepare=true;
  let hook:((request:ConflictAuthorityRequest)=>void)|undefined,override:((request:ConflictAuthorityRequest)=>unknown)|undefined;
  const calls:ConflictAuthorityRequest[]=[];
  function authorize(request:ConflictAuthorityRequest):CurrentConflictAuthority|null{
    calls.push(request);
    assert.ok(Object.isFrozen(request));assert.ok(Object.isFrozen(request.binding));
    hook?.(request);
    if(override)return override(request) as CurrentConflictAuthority|null;
    if(!currentBinding)return null;
    return {binding:currentBinding,store:currentStore??store,inspect,prepare};
  }
  function rows(){
    const db=new DatabaseSync(file,{readOnly:true});
    try{return {
      agents:db.prepare("SELECT * FROM agent ORDER BY workspace,id").all(),
      versions:db.prepare("SELECT * FROM version ORDER BY workspace,id,revision").all(),
      receipts:db.prepare("SELECT * FROM receipt ORDER BY workspace,owner,route,key").all(),
    };}finally{db.close();}
  }
  t.after(()=>{store.close();other.close();});
  return {file,seed,calls,proof,edit,binding,authorize,rows,
    get store(){return store;},get other(){return other;},
    setBinding(value:ProfileConflictBinding){currentBinding=value;},setStore(value:AgentProfiles|undefined){currentStore=value;},
    setInspect(value:boolean){inspect=value;},setPrepare(value:boolean){prepare=value;},setHook(value:typeof hook){hook=value;},
    setOverride(value:typeof override){override=value;},setUnderlying(value:typeof underlying){underlying=value;},
    review(b:ProfileConflictBinding,p:Profile){return inspectProfileConflict(store,b,p,authorize);},
    resolve(b:ProfileConflictBinding,p:Profile,d:string,choices:ConflictChoices){return prepareResolvedProfileEdit(store,b,p,d,choices,authorize);},
    reopen(){store.close();other.close();store=make();other=make();},
    async childEdit(p:Profile,expected:number,key:string){
      const request:Request={kind:"edit",id:seed.id,expected,profile:p},preview=store.preview(scope,request),review=proof(preview,key);
      const script=`
        import {AgentProfiles} from ${JSON.stringify(new URL("../agent-profiles/index.ts",import.meta.url).href)};
        const fixtureScope=${JSON.stringify(scope)},expectedProof=${JSON.stringify(review)},request=${JSON.stringify(request)};
        const store=new AgentProfiles(process.argv[1],{clock:()=>${clock()},authorize:s=>Object.keys(fixtureScope).every(k=>s[k]===fixtureScope[k]),confirmReview:p=>p.reviewId===expectedProof.reviewId&&p.reviewDigest===expectedProof.digest&&Object.keys(fixtureScope).every(k=>p.destination[k]===fixtureScope[k])&&p.source===null});
        try{process.stdout.write(JSON.stringify(store.apply(fixtureScope,request,expectedProof)));}finally{store.close();}
      `;
      const result=await child(process.execPath,["--input-type=module","-e",script,file],{timeout:15_000,maxBuffer:32_768});
      return JSON.parse(result.stdout);
    },
  };
}

test("actual separate-process name edit and stale color proposal preserve both in reviewed v3 and exact immutable history on reopen",async t=>{
  const f=fixture(t),proposed={...initial,color:"#00aabb"};
  const binding=f.binding(proposed);f.setBinding(binding);
  const v2=await f.childEdit({...initial,name:"Current name"},1,"first-remote");
  assert.equal(v2.revision,2);assert.equal(v2.replay,false);
  const before=f.rows();
  const review=f.review(binding,proposed);
  assert.equal(review.baseRevision,1);assert.equal(review.currentRevision,2);
  assert.equal(review.fields.length,7);assert.equal(Object.isFrozen(review),true);assert.equal(Object.isFrozen(review.fields),true);
  assert.ok(review.fields.every(Object.isFrozen));
  assert.equal(review.fields.find(x=>x.field==="name")?.disposition,"preserve-current");
  assert.equal(review.fields.find(x=>x.field==="color")?.disposition,"use-proposed");
  assert.deepEqual(f.rows(),before);
  const resolved=f.resolve(binding,proposed,review.reviewDigest,{});
  const merged={...initial,name:"Current name",color:"#00aabb"};
  assert.deepEqual(resolved.request,{kind:"edit",id:f.seed.id,expected:2,profile:merged});
  assert.deepEqual(resolved.preview,f.store.preview(scope,resolved.request));
  assert.ok(Object.isFrozen(resolved)&&Object.isFrozen(resolved.request)&&Object.isFrozen(resolved.preview)&&Object.isFrozen(resolved.preview.profile));
  assert.deepEqual(f.rows(),before);
  assert.throws(()=>f.store.apply(scope,resolved.request,{key:"not-approved",digest:resolved.preview.digest,reviewId:"unknown-review"}),/review_required/);
  assert.deepEqual(f.rows(),before);
  const proof=f.proof(resolved.preview,"approved-resolved");
  const applied=f.store.apply(scope,resolved.request,proof);
  assert.deepEqual(applied,{id:f.seed.id,revision:3,replay:false});
  f.reopen();
  assert.deepEqual(f.store.get(scope,f.seed.id).profile,merged);
  const history=f.store.history(scope,f.seed.id,0,3);
  assert.deepEqual(history.map(x=>x.revision),[1,2,3]);
  assert.deepEqual(history.map(x=>x.profile),[initial,{...initial,name:"Current name"},merged]);
  const committed=f.rows();
  assert.deepEqual(f.store.apply(scope,resolved.request,proof),{...applied,replay:true});
  assert.deepEqual(f.rows(),committed);
  assert.deepEqual([committed.agents.length,committed.versions.length,committed.receipts.length],[1,3,3]);
});

test("all seven fields classify exact normalized three-way changes; divergent instructions are atomic choices",t=>{
  const f=fixture(t);
  const current:Profile={...initial,name:"Current",job:"Shared job",instructions:"Current instructions",avatar:"sun",notifications:"mentions"};
  const proposed:Profile={...initial,job:"Shared job",instructions:"Stale proposal instructions",color:"#FF00AA",backdrop:"graphite",notifications:"off"};
  const binding=f.binding(proposed);f.setBinding(binding);f.edit(current,1,"current-edit");
  const before=f.rows(),review=f.review(binding,proposed);
  assert.deepEqual(review.fields.map(x=>[x.field,x.disposition]),[
    ["name","preserve-current"],["job","agree"],["instructions","conflict"],["avatar","preserve-current"],
    ["color","use-proposed"],["backdrop","use-proposed"],["notifications","conflict"],
  ]);
  assert.equal(review.fields.find(x=>x.field==="color")?.proposed,"#ff00aa");
  assert.deepEqual(review.fields.find(x=>x.field==="instructions"),{field:"instructions",base:initial.instructions,current:current.instructions,proposed:proposed.instructions,disposition:"conflict"});
  const result=f.resolve(binding,proposed,review.reviewDigest,{instructions:"current",notifications:"proposed"});
  assert.deepEqual(result.request.profile,{...current,color:"#ff00aa",backdrop:"graphite",notifications:"off"});
  const alternate=f.resolve(binding,proposed,review.reviewDigest,{instructions:"proposed",notifications:"current"});
  assert.equal(alternate.request.profile.instructions,proposed.instructions);assert.equal(alternate.request.profile.notifications,current.notifications);
  assert.notEqual(result.preview.digest,alternate.preview.digest);
  assert.deepEqual(f.rows(),before);
});

test("missing, extra, nonconflict and malformed choices cannot produce a preview",t=>{
  const f=fixture(t),proposed:Profile={...initial,name:"Proposed"};
  const binding=f.binding(proposed);f.setBinding(binding);f.edit({...initial,name:"Current"},1,"current");
  const review=f.review(binding,proposed),before=f.rows();let traps=0;
  const accessor={get name():"current"{traps++;throw new Error(privateCanary);}};
  const proxy=new Proxy({name:"current" as const},{ownKeys(){traps++;throw new Error(privateCanary);}});
  const bad=[{}, {name:"current",color:"proposed"}, {name:"guess"}, {name:"current",unknown:"current"}, accessor,proxy,null,[]];
  for(const choices of bad)assert.throws(()=>f.resolve(binding,proposed,review.reviewDigest,choices as ConflictChoices),code);
  assert.equal(traps,0);assert.deepEqual(f.rows(),before);
  assert.equal(f.resolve(binding,proposed,review.reviewDigest,{name:"proposed"}).request.profile.name,"Proposed");
  assert.deepEqual(f.rows(),before);
});

test("no stale edit or no independently authorized original base means no conflict disclosure",t=>{
  const f=fixture(t),proposed={...initial,name:"Original proposal"},binding=f.binding(proposed);
  f.setBinding(binding);const before=f.rows();
  assert.throws(()=>f.review(binding,proposed),code);assert.deepEqual(f.rows(),before);
  f.edit({...initial,color:"#123456"},1,"current");
  const currentRows=f.rows(),bad={...binding,baseDigest:"0".repeat(64)};f.setBinding(bad);
  assert.throws(()=>f.review(bad,proposed),code);
  const badDraft={...binding,proposedDigest:"1".repeat(64)};f.setBinding(badDraft);
  assert.throws(()=>f.review(badDraft,proposed),code);assert.deepEqual(f.rows(),currentRows);
});

test("original base revision two is recovered exactly, not the first or current profile",t=>{
  const f=fixture(t),v2={...initial,color:"#112233"};f.edit(v2,1,"second");
  const proposed={...v2,job:"Proposed job"},binding=f.binding(proposed,2,v2);f.setBinding(binding);
  f.edit({...v2,name:"Third revision"},2,"third");
  const before=f.rows(),shown=f.review(binding,proposed);
  assert.equal(shown.baseRevision,2);assert.equal(shown.currentRevision,3);
  assert.equal(shown.fields.find(x=>x.field==="color")?.base,"#112233");
  const result=f.resolve(binding,proposed,shown.reviewDigest,{});
  assert.deepEqual(result.request.profile,{...v2,name:"Third revision",job:"Proposed job"});assert.equal(result.request.expected,3);
  assert.throws(()=>f.resolve(binding,proposed,"0".repeat(64),{}),code);
  assert.throws(()=>f.resolve(binding,{...proposed,job:"Changed proposal"},shown.reviewDigest,{}),code);
  assert.deepEqual(f.rows(),before);
});

test("only exact selected profile and one bounded historical revision are read; instance overrides are not proof",t=>{
  const f=fixture(t),proposed={...initial,color:"#123abc"},binding=f.binding(proposed);
  f.setBinding(binding);f.edit({...initial,name:"Current"},1,"current");
  const before=f.rows(),originalHistory=AgentProfiles.prototype.history,originalGet=AgentProfiles.prototype.get;
  const histories:unknown[][]=[],gets:string[]=[];
  AgentProfiles.prototype.history=function(s,agent,after,limit){histories.push([s,agent,after,limit]);return originalHistory.call(this,s,agent,after,limit);};
  AgentProfiles.prototype.get=function(s,agent){gets.push(agent);return originalGet.call(this,s,agent);};
  try{
    f.store.get=()=>{throw new Error(privateCanary);};f.store.history=()=>{throw new Error(privateCanary);};
    f.store.preview=()=>{throw new Error(privateCanary);};
    const review=f.review(binding,proposed);
    const prepared=f.resolve(binding,proposed,review.reviewDigest,{});
    assert.equal(prepared.request.profile.color,"#123abc");
    assert.equal(histories.length,2);assert.ok(histories.every(args=>sameScope(args[0] as Authority,scope)&&args[1]===f.seed.id&&args[2]===0&&args[3]===1));
    assert.ok(gets.length>=5&&gets.every(x=>x===f.seed.id));assert.deepEqual(f.rows(),before);
  }finally{AgentProfiles.prototype.get=originalGet;AgentProfiles.prototype.history=originalHistory;}
});

test("actual damaged version history skips the requested base and fails without returning the newer row",t=>{
  const f=fixture(t),proposed={...initial,name:"Stale base missing"};
  const separate=new DatabaseSync(f.file);
  try{
    separate.exec("PRAGMA foreign_keys=ON; BEGIN IMMEDIATE");
    separate.prepare("INSERT INTO version VALUES(?,?,?,?,?,?)").run(scope.workspaceId,f.seed.id,3,JSON.stringify(initial),new Date(clock()).toISOString(),scope.policyRevision);
    separate.prepare("UPDATE agent SET current=3 WHERE workspace=? AND id=?").run(scope.workspaceId,f.seed.id);
    separate.exec("COMMIT");
  }finally{separate.close();}
  const binding=f.binding(proposed,2);f.setBinding(binding);const before=f.rows();
  assert.equal(f.store.history(scope,f.seed.id,1,1)[0].revision,3);
  assert.throws(()=>f.review(binding,proposed),code);assert.deepEqual(f.rows(),before);
});

test("foreign owner, workspace, agent, store and stale authorization or edit origin denied before selected read",t=>{
  const f=fixture(t),proposed={...initial,color:"#123456"},binding=f.binding(proposed);
  f.setBinding(binding);f.edit({...initial,name:"Current"},1,"current");
  const before=f.rows(),originalGet=AgentProfiles.prototype.get;
  let reads=0;AgentProfiles.prototype.get=function(s,agent){reads++;return originalGet.call(this,s,agent);};
  try{
    for(const field of ["workspaceId","subjectId","agentId","storeRef","editRef"] as const)assert.throws(()=>f.review({...binding,[field]:"foreign"},proposed),code);
    for(const field of ["authorizationRevision","policyRevision"] as const)assert.throws(()=>f.review({...binding,[field]:2},proposed),code);
    f.setStore(f.other);assert.throws(()=>f.review(binding,proposed),code);f.setStore(undefined);
    f.setInspect(false);assert.throws(()=>f.review(binding,proposed),code);f.setInspect(true);
    assert.equal(reads,0);
  }finally{AgentProfiles.prototype.get=originalGet;}
  f.setUnderlying(()=>false);assert.throws(()=>f.review(binding,proposed),code);
  assert.deepEqual(f.rows(),before);
});

test("prepare requires both current outer scope and existing edit authority; inspect does not grant edit",t=>{
  const f=fixture(t),proposed={...initial,color:"#aa88ff"},binding=f.binding(proposed);
  f.setBinding(binding);f.edit({...initial,name:"Current"},1,"current");
  f.setPrepare(false);
  const review=f.review(binding,proposed),before=f.rows();
  assert.throws(()=>f.resolve(binding,proposed,review.reviewDigest,{}),code);
  f.setPrepare(true);f.setUnderlying((a,p)=>sameScope(a,scope)&&p==="read");
  assert.throws(()=>f.resolve(binding,proposed,review.reviewDigest,{}),code);
  assert.deepEqual(f.rows(),before);
});

test("scope revoked after last conflict read cannot expose review and store remains unchanged",t=>{
  const f=fixture(t),proposed={...initial,name:"Proposed"},binding=f.binding(proposed);
  f.setBinding(binding);f.edit({...initial,name:"Current"},1,"current");
  const before=f.rows();
  f.setHook(request=>{if(request.phase==="after-conflict-read")f.setInspect(false);});
  assert.throws(()=>f.review(binding,proposed),code);assert.deepEqual(f.rows(),before);
});

test("concurrent actual edit before conflict disclosure requires a new review instead of exposing stale fields",t=>{
  const f=fixture(t),proposed={...initial,color:"#aaaaaa"},binding=f.binding(proposed);
  f.setBinding(binding);f.edit({...initial,name:"Current"},1,"current");
  let changed=false;
  f.setHook(request=>{if(!changed&&request.phase==="before-conflict-disclosure"){changed=true;f.edit({...initial,name:"Current later"},2,"latest");}});
  assert.throws(()=>f.review(binding,proposed),code);assert.equal(changed,true);
  assert.equal(f.store.get(scope,f.seed.id).revision,3);assert.equal(f.rows().versions.length,3);
});

test("changed current revision invalidates shown review; no automatic fresh choices or preparation",t=>{
  const f=fixture(t),proposed={...initial,color:"#aaaaaa"},binding=f.binding(proposed);
  f.setBinding(binding);const latest={...initial,name:"Current"};f.edit(latest,1,"current");
  const shown=f.review(binding,proposed);
  f.edit({...latest,job:"Another edit"},2,"next");
  const before=f.rows();
  assert.throws(()=>f.resolve(binding,proposed,shown.reviewDigest,{}),code);
  assert.deepEqual(f.rows(),before);
  const next=f.review(binding,proposed);assert.notEqual(shown.reviewDigest,next.reviewDigest);assert.equal(next.currentRevision,3);
});

test("actual concurrent edit at fresh preparation fence, existing preview CAS and final disclosure rejects",t=>{
  for(const phase of ["before-preview","after-preview-check","before-preview-disclosure"]){
    const f=fixture(t),proposed={...initial,color:"#aaaaaa"},binding=f.binding(proposed);
    f.setBinding(binding);f.edit({...initial,name:"Current"},1,"current");
    const shown=f.review(binding,proposed);let changed=false;
    f.setHook(request=>{if(!changed&&request.phase===phase){changed=true;f.edit({...initial,name:"Current new"},2,"concurrent");}});
    assert.throws(()=>f.resolve(binding,proposed,shown.reviewDigest,{}),code);
    assert.equal(changed,true);assert.equal(f.store.get(scope,f.seed.id).revision,3);assert.equal(f.rows().receipts.length,3);
  }
});

test("authority revoked after final prepared read has no preview disclosure or mutation",t=>{
  const f=fixture(t),proposed={...initial,color:"#aaaaaa"},binding=f.binding(proposed);
  f.setBinding(binding);f.edit({...initial,name:"Current"},1,"current");
  const shown=f.review(binding,proposed),before=f.rows();
  f.setHook(req=>{if(req.phase==="after-preview-read")f.setPrepare(false);});
  assert.throws(()=>f.resolve(binding,proposed,shown.reviewDigest,{}),code);assert.deepEqual(f.rows(),before);
});

test("direct approved apply refuses newer revision without auto-resolution; current profile preserved",t=>{
  const f=fixture(t),proposed={...initial,color:"#aaaaaa"},binding=f.binding(proposed);
  f.setBinding(binding);f.edit({...initial,name:"Current"},1,"current");
  const shown=f.review(binding,proposed),prepared=f.resolve(binding,proposed,shown.reviewDigest,{}),proof=f.proof(prepared.preview,"resolved");
  const newer={...initial,name:"Newer current",job:"Other update"};f.edit(newer,2,"newer");
  const before=f.rows();
  assert.throws(()=>f.store.apply(scope,prepared.request,proof),/stale_revision/);
  assert.deepEqual(f.rows(),before);assert.deepEqual(f.store.get(scope,f.seed.id).profile,newer);
});

test("malformed input and proof proxies/accessors fail opaque; no traps or writes",t=>{
  const f=fixture(t),proposed={...initial,name:"Proposed"},binding=f.binding(proposed);
  f.setBinding(binding);f.edit({...initial,color:"#123456"},1,"current");
  const before=f.rows();let traps=0;
  const bproxy=new Proxy(binding,{ownKeys(){traps++;throw new Error(privateCanary);}});
  const badBinding={...binding,get baseDigest():string{traps++;throw new Error(privateCanary);}};
  for(const bad of [bproxy,badBinding,{...binding,unknown:privateCanary},{...binding,baseRevision:0}])assert.throws(()=>f.review(bad,proposed),code);
  const pproxy=new Proxy(proposed,{ownKeys(){traps++;throw new Error(privateCanary);}});
  const badProfile={...proposed,get instructions():string{traps++;throw new Error(privateCanary);}};
  for(const bad of [pproxy,badProfile,{...proposed,extra:privateCanary},{...proposed,name:""}])assert.throws(()=>f.review(binding,bad),code);
  assert.equal(f.calls.length,0);
  const proof={binding,store:f.store,inspect:true,prepare:true};
  for(const val of [true,null,{...proof,inspect:1},{...proof,prepare:1},{...proof,extra:privateCanary},
    {...proof,get binding(){traps++;throw new Error(privateCanary);}},new Proxy(proof,{ownKeys(){traps++;throw new Error(privateCanary);}})]){
    f.setOverride(()=>val);assert.throws(()=>f.review(binding,proposed),code);
  }
  f.setOverride(()=>{throw new Error(privateCanary);});assert.throws(()=>f.review(binding,proposed),code);
  assert.equal(traps,0);assert.deepEqual(f.rows(),before);
});
