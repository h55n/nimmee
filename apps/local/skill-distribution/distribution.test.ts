import {test,type TestContext} from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import {spawnSync} from "node:child_process";
import {SkillError,type SkillIntent,type SkillReceipt,type SkillScope,type Target} from "../skill-registry/registry.ts";
import {authority,agents,open,scope,skill,seed,select,edit,pin,snapshot} from "./fixture.ts";
import {DistributionRegistry as SkillRegistry,type DistributionRequest,type DistributionOutcome} from "./distribution.ts";

const worker=fileURLToPath(new URL("worker.ts",import.meta.url));
function fixture(t:TestContext,known:readonly string[]=agents){
  const dir=mkdtempSync(join(tmpdir(),"nimmee-distribution-")),path=join(dir,"skills.sqlite");
  const a=authority(known),{db,registry}=open(path,a.broker);
  t.after(()=>{if(db.isOpen)db.close()});
  return {path,db,registry,...a};
}
const invalid=(e:unknown)=>e instanceof SkillError&&e.code==="invalid";
function run(path:string,request:DistributionRequest,approvals:Map<string,string>,mode="apply"){
  return spawnSync(process.execPath,[worker,path,mode],{input:JSON.stringify({request,approvals:[...approvals]}),encoding:"utf8",timeout:10000,maxBuffer:64*1024});
}
const outcomes=(result:readonly DistributionOutcome[])=>result.map(x=>[x.agent,x.status]);
const success=(agent:string,digest:string,revision:number,enabled=true)=>({agent,status:"receipt",receipt:{kind:"pin",skill,agent,digest,revision,enabled}});
test("actual independently reviewed selected pins continue across stale CAS, restart and separate rollback",async t=>{
  const {path,db,registry:r,approvals}=fixture(t),{x,y}=seed(r,approvals);
  const request=select(r,approvals,y,["agent-a","agent-c","agent-b"],"distribution");
  edit(r,approvals,pin("agent-c",r.readPin(scope,skill,"agent-c"),x,false),"concurrent-c");
  const before=snapshot(db);
  assert.throws(()=>r.apply(scope,request.targets as unknown as SkillIntent,"review","0".repeat(64),"receipt"),invalid);
  assert.deepEqual(snapshot(db),before);
  await import("./distribution.ts");
  const child=run(path,request,approvals);
  assert.equal(child.status,0,child.stderr);
  const result=JSON.parse(child.stdout);
  assert.deepEqual(result,[success("agent-a",y,2),{agent:"agent-c",status:"conflict"},success("agent-b",y,2)]);
  assert.deepEqual(r.readPin(scope,skill,"agent-a"),{digest:y,revision:2,enabled:true});
  assert.deepEqual(r.readPin(scope,skill,"agent-b"),{digest:y,revision:2,enabled:true});
  assert.deepEqual(r.readPin(scope,skill,"agent-c"),{digest:x,revision:2,enabled:false});
  assert.deepEqual(r.readPin(scope,skill,"agent-d"),{digest:x,revision:1,enabled:true});
  const after=snapshot(db);assert.equal(after.receipts.length,before.receipts.length+2);
  for(const target of request.targets){
    const receipt=db.prepare("SELECT review_id,intent_hash,result FROM receipt WHERE workspace=? AND member=? AND receipt_key=?")
      .get(scope.workspace,scope.member,target.receiptKey);
    if(target.agent==="agent-c"){assert.equal(receipt,undefined);continue;}
    assert.equal(receipt?.review_id,target.reviewId);assert.equal(receipt?.intent_hash,target.reviewDigest);
    assert.deepEqual(JSON.parse(receipt?.result as string),success(target.agent,y,2).receipt);
  }
  assert.deepEqual(after.heads,before.heads);assert.deepEqual(after.versions,before.versions);
  db.close();
  const repeat=run(path,request,approvals);
  assert.equal(repeat.status,0,repeat.stderr);assert.deepEqual(JSON.parse(repeat.stdout),result);
  const a=authority(undefined,approvals),reopened=open(path,a.broker);
  try{
    assert.deepEqual(snapshot(reopened.db),after);
    const {distributeReviewedSkill}=await import("./distribution.ts");
    const rollback=select(reopened.registry,approvals,x,["agent-a"],"rollback-a");
    assert.deepEqual(distributeReviewedSkill(reopened.registry,scope,rollback),[success("agent-a",x,3)]);
    assert.deepEqual(reopened.registry.readPin(scope,skill,"agent-b"),{digest:y,revision:2,enabled:true});
    assert.deepEqual(reopened.registry.readPin(scope,skill,"agent-d"),{digest:x,revision:1,enabled:true});
    const rolled=snapshot(reopened.db);assert.equal(rolled.pins.length,after.pins.length);assert.equal(rolled.receipts.length,after.receipts.length+1);
    assert.deepEqual(distributeReviewedSkill(reopened.registry,scope,request),result);
    assert.deepEqual(snapshot(reopened.db),rolled);
  }finally{reopened.db.close()}
});
test("whole plain-request validation rejects duplicates, unknown fields, sparse or accessor inputs and limits before any read or mutation",async t=>{
  const {registry:r,db,approvals,broker}=fixture(t),{y}=seed(r,approvals),request=select(r,approvals,y,["agent-a","agent-b"],"whole");
  const {distributeReviewedSkill}=await import("./distribution.ts");
  const [a,b]=request.targets;
  let calls=0,getters=0,traps=0;
  const counting=new SkillRegistry(db,{...broker,current:(s,target)=>{calls++;return broker.current(s,target)},approved:(...args)=>{calls++;return broker.approved(...args)}});
  const accessor=Object.defineProperty({...b},"receiptKey",{get(){getters++;return b.receiptKey}});
  const sparse=[a,,b],extra=Object.assign([a,b],{extra:true}),symbol=Object.assign({...b},{[Symbol("extra")]:true});
  const proxy=(value:object)=>new Proxy(value,{getPrototypeOf(source){traps++;return Reflect.getPrototypeOf(source)}});
  const bad:unknown[]=[
    {...request,targets:[]},{...request,targets:Array.from({length:17},(_,i)=>({...a,agent:"agent-"+i,reviewId:"review-"+i,receiptKey:"receipt-"+i,reviewDigest:i.toString(16).padStart(64,"0")}))},
    {...request,targets:[a,{...b,agent:a.agent}]},{...request,targets:[a,{...b,reviewId:a.reviewId}]},
    {...request,targets:[a,{...b,receiptKey:a.receiptKey}]},{...request,targets:[a,{...b,reviewDigest:a.reviewDigest}]},
    {...request,extra:true},{...request,targets:[a,{...b,digest:request.digest}]},{...request,targets:[a,symbol]},
    {...request,targets:[a,{...b,expected:{...b.expected,extra:1}}]},{...request,targets:[a,accessor]},
    {...request,targets:sparse},{...request,targets:extra},{...request,targets:Object.setPrototypeOf([a,b],{})},
    {...request,targets:[a,{...b,agent:"agent\n"}]},{...request,targets:[a,{...b,reviewId:"\ud800"}]},
    {...request,targets:[a,{...b,receiptKey:"r".repeat(513)}]},{...request,targets:[a,{...b,reviewDigest:"G".repeat(64)}]},
    {...request,targets:[a,{...b,expected:{...b.expected,revision:0}}]},
    {...request,digest:"not-a-digest"},{...request,enabled:1},{...request,skill:""},
    {...request,targets:Object.defineProperty([a,b],"1",{get(){getters++;return b}})},
    Object.defineProperty({...request},"targets",{get(){getters++;return [a,b]}}),
    proxy(request),{...request,targets:proxy([a,b])},{...request,targets:[a,proxy(b)]},
  ];
  const before=snapshot(db);
  for(const value of bad)assert.throws(()=>distributeReviewedSkill(counting,scope,value),invalid);
  assert.throws(()=>distributeReviewedSkill(counting,{...scope,authorityRevision:0},request),invalid);
  assert.equal(getters,0);assert.equal(traps,0);assert.equal(calls,0);assert.deepEqual(snapshot(db),before);
});
test("unknown version, unknown later agent and foreign scopes never mutate any earlier target",async t=>{
  const {registry:r,db,approvals}=fixture(t),{y}=seed(r,approvals),request=select(r,approvals,y,["agent-a","agent-b"],"known");
  const {distributeReviewedSkill}=await import("./distribution.ts");
  const before=snapshot(db);
  const unknown={...request,targets:[request.targets[0],{...request.targets[1],agent:"unknown-agent"}]};
  assert.deepEqual(outcomes(distributeReviewedSkill(r,scope,unknown)),[["agent-a","not_attempted"],["unknown-agent","unavailable"]]);
  const unavailable=[["agent-a","unavailable"],["agent-b","unavailable"]];
  assert.deepEqual(outcomes(distributeReviewedSkill(r,scope,{...request,digest:"f".repeat(64)})),unavailable);
  for(const change of [{workspace:"foreign"},{member:"foreign"},{authorityRevision:2}])assert.deepEqual(outcomes(distributeReviewedSkill(r,{...scope,...change},request)),unavailable);
  assert.deepEqual(snapshot(db),before);
});
test("revoked review stops tail, explicit exact retry recovers receipt without a second mutation",async t=>{
  const {registry:r,db,approvals}=fixture(t),{y}=seed(r,approvals),request=select(r,approvals,y,["agent-a","agent-b","agent-c"],"revocation");
  const {distributeReviewedSkill}=await import("./distribution.ts");
  const before=snapshot(db),b=request.targets[1];
  approvals.delete(b.reviewId);
  assert.deepEqual(distributeReviewedSkill(r,scope,request),[success("agent-a",y,2),{agent:"agent-b",status:"unavailable"},{agent:"agent-c",status:"not_attempted"}]);
  const partial=snapshot(db);assert.equal(partial.receipts.length,before.receipts.length+1);
  approvals.set(b.reviewId,request.targets[2].reviewDigest);
  assert.deepEqual(outcomes(distributeReviewedSkill(r,scope,request)),[["agent-a","receipt"],["agent-b","unavailable"],["agent-c","not_attempted"]]);
  assert.deepEqual(snapshot(db),partial);
  approvals.set(b.reviewId,b.reviewDigest);
  const mismatched={...request,targets:[request.targets[0],{...b,reviewDigest:"e".repeat(64)},request.targets[2]]};
  assert.deepEqual(outcomes(distributeReviewedSkill(r,scope,mismatched)),[["agent-a","receipt"],["agent-b","unavailable"],["agent-c","not_attempted"]]);
  assert.deepEqual(snapshot(db),partial);
  const complete=distributeReviewedSkill(r,scope,request);
  assert.deepEqual(complete,[success("agent-a",y,2),success("agent-b",y,2),success("agent-c",y,2)]);
  const after=snapshot(db);assert.equal(after.receipts.length,before.receipts.length+3);
  assert.deepEqual(distributeReviewedSkill(r,scope,request),complete);assert.deepEqual(snapshot(db),after);
});
test("all caller-owned request and scope data is snapshotted before broker callbacks",async t=>{
  const {registry:r,db,approvals,broker}=fixture(t),{x,y}=seed(r,approvals),template=select(r,approvals,y,["agent-a","agent-b","agent-c"],"snapshot");
  const mutable=structuredClone(template) as {skill:string;digest:string;enabled:boolean;targets:Array<{agent:string;expected:{revision:number;digest:string;enabled:boolean}|null;reviewId:string;reviewDigest:string;receiptKey:string}>};
  const mutableScope={...scope};
  let changed=false;
  const check=new SkillRegistry(db,{
    current:(s:SkillScope,target:Target)=>{
      if(!changed&&target.kind==="editPin"&&target.agent==="agent-a"){
        changed=true;
        mutable.digest=x;mutable.enabled=false;mutable.targets[1].agent="agent-d";mutable.targets[1].receiptKey="wrong-id";
        if(mutable.targets[1].expected)mutable.targets[1].expected.revision=999;
        mutableScope.workspace="foreign";
      }
      return broker.current(s,target);
    },
    approved:broker.approved,disclose:broker.disclose,
  });
  const {distributeReviewedSkill}=await import("./distribution.ts");
  assert.deepEqual(distributeReviewedSkill(check,mutableScope,mutable),[success("agent-a",y,2),success("agent-b",y,2),success("agent-c",y,2)]);
  assert.equal(changed,true);assert.deepEqual(r.readPin(scope,skill,"agent-d"),{digest:x,revision:1,enabled:true});
});
test("later target authority lost after all preflight reads still stops remaining mutations and replay",async t=>{
  const {registry:r,db,approvals,broker,blocked}=fixture(t),{x,y}=seed(r,approvals),request=select(r,approvals,y,["agent-a","agent-b","agent-c"],"current");
  let changed=false;
  const check=new SkillRegistry(db,{
    current:(s,target)=>{
      if(!changed&&target.kind==="editPin"&&target.agent==="agent-a"){changed=true;blocked.add("agent-b")}
      return broker.current(s,target);
    },
    approved:broker.approved,disclose:broker.disclose,
  });
  const {distributeReviewedSkill}=await import("./distribution.ts");
  const before=snapshot(db);
  assert.deepEqual(outcomes(distributeReviewedSkill(check,scope,request)),[["agent-a","receipt"],["agent-b","unavailable"],["agent-c","not_attempted"]]);
  const partial=snapshot(db);assert.equal(partial.receipts.length,before.receipts.length+1);
  assert.deepEqual(outcomes(distributeReviewedSkill(r,scope,request)),[["agent-a","not_attempted"],["agent-b","unavailable"],["agent-c","not_attempted"]]);
  assert.deepEqual(snapshot(db),partial);
  blocked.delete("agent-b");
  assert.deepEqual(r.readPin(scope,skill,"agent-b"),{digest:x,revision:1,enabled:true});
  assert.deepEqual(r.readPin(scope,skill,"agent-d"),{digest:x,revision:1,enabled:true});
  assert.deepEqual(distributeReviewedSkill(r,scope,request),[success("agent-a",y,2),success("agent-b",y,2),success("agent-c",y,2)]);
});
test("ambiguous exception after a durable per-pin commit halts later work without retry or auto-rollback",async t=>{
  const {registry:r,db,approvals,broker}=fixture(t),{x,y}=seed(r,approvals),request=select(r,approvals,y,["agent-a","agent-b"],"lost");
  const {distributeReviewedSkill}=await import("./distribution.ts");
  const attempts:string[]=[];
  class LostResponse extends SkillRegistry{
    override apply(s:SkillScope,i:SkillIntent,id:string,d:string,key:string):SkillReceipt{
      const result=super.apply(s,i,id,d,key);attempts.push(result.agent??"");
      throw Error("synthetic transport failure");
    }
  }
  const before=snapshot(db),fault=new LostResponse(db,broker);
  assert.deepEqual(outcomes(distributeReviewedSkill(fault,scope,request)),[["agent-a","unavailable"],["agent-b","not_attempted"]]);
  assert.deepEqual(attempts,["agent-a"]);assert.equal(snapshot(db).receipts.length,before.receipts.length+1);
  assert.deepEqual(r.readPin(scope,skill,"agent-a"),{digest:y,revision:2,enabled:true});
  assert.deepEqual(r.readPin(scope,skill,"agent-b"),{digest:x,revision:1,enabled:true});
  assert.deepEqual(distributeReviewedSkill(r,scope,request),[success("agent-a",y,2),success("agent-b",y,2)]);
  assert.equal(snapshot(db).receipts.length,before.receipts.length+2);
});
test("real lost whole-batch response, restart and explicit retry recover exact per-pin receipts",async t=>{
  const {path,db,registry:r,approvals}=fixture(t),{y}=seed(r,approvals,["agent-d"]),request=select(r,approvals,y,["agent-a","agent-b"],"crash");
  await import("./distribution.ts");
  const before=snapshot(db);const child=run(path,request,approvals,"lost-response");
  assert.equal(child.status,37,child.stderr);
  const after=snapshot(db);assert.equal(after.receipts.length,before.receipts.length+2);db.close();
  const retry=run(path,request,approvals);
  assert.equal(retry.status,0,retry.stderr);assert.deepEqual(JSON.parse(retry.stdout),[success("agent-a",y,1),success("agent-b",y,1)]);
  const reopened=open(path,authority(undefined,approvals).broker);
  try{
    assert.deepEqual(snapshot(reopened.db),after);
    const {distributeReviewedSkill}=await import("./distribution.ts");
    const disable=select(reopened.registry,approvals,y,["agent-a"],"disable-new-a",false);
    assert.deepEqual(distributeReviewedSkill(reopened.registry,scope,disable),[success("agent-a",y,2,false)]);
    assert.deepEqual(reopened.registry.readPin(scope,skill,"agent-b"),{digest:y,revision:1,enabled:true});
    assert.equal(snapshot(reopened.db).pins.length,after.pins.length);
  }finally{reopened.db.close()}
});
test("actual registry pin capacity is a safe partial failure and exact sixteen selected targets are bounded",async t=>{
  const {distributeReviewedSkill}=await import("./distribution.ts");
  const first=fixture(t),{x,y}=seed(first.registry,first.approvals,["agent-a"]);
  first.db.exec("BEGIN IMMEDIATE");
  for(let n=0;n<1023;n++)first.db.prepare("INSERT INTO pin VALUES(?,?,?,?,?,?)").run(scope.workspace,"capacity-fixture-"+n,skill,1,x,1);
  first.db.exec("COMMIT");
  const request=select(first.registry,first.approvals,y,["agent-c","agent-a"],"capacity");
  const before=snapshot(first.db);
  assert.deepEqual(distributeReviewedSkill(first.registry,scope,request),[{agent:"agent-c",status:"capacity"},success("agent-a",y,2)]);
  const after=snapshot(first.db);assert.equal(after.pins.length,before.pins.length);assert.equal(after.receipts.length,before.receipts.length+1);
  const many=Array.from({length:16},(_,n)=>"selected-fixture-"+n),second=fixture(t,many),versions=seed(second.registry,second.approvals,[]);
  const sixteen=select(second.registry,second.approvals,versions.y,many,"sixteen",false);
  assert.deepEqual(distributeReviewedSkill(second.registry,scope,sixteen),many.map(agent=>success(agent,versions.y,1,false)));
  assert.equal(snapshot(second.db).pins.length,16);
});
test("unexpected or mismatched receipt is never returned as success and halts remaining targets",async t=>{
  const {registry:r,db,approvals,broker}=fixture(t),{y}=seed(r,approvals),request=select(r,approvals,y,["agent-a","agent-b"],"receipt-projection");
  const {distributeReviewedSkill}=await import("./distribution.ts");
  class BrokenReply extends SkillRegistry{
    override apply(s:SkillScope,i:SkillIntent,id:string,d:string,key:string):SkillReceipt{
      return {...super.apply(s,i,id,d,key),agent:"different-agent",privateBody:"do not expose"} as SkillReceipt;
    }
  }
  const before=snapshot(db),fault=new BrokenReply(db,broker),result=distributeReviewedSkill(fault,scope,request);
  assert.deepEqual(result,[{agent:"agent-a",status:"unavailable"},{agent:"agent-b",status:"not_attempted"}]);
  assert.equal(snapshot(db).receipts.length,before.receipts.length+1);
});

