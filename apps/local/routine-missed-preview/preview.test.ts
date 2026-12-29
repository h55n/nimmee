import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync,existsSync,mkdtempSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {DatabaseSync} from "node:sqlite";
import {test} from "node:test";
import type {TestContext} from "node:test";
import {RoutineScheduler} from "../routine-scheduler/index.ts";
import type {Authority,RoutineSpec,Tick} from "../routine-scheduler/index.ts";
import {previewSavedRoutineMissedRuns,RoutinePreviewUnavailable} from "./index.ts";
import type {RoutinePreviewBinding,RoutineMissedPreview,RoutinePreviewRequest,CurrentRoutinePreviewAuthority} from "./index.ts";

const base=Date.parse("2026-12-01T00:00:00.000Z"),rid="routine-a";
const owner:Authority=Object.freeze({workspaceId:"workspace-a",subjectId:"owner-a",revision:1,role:"owner"});
const host:Authority=Object.freeze({workspaceId:"workspace-a",subjectId:"scheduler-a",revision:2,role:"scheduler"});
const text=(ms:number)=>new Date(ms).toISOString();
const spec=(missed:RoutineSpec["missed"]={kind:"skip"},step=60):RoutineSpec=>({rule:{kind:"interval",anchorUtc:text(base),everySeconds:step},timeZone:"UTC",missed});
const same=(a:Authority,b:Authority)=>a.workspaceId===b.workspaceId&&a.subjectId===b.subjectId&&a.revision===b.revision&&a.role===b.role;
const opaque=(e:unknown)=>e instanceof RoutinePreviewUnavailable&&e.code==="unavailable"&&e.message==="Routine preview unavailable"&&!Object.hasOwn(e,"cause");
const privateCanary="SYNTHETIC_ROUTINE_PRIVATE_CANARY";

function fixture(t:TestContext,rule=spec(),enabled=true,at=base){
  const path=join(mkdtempSync(join(tmpdir(),"nimmee-missed-preview-")),"routine.sqlite");
  let now=at,clockReads=0,clockDenied=false,canRead=true;
  const make=()=>new RoutineScheduler(path,{authorize:s=>(same(s,owner)&&canRead)||same(s,host),clock:()=>{
    clockReads++;if(clockDenied)throw new Error(privateCanary);return now;
  }});
  let scheduler=make(),other=make();
  const saved=scheduler.save(owner,rid,null,rule,enabled);
  const binding:RoutinePreviewBinding=Object.freeze({workspaceId:owner.workspaceId,subjectId:owner.subjectId,schedulerRef:"store-a",
    routineId:rid,expectedRevision:saved.revision,authorizationRevision:owner.revision,policyRevision:1});
  let currentBinding=binding,currentSample=text(at),allowed=true,currentHandle:RoutineScheduler|undefined;
  let hook:((request:RoutinePreviewRequest)=>void)|undefined,override:((request:RoutinePreviewRequest)=>unknown)|undefined;
  const calls:RoutinePreviewRequest[]=[];
  function authorize(request:RoutinePreviewRequest):CurrentRoutinePreviewAuthority|null{
    calls.push(request);assert.ok(Object.isFrozen(request)&&Object.isFrozen(request.binding));
    hook?.(request);if(override)return override(request) as CurrentRoutinePreviewAuthority|null;
    return {binding:currentBinding,scheduler:currentHandle??scheduler,sampleUtc:currentSample,allowed};
  }
  function rows(){
    const db=new DatabaseSync(path,{readOnly:true});try{return {
      clocks:db.prepare("SELECT * FROM workspace_clock ORDER BY workspace").all(),
      routines:db.prepare("SELECT * FROM routine ORDER BY workspace,id").all(),
      revisions:db.prepare("SELECT * FROM revision ORDER BY workspace,routine,number").all(),
      occurrences:db.prepare("SELECT * FROM occurrence ORDER BY number").all(),
      outbox:db.prepare("SELECT * FROM outbox ORDER BY number").all(),
    };}finally{db.close();}
  }
  function durable(){
    return [path,path+"-wal"].map(p=>existsSync(p)?createHash("sha256").update(readFileSync(p)).digest("hex"):null);
  }
  t.after(()=>{scheduler.close();other.close();});
  return {path,saved,binding,calls,authorize,rows,durable,get scheduler(){return scheduler;},get other(){return other;},clocks:()=>clockReads,
    now(value:number){now=value;},denyClock(value:boolean){clockDenied=value;},setRead(value:boolean){canRead=value;},
    setAllowed(value:boolean){allowed=value;},setBinding(value:RoutinePreviewBinding){currentBinding=value;},
    setSample(value:string){currentSample=value;},setHandle(value:RoutineScheduler|undefined){currentHandle=value;},
    setHook(value:typeof hook){hook=value;},setOverride(value:typeof override){override=value;},
    invoke(sample:string,b=binding){return previewSavedRoutineMissedRuns(scheduler,b,sample,authorize);},
    preview(ms:number,b=binding){currentSample=text(ms);return previewSavedRoutineMissedRuns(scheduler,b,currentSample,authorize);},
    reopen(){scheduler.close();other.close();scheduler=make();other=make();},
  };
}
function unchanged(f:ReturnType<typeof fixture>,sample:number,b=f.binding):RoutineMissedPreview{
  const before=f.rows(),durable=f.durable(),clocks=f.clocks(),state=f.scheduler.get(owner,rid),history=f.scheduler.history(owner,rid);
  const result=f.preview(sample,b);
  assert.deepEqual(f.rows(),before);assert.deepEqual(f.durable(),durable);assert.equal(f.clocks(),clocks);
  assert.deepEqual(f.scheduler.get(owner,rid),state);assert.deepEqual(f.scheduler.history(owner,rid),history);
  assert.equal(Object.isFrozen(result),true);assert.equal(Object.isFrozen(result.candidateSlots),true);
  assert.ok(result.candidateSlots.every(Object.isFrozen));assert.ok(Object.isFrozen(result.missed));
  if(result.skippedRange)assert.ok(Object.isFrozen(result.skippedRange));
  assert.equal(result.hypothetical,true);assert.equal(result.sampleUtc,text(sample));return result;
}
function compareTick(preview:RoutineMissedPreview,actual:Tick){
  if(preview.kind==="paused"){assert.equal(actual.kind,"paused");return;}
  if(preview.kind==="exhausted"||preview.kind==="future"){assert.equal(actual.kind,"not-due");return;}
  assert.equal(actual.kind,"advanced");
  if(actual.kind!=="advanced")throw new Error("Fixture tick failed");
  assert.deepEqual(preview.candidateSlots,actual.queued.map(x=>({dueAt:x.dueAt,classification:x.kind==="queued"?"on-time":"late"})));
  assert.deepEqual(preview.skippedRange,actual.skipped?{firstDueAt:actual.skipped.firstDueAt,throughAt:actual.skipped.throughAt}:null);
  assert.equal(preview.illustrativeNextDue,actual.nextDue);
}

test("skip policy actual saved SQLite state read-only preview then explicitly separate tick predicts skipped UTC range, not a count",t=>{
  const f=fixture(t),sample=base+100_001;
  const p=unchanged(f,sample);
  assert.equal(p.kind,"due");assert.deepEqual(p.missed,{kind:"skip"});assert.deepEqual(p.candidateSlots,[]);
  assert.deepEqual(p.skippedRange,{firstDueAt:text(base+60_000),throughAt:text(sample)});
  assert.equal(p.currentNextDue,text(base+60_000));assert.equal(p.illustrativeNextDue,text(base+120_000));
  assert.deepEqual(Object.keys(p.skippedRange??{}).sort(),["firstDueAt","throughAt"]);
  assert.deepEqual(f.scheduler.offerOutbox(host,rid),[]);
  f.now(sample);compareTick(p,f.scheduler.tick(host,rid));
  assert.equal(f.rows().outbox.length,0);assert.equal(f.rows().occurrences.length,1);
});

test("latest saved grace policy predicts only latest eligible late slot; actual separate tick and restart agree",t=>{
  const f=fixture(t,spec({kind:"latest",graceSeconds:45})),sample=base+280_000;
  const p=unchanged(f,sample);
  assert.deepEqual(p.candidateSlots,[{dueAt:text(base+240_000),classification:"late"}]);
  assert.deepEqual(p.skippedRange,{firstDueAt:text(base+60_000),throughAt:text(base+239_999)});
  f.reopen();assert.deepEqual(unchanged(f,sample),p);
  f.now(sample);compareTick(p,f.scheduler.tick(host,rid));
  assert.equal(f.rows().outbox.length,1);assert.equal(f.scheduler.offerOutbox(host,rid)[0].dueAt,p.candidateSlots[0].dueAt);
});