test("revocation of an earlier agent while editing a later target withholds committed results",async t=>{
  const {registry,db,approvals,broker,blocked,path}=fixture(t);
  const {y}=seed(registry,approvals);
  const request=select(registry,approvals,y,["agent-a","agent-b"],"inverse");
  const {distributeReviewedSkill}=await import("./distribution.ts");
  const before=snapshot(db);
  const guarded=new SkillRegistry(db,{...broker,current:(s,target)=>{
    if(target.kind==="editPin"&&target.agent==="agent-b")blocked.add("agent-a");
    return broker.current(s,target);
  }});
  const result=distributeReviewedSkill(guarded,scope,request);
  assert.deepEqual(result,request.targets.map(({agent})=>({agent,status:"unavailable"})));
  const committed=snapshot(db);
  assert.equal(committed.receipts.length,before.receipts.length+2);
  assert.throws(()=>registry.readPin(scope,skill,"agent-a"),SkillError);
  db.close();
  const reopened=open(path,broker);
  try{
    assert.throws(()=>reopened.registry.readPin(scope,skill,"agent-a"),SkillError);
    blocked.delete("agent-a");
    assert.deepEqual(distributeReviewedSkill(reopened.registry,scope,request),[success("agent-a",y,2),success("agent-b",y,2)]);
    assert.deepEqual(snapshot(reopened.db),committed);
  }finally{reopened.db.close();}
});

test("missing or throwing disclosure authority never exposes protected outcomes",async t=>{
  const {registry,db,approvals,broker}=fixture(t);
  const {y}=seed(registry,approvals);
  const request=select(registry,approvals,y,["agent-a","agent-b"],"disclosure");
  const {distributeReviewedSkill}=await import("./distribution.ts");
  const {SkillRegistry:Base}=await import("../skill-registry/registry.ts");
  const before=snapshot(db);
  assert.throws(()=>Reflect.apply(distributeReviewedSkill,undefined,[new Base(db,broker),scope,request]),SkillError);
  assert.deepEqual(snapshot(db),before);
  let calls=0;
  let observed:unknown;
  const guarded=new SkillRegistry(db,{...broker,disclose:(s,id,digest,selected)=>{
    calls++;
    observed=[s,id,digest,selected];
    throw Error("offline");
  }});
  const result=distributeReviewedSkill(guarded,scope,request);
  assert.equal(calls,1);
  assert.deepEqual(observed,[scope,skill,y,['agent-a','agent-b']]);
  assert.deepEqual(result,request.targets.map(({agent})=>({agent,status:"unavailable"})));
  assert.equal(snapshot(db).receipts.length,before.receipts.length+2);
});