test("years-offline interval catch-up is bounded at sixteen chronological candidates with skipped range and illustrative pointer",t=>{
  const f=fixture(t,spec({kind:"catch-up",graceSeconds:604800,limit:16},1)),sample=Date.parse("2056-12-01T00:00:00.125Z");
  const p=unchanged(f,sample);
  assert.equal(p.candidateSlots.length,16);
  const last=sample-125,first=last-15_000;
  assert.deepEqual(p.candidateSlots.map(x=>x.dueAt),Array.from({length:16},(_,i)=>text(first+i*1000)));
  assert.ok(p.candidateSlots.every(x=>x.classification==="on-time"));
  assert.deepEqual(p.skippedRange,{firstDueAt:text(base+1000),throughAt:text(first-1)});assert.equal(p.illustrativeNextDue,text(last+1000));
  f.now(sample);compareTick(p,f.scheduler.tick(host,rid));assert.equal(f.rows().outbox.length,16);
});

test("exact due and on-time and grace boundaries are inclusive; one millisecond later misses the slot",t=>{
  const f=fixture(t);
  const atDue=unchanged(f,base+60_000),boundary=unchanged(f,base+90_000),after=unchanged(f,base+90_001);
  assert.deepEqual(atDue.candidateSlots,[{dueAt:text(base+60_000),classification:"on-time"}]);assert.equal(atDue.skippedRange,null);
  assert.deepEqual(boundary.candidateSlots,atDue.candidateSlots);
  assert.deepEqual(after.candidateSlots,[]);assert.equal(after.skippedRange?.throughAt,text(base+90_001));
  f.now(base+90_000);compareTick(boundary,f.scheduler.tick(host,rid));
  const latest=fixture(t,spec({kind:"latest",graceSeconds:45}));
  const grace=unchanged(latest,base+105_000),past=unchanged(latest,base+105_001);
  assert.deepEqual(grace.candidateSlots,[{dueAt:text(base+60_000),classification:"late"}]);
  assert.deepEqual(past.candidateSlots,[]);
  latest.now(base+105_000);compareTick(grace,latest.scheduler.tick(host,rid));
});

test("paused and future branches do not invent work; hypothetical past sample does not consult trusted clock or advance floor",t=>{
  const paused=fixture(t,spec(),false),pa=unchanged(paused,base+86_400_000);
  assert.equal(pa.kind,"paused");assert.equal(pa.currentNextDue,null);assert.equal(pa.illustrativeNextDue,null);assert.deepEqual(pa.candidateSlots,[]);
  paused.now(base+86_400_000);compareTick(pa,paused.scheduler.tick(host,rid));
  const f=fixture(t);
  f.denyClock(true);
  const future=unchanged(f,base+59_999);
  assert.equal(future.kind,"future");assert.equal(future.illustrativeNextDue,text(base+60_000));assert.deepEqual(future.candidateSlots,[]);
  f.denyClock(false);f.now(base+59_999);compareTick(future,f.scheduler.tick(host,rid));
  f.denyClock(true);
  const past=unchanged(f,base+1);assert.equal(past.hypothetical,true);assert.equal(past.kind,"future");
  assert.equal(f.rows().clocks[0].floor_ms,base+59_999);
});

test("one-shot prediction has no illustrative next slot; exhausted state remains inert on reopen",t=>{
  const once:RoutineSpec={rule:{kind:"once",date:"2026-12-01",time:"00:01"},timeZone:"UTC",missed:{kind:"skip"}};
  const f=fixture(t,once),sample=base+60_000,p=unchanged(f,sample);
  assert.equal(p.kind,"due");assert.equal(p.illustrativeNextDue,null);assert.equal(p.candidateSlots.length,1);
  f.now(sample);compareTick(p,f.scheduler.tick(host,rid));f.reopen();
  const exhausted=unchanged(f,base+120_000);assert.equal(exhausted.kind,"exhausted");assert.equal(exhausted.currentNextDue,null);
  assert.equal(exhausted.illustrativeNextDue,null);assert.deepEqual(exhausted.candidateSlots,[]);
  f.now(base+120_000);compareTick(exhausted,f.scheduler.tick(host,rid));assert.equal(f.rows().outbox.length,1);
});

test("saved named-zone calendar preview uses same gap policy and exact UTC next pointer as tick",t=>{
  const at=Date.parse("2024-03-03T07:28:00.000Z"),sample=Date.parse("2024-03-03T07:30:00.000Z");
  const f=fixture(t,{rule:{kind:"weekly",isoWeekday:7,time:"02:30"},timeZone:"America/New_York",missed:{kind:"skip"}},true,at);
  const p=unchanged(f,sample);assert.equal(p.kind,"due");assert.equal(p.timeZone,"America/New_York");
  assert.equal(p.illustrativeNextDue,"2024-03-17T06:30:00.000Z");
  f.now(sample);compareTick(p,f.scheduler.tick(host,rid));
});

test("only exact selected get is called twice with owner role; no scheduler mutation or arbitrary-rule preview",t=>{
  const f=fixture(t),originalGet=RoutineScheduler.prototype.get,originalTick=RoutineScheduler.prototype.tick,originalPreview=RoutineScheduler.prototype.preview;
  const getCalls:unknown[][]=[];const before=f.rows();
  RoutineScheduler.prototype.get=function(scope,id){getCalls.push([scope,id]);return originalGet.call(this,scope,id);};
  RoutineScheduler.prototype.tick=()=>{throw Error(privateCanary);};
  RoutineScheduler.prototype.preview=()=>{throw Error(privateCanary);};
  try{
    f.scheduler.get=()=>{throw Error(privateCanary);};
    assert.equal(f.preview(base+60_000).kind,"due");
    assert.deepEqual(getCalls,[[owner,rid],[owner,rid]]);
    assert.deepEqual(f.rows(),before);
  }finally{RoutineScheduler.prototype.get=originalGet;RoutineScheduler.prototype.tick=originalTick;RoutineScheduler.prototype.preview=originalPreview;}
});

test("foreign scope, scheduler handle, sample, old expected revision and permission denial fail without disclosure",t=>{
  const f=fixture(t),before=f.rows(),sample=text(base+60_000);f.setSample(sample);
  const original=RoutineScheduler.prototype.get;
  let getCalls=0;RoutineScheduler.prototype.get=function(s,id){getCalls++;return original.call(this,s,id);};
  try{
    for(const key of ["workspaceId","subjectId","routineId","schedulerRef"] as const)assert.throws(()=>f.invoke(sample,{...f.binding,[key]:"foreign"}),opaque);
    for(const key of ["expectedRevision","authorizationRevision","policyRevision"] as const)assert.throws(()=>f.invoke(sample,{...f.binding,[key]:2}),opaque);
    f.setHandle(f.other);assert.throws(()=>f.invoke(sample),opaque);f.setHandle(undefined);
    f.setAllowed(false);assert.throws(()=>f.invoke(sample),opaque);f.setAllowed(true);
    f.setSample(text(base+60_001));assert.throws(()=>f.invoke(sample),opaque);f.setSample(sample);
    assert.equal(getCalls,0);
    const stale={...f.binding,expectedRevision:2};f.setBinding(stale);assert.throws(()=>f.invoke(sample,stale),opaque);
    assert.equal(getCalls,1);
    f.setBinding(f.binding);f.setRead(false);assert.throws(()=>f.invoke(sample),opaque);
  }finally{RoutineScheduler.prototype.get=original;}
  assert.deepEqual(f.rows(),before);
});

test("actual tick at second handle between observations changes next pointer at SAME revision and blocks preview disclosure",t=>{
  const f=fixture(t),sample=base+60_000;let advanced=false;f.now(sample);
  f.setHook(request=>{if(request.phase==="before-fresh-read"){const outcome=f.other.tick(host,rid);assert.equal(outcome.kind,"advanced");advanced=true;}});
  assert.throws(()=>f.preview(sample),opaque);assert.equal(advanced,true);
  const current=f.scheduler.get(owner,rid);assert.equal(current.revision,1);assert.equal(current.nextDue,text(base+120_000));
  assert.equal(f.rows().outbox.length,1);
});

test("actual concurrent saved revision edit before second read and revoked final disclosure fail closed",t=>{
  const f=fixture(t);f.setHook(request=>{if(request.phase==="before-fresh-read")f.other.save(owner,rid,1,spec({kind:"latest",graceSeconds:45}),true);});
  assert.throws(()=>f.preview(base+60_000),opaque);assert.equal(f.scheduler.get(owner,rid).revision,2);assert.equal(f.rows().outbox.length,0);
  const a=fixture(t),before=a.rows();
  a.setHook(request=>{if(request.phase==="before-disclosure")a.setAllowed(false);});
  assert.throws(()=>a.preview(base+60_000),opaque);assert.deepEqual(a.rows(),before);
});

test("even same-revision saved schedule drift is not exposed; exact current schedule checked",t=>{
  const f=fixture(t);let changed=false;
  f.setHook(request=>{
    if(request.phase==="before-fresh-read"){
      const db=new DatabaseSync(f.path);try{db.prepare("UPDATE revision SET policy=? WHERE workspace=? AND routine=? AND number=1").run(JSON.stringify({kind:"latest",graceSeconds:30}),owner.workspaceId,rid);}finally{db.close();}
      changed=true;
    }
  });
  assert.throws(()=>f.preview(base+60_000),opaque);assert.equal(changed,true);assert.equal(f.scheduler.get(owner,rid).revision,1);
  assert.deepEqual(f.rows().outbox,[]);
});

test("actual malformed saved policy, rule, time zone or misaligned due pointer fails opaque without further writes",t=>{
  for(const fault of ["policy","rule","zone","pointer"]){
    const f=fixture(t),db=new DatabaseSync(f.path);
    try{
      if(fault==="policy")db.prepare("UPDATE revision SET policy=? WHERE workspace=? AND routine=?").run(JSON.stringify({kind:"catch-up",graceSeconds:60,limit:17}),owner.workspaceId,rid);
      if(fault==="rule")db.prepare("UPDATE revision SET rule=? WHERE workspace=? AND routine=?").run(JSON.stringify({kind:"interval",anchorUtc:text(base),everySeconds:60,extra:privateCanary}),owner.workspaceId,rid);
      if(fault==="zone")db.prepare("UPDATE revision SET zone=? WHERE workspace=? AND routine=?").run("Fake/Zone",owner.workspaceId,rid);
      if(fault==="pointer")db.prepare("UPDATE routine SET due_ms=? WHERE workspace=? AND id=?").run(base+60_001,owner.workspaceId,rid);
    }finally{db.close();}
    const before=f.rows();assert.throws(()=>f.preview(base+90_000),opaque);
    assert.deepEqual(f.rows(),before);
  }
});

test("canonical sample and binding reject malformed data, proxies or getters before reads; throwing proof opaque",t=>{
  const f=fixture(t),before=f.rows();let traps=0;
  const bad={...f.binding,get routineId():string{traps++;throw new Error(privateCanary);}};
  const prox=new Proxy(f.binding,{ownKeys(){traps++;throw new Error(privateCanary);}});
  const sample=text(base+60_000);f.setSample(sample);
  for(const b of [bad,prox,{...f.binding,expectedRevision:0},{...f.binding,extra:privateCanary}])assert.throws(()=>f.invoke(sample,b),opaque);
  for(const s of [sample+"\n","2026-12-01T00:01:00Z","2026-12-01T00:01:00.000+00:00","2026-02-31T00:00:00.000Z","1969-12-31T23:59:59.999Z"])assert.throws(()=>f.invoke(s),opaque);
  assert.equal(f.calls.length,0);assert.equal(traps,0);
  const proof={binding:f.binding,scheduler:f.scheduler,sampleUtc:sample,allowed:true};
  for(const value of [true,null,{...proof,allowed:1},{...proof,extra:privateCanary},
    {...proof,get binding(){traps++;throw new Error(privateCanary);}},new Proxy(proof,{ownKeys(){traps++;throw new Error(privateCanary);}})]){
    f.setOverride(()=>value);assert.throws(()=>f.invoke(sample),opaque);
  }
  f.setOverride(()=>{throw new Error(privateCanary);});assert.throws(()=>f.invoke(sample),opaque);
  assert.equal(traps,0);assert.deepEqual(f.rows(),before);
});
