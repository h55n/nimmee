import assert from "node:assert/strict";
import {test,type TestContext} from "node:test";
import {mkdtempSync,existsSync,readFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import {spawnSync} from "node:child_process";
import {createHash} from "node:crypto";
import {DatabaseSync} from "node:sqlite";
import {LocalJournal,type RunView} from "../src/journal.ts";
import {FakeNoteProvider} from "../src/fake-provider.ts";
import {DiagnosticPreviewError,previewDiagnosticReport,type DiagnosticBinding,type DiagnosticPreviewFence,type DiagnosticFenceRequest,type DiagnosticPreview} from "./index.ts";
const child=fileURLToPath(new URL("../test/fault-child.ts",import.meta.url));
const text="Synthetic private note canary; not a diagnostic field.";
const recipient="synthetic-recipient-canary";
const otherText="Synthetic unselected private run canary.";
const body=(id:string,value=text)=>({id,parts:[{kind:"text",text:value}],mentions:["synthetic-agent-canary"]});
const opaque=(e:unknown)=>{assert.ok(e instanceof DiagnosticPreviewError);assert.equal(e.code,"unavailable");assert.equal(e.message,"Diagnostic preview unavailable");assert.equal(e.cause,undefined);assert.equal(JSON.stringify(e),'{"code":"unavailable","name":"DiagnosticPreviewError"}');return true};
const scope=(runId:string):DiagnosticBinding=>({workspaceId:"w1",ownerId:"owner",viewerId:"synthetic-viewer",runId,journalRef:"synthetic-journal",authorizationRevision:2,policyRevision:3,selectionRevision:5});
const expected=(state:DiagnosticPreview["state"],approval:DiagnosticPreview["approval"],effect:DiagnosticPreview["effect"],receiptPresent:boolean)=>({source:"local-offline-fixture",state,approval,effect,receiptPresent});
function equalReport(value:DiagnosticPreview,exact:ReturnType<typeof expected>,canaries:unknown[]=[]){
  assert.deepEqual(value,exact);assert.equal(Object.isFrozen(value),true);assert.deepEqual(Object.keys(value),["source","state","approval","effect","receiptPresent"]);
  const encoded=JSON.stringify(value);assert.equal(encoded,JSON.stringify(exact));
  for(const s of canaries.filter(x=>typeof x==="string"&&x.length>=12))assert.equal(encoded.includes(s as string),false,"unexpected sensitive synthetic value");
  assert.equal(Object.getOwnPropertySymbols(value).length,0);
}
function fixture(t:TestContext,initialTime=Date.parse("2026-12-20T00:00:00.000Z"),workspace="w1",owner="owner"){
  const dir=mkdtempSync(join(tmpdir(),"nimmee-selected-diagnostic-")),journalPath=join(dir,"journal.sqlite"),providerPath=join(dir,"provider.sqlite");
  let now=initialTime;const clocks={now:()=>now};
  let j:LocalJournal|null=new LocalJournal(journalPath,workspace,owner,clocks),p:FakeNoteProvider|null=new FakeNoteProvider(providerPath);
  t.after(()=>{j?.close();p?.close();});
  const close=()=>{j?.close();p?.close();j=p=null;};
  return {dir,journalPath,providerPath,get j(){return j!},get p(){return p!},close,reopen(){close();j=new LocalJournal(journalPath,workspace,owner,clocks);p=new FakeNoteProvider(providerPath)},advanceClock:(ms:number)=>{now+=ms}};
}
function guard(journal:LocalJournal,binding:DiagnosticBinding){
  let current={...binding},active=true,selected=journal;const calls:DiagnosticFenceRequest[]=[];
  const authorize:DiagnosticPreviewFence=r=>{
    calls.push(r);assert.equal(Object.isFrozen(r),true);assert.equal(Object.isFrozen(r.binding),true);
    assert.deepEqual(Object.keys(r).sort(),["binding","journal","phase"]);
    return active&&r.journal===selected&&Object.keys(current).every(k=>current[k as keyof DiagnosticBinding]===r.binding[k as keyof DiagnosticBinding]);
  };
  return {authorize,calls,setActive:(v:boolean)=>{active=v},setCurrent:(v:DiagnosticBinding)=>{current={...v}},setJournal:(v:LocalJournal)=>{selected=v}};
}
function durable(path:string){return ["","-wal"].map(s=>{const p=path+s;return existsSync(p)?createHash("sha256").update(readFileSync(p)).digest("hex"):null})}
function state(f:ReturnType<typeof fixture>,events=f.j.events.bind(f.j)){return {journal:durable(f.journalPath),provider:durable(f.providerPath),events:events(),notes:f.p.countNotes()}}
function approve(j:LocalJournal,r:RunView,allow=true,key="synthetic-decision"){assert.ok(r.approval);return j.decide(r.id,key,r.version,r.approval.id,r.approval.digest,allow)}

test("actual selected waiting run is state-only; unselected run, raw intent, receipt and events never exposed",t=>{
  const f=fixture(t),first=f.j.create(recipient,"create-one",body("message-canary-one")),second=f.j.create("synthetic-other-recipient","create-two",body("message-canary-two",otherText));const waiting=f.j.advance(first.id,f.p);
  assert.equal(waiting.approval?.intent.destination,recipient);assert.equal(waiting.approval?.intent.payload.text,text);assert.equal(f.p.countNotes(),0);
  const before=state(f),binding=scope(first.id),a=guard(f.j,binding),selected:string[]=[];
  const actual=LocalJournal.prototype.get,events=f.j.events.bind(f.j);
  t.mock.method(LocalJournal.prototype,"get",function(this:LocalJournal,id:string){selected.push(id);return actual.call(this,id)});
  const eventSpy=t.mock.method(LocalJournal.prototype,"events",()=>{throw Error("broad private event enumeration is not permitted")});
  const preview=previewDiagnosticReport(f.j,binding,a.authorize);
  equalReport(preview,expected("waiting","pending","none",false),[first.id,second.id,text,otherText,recipient,waiting.approval?.id,waiting.approval?.digest,waiting.approval?.expiresAt]);
  assert.deepEqual(selected,[first.id]);assert.equal(eventSpy.mock.callCount(),0);assert.deepEqual(a.calls.map(r=>r.phase),["before-read","before-disclosure"]);
  assert.deepEqual(state(f,events),before);assert.equal(actual.call(f.j,second.id).state,"queued");
});
test("approved queued and succeeded reopened actual independent receipt are projected without raw receipt",t=>{
  const f=fixture(t),created=f.j.create(recipient,"create",body("message-canary-one"));const w=f.j.advance(created.id,f.p);const accepted=approve(f.j,w),binding=scope(created.id),a=guard(f.j,binding);
  assert.equal(f.p.countNotes(),0);equalReport(previewDiagnosticReport(f.j,binding,a.authorize),expected("queued","approved","none",false));
  const done=f.j.advance(created.id,f.p);assert.equal(done.state,"succeeded");assert.ok(done.receipt);assert.equal(f.p.countNotes(),1);assert.notEqual(accepted.version,done.version);
  f.reopen();a.setJournal(f.j);const before=state(f),reopened=f.j.get(created.id);assert.equal(reopened.receipt,done.receipt);
  equalReport(previewDiagnosticReport(f.j,binding,a.authorize),expected("succeeded","consumed","applied",true),[done.receipt,created.id,text,recipient,done.approval?.digest]);
  assert.deepEqual(state(f),before);assert.equal(f.p.countNotes(),1);
});
test("queued, cancelled, denied and expired approval use durable state without preview expiry or effect",t=>{
  const f=fixture(t),queued=f.j.create("conv-a","create-a",body("m-a")),wait=f.j.advance(f.j.create("conv-b","create-b",body("m-b")).id,f.p),cancelWait=f.j.advance(f.j.create("conv-c","create-c",body("m-c")).id,f.p),expire=f.j.advance(f.j.create("conv-d","create-d",body("m-d")).id,f.p);
  const inspect=(id:string,ex:ReturnType<typeof expected>)=>{const b=scope(id),a=guard(f.j,b),before=state(f);equalReport(previewDiagnosticReport(f.j,b,a.authorize),ex);assert.deepEqual(state(f),before)};
  inspect(queued.id,expected("queued","none","none",false));f.j.cancel(queued.id,"cancel-a",queued.version);inspect(queued.id,expected("cancelled","none","none",false));
  approve(f.j,wait,false,"deny-b");inspect(wait.id,expected("cancelled","denied","none",false));
  f.j.cancel(cancelWait.id,"cancel-c",cancelWait.version);inspect(cancelWait.id,expected("cancelled","revoked","none",false));
  f.advanceClock(300000);inspect(expire.id,expected("waiting","pending","none",false));
  assert.equal(f.j.advance(expire.id,f.p).state,"failed");inspect(expire.id,expected("failed","revoked","none",false));assert.equal(f.p.countNotes(),0);
});
test("actual provider-commit child crash stays dispatching with no receipt until explicit executor reconciliation",t=>{
  const f=fixture(t,Date.now()),created=f.j.create(recipient,"create",body("m1"));approve(f.j,f.j.advance(created.id,f.p));f.close();
  const crashed=spawnSync(process.execPath,[child,f.dir,created.id,"after_provider_commit"],{encoding:"utf8",timeout:10000});assert.equal(crashed.status,77,"expected real synthetic fault exit");
  f.reopen();assert.equal(f.p.countNotes(),1);const binding=scope(created.id),a=guard(f.j,binding),before=state(f);
  equalReport(previewDiagnosticReport(f.j,binding,a.authorize),expected("running","consumed","dispatching",false),[created.id,text,recipient]);assert.deepEqual(state(f),before);assert.equal(f.p.countNotes(),1);
  const cancelled=f.j.cancel(created.id,"cancel-after-crash",f.j.get(created.id).version);assert.equal(cancelled.state,"cancelled");
  const afterCancel=state(f);equalReport(previewDiagnosticReport(f.j,binding,a.authorize),expected("cancelled","consumed","dispatching",false));assert.deepEqual(state(f),afterCancel);
  const reconciled=f.j.advance(created.id,f.p);assert.equal(reconciled.state,"cancelled");assert.ok(reconciled.receipt);const afterReconcile=state(f);
  equalReport(previewDiagnosticReport(f.j,binding,a.authorize),expected("cancelled","consumed","applied",true),[reconciled.receipt,recipient,text]);assert.deepEqual(state(f),afterReconcile);assert.equal(f.p.countNotes(),1);
});
test("wrong live binding, foreign borrowed journal, missing authorization and revoked selection perform no get",t=>{
  const f=fixture(t),v=f.j.create("c","create",body("m")),other=fixture(t,undefined,"foreign-workspace","foreign-owner"),foreign=other.j.create("foreign","create",body("other-message")),b=scope(v.id),a=guard(f.j,b);
  const get=t.mock.method(LocalJournal.prototype,"get",()=>{throw Error("unexpected selected get")});
  for(const bad of [{...b,workspaceId:"other-workspace"},{...b,ownerId:"other-owner"},{...b,viewerId:"other-viewer"},{...b,runId:foreign.id},{...b,journalRef:"other-journal"},{...b,authorizationRevision:3},{...b,policyRevision:4},{...b,selectionRevision:6}])assert.throws(()=>previewDiagnosticReport(f.j,bad,a.authorize),opaque);
  assert.throws(()=>previewDiagnosticReport(other.j,b,a.authorize),opaque);
  a.setActive(false);assert.throws(()=>previewDiagnosticReport(f.j,b,a.authorize),opaque);
  assert.equal(get.mock.callCount(),0);assert.equal(a.calls.every(r=>r.phase==="before-read"),true);
});
test("fresh disclosure fence rejects changed run selection or authority after an actual exact selected get",t=>{
  const f=fixture(t),first=f.j.create("c1","one",body("m1")),second=f.j.create("c2","two",body("m2")),b=scope(first.id),a=guard(f.j,b),actual=LocalJournal.prototype.get,read:string[]=[];
  let mode:"selection"|"revoked"|"revision"="selection";
  t.mock.method(LocalJournal.prototype,"get",function(this:LocalJournal,id:string){read.push(id);const value=actual.call(this,id);if(mode==="selection")a.setCurrent({...b,runId:second.id,selectionRevision:6});else if(mode==="revoked")a.setActive(false);else a.setCurrent({...b,authorizationRevision:3});return value;});
  for(const change of ["selection","revoked","revision"] as const){mode=change;a.setActive(true);a.setCurrent(b);assert.throws(()=>previewDiagnosticReport(f.j,b,a.authorize),opaque)}
  assert.deepEqual(read,[first.id,first.id,first.id]);assert.deepEqual(a.calls.map(r=>r.phase),["before-read","before-disclosure","before-read","before-disclosure","before-read","before-disclosure"]);
});
test("malformed binding descriptors, unknown fields and proxy traps never reach authority or selected get",t=>{
  const f=fixture(t),v=f.j.create("c","create",body("m")),b=scope(v.id);let invoked=0,authCalls=0;const authorize:DiagnosticPreviewFence=()=>{authCalls++;return true};
  const get=t.mock.method(LocalJournal.prototype,"get",()=>{throw Error("unexpected get")});
  const getter=Object.defineProperty({...b},"runId",{enumerable:true,get(){invoked++;return b.runId}}),extra=Object.defineProperty({...b},"intent",{enumerable:true,get(){invoked++;return {}}});
  const proxy=new Proxy({...b},{getPrototypeOf(){invoked++;return Object.prototype},ownKeys(target){invoked++;return Reflect.ownKeys(target)},getOwnPropertyDescriptor(target,key){invoked++;return Reflect.getOwnPropertyDescriptor(target,key)}}),revoked=Proxy.revocable({...b},{});revoked.revoke();
  for(const bad of [null,undefined,1,[],{},getter,extra,proxy,revoked.proxy,Object.assign(Object.create({implicit:true}),b),Object.defineProperty({...b},"runId",{value:b.runId,enumerable:false}),{...b,[Symbol("extra")]:true},{...b,source:"claimed"},{...b,workspaceId:"../wrong/path"},{...b,ownerId:""},{...b,viewerId:"x".repeat(129)},{...b,runId:"\u0000"},{...b,journalRef:"with whitespace"},{...b,authorizationRevision:-1},{...b,policyRevision:NaN},{...b,selectionRevision:0},{...b,selectionRevision:1.5}])assert.throws(()=>previewDiagnosticReport(f.j,bad as DiagnosticBinding,authorize),opaque);
  assert.equal(invoked,0);assert.equal(authCalls,0);assert.equal(get.mock.callCount(),0);
});
test("same actual journal cannot use caller-provided RunView or mutable binding as proof",t=>{
  const f=fixture(t),v=f.j.create("c","create",body("m")),b=scope(v.id),raw=Object.assign(Object.create(null),b) as DiagnosticBinding,a=guard(f.j,b);
  const fakeInstanceGet=t.mock.method(f.j,"get",()=>({...v,state:"succeeded",receipt:"made-up-receipt"} as RunView));
  const descriptors=new Map<PropertyKey,number>(),desc=Object.getOwnPropertyDescriptor;
  t.mock.method(Object,"getOwnPropertyDescriptor",(o:object,k:PropertyKey)=>{if(o===raw)descriptors.set(k,(descriptors.get(k)??0)+1);return desc(o,k)});
  equalReport(previewDiagnosticReport(f.j,raw,r=>{if(r.phase==="before-read")Object.assign(raw,{runId:"other",workspaceId:"mutated",selectionRevision:999});return a.authorize(r)}),expected("queued","none","none",false));
  assert.equal(fakeInstanceGet.mock.callCount(),0);assert.equal(raw.workspaceId,"mutated");assert.equal(Object.isFrozen(raw),false);assert.equal(descriptors.size,Object.keys(b).length);assert.equal([...descriptors.values()].every(n=>n===1),true);
  assert.throws(()=>previewDiagnosticReport({get:()=>v} as unknown as LocalJournal,b,()=>true),opaque);
  let traps=0;const proxy=new Proxy(f.j,{getPrototypeOf(){traps++;return LocalJournal.prototype},get(){traps++;return undefined}});
  assert.throws(()=>previewDiagnosticReport(proxy,b,()=>true),opaque);assert.equal(traps,0);
  assert.throws(()=>previewDiagnosticReport(Object.create(LocalJournal.prototype) as LocalJournal,b,()=>true),opaque);
});
test("unknown/malformed actual view, extra data, missing run, and raw failures are uniformly unavailable",t=>{
  const f=fixture(t),v=f.j.create("c","create",body("m")),b=scope(v.id),a=guard(f.j,b),actual=LocalJournal.prototype.get;
  const missing=scope("synthetic-missing-run"),missingGuard=guard(f.j,missing);assert.throws(()=>previewDiagnosticReport(f.j,missing,missingGuard.authorize),opaque);
  const real=actual.call(f.j,v.id),waiting=f.j.advance(v.id,f.p);assert.ok(waiting.approval);let malformed:unknown=real,throws=false;
  t.mock.method(LocalJournal.prototype,"get",function(this:LocalJournal,id:string){if(throws)throw Error("synthetic protected path and private message");assert.equal(id,v.id);return malformed as RunView});
  let calls=0;const getter=Object.defineProperty({...real},"state",{enumerable:true,get(){calls++;return "queued"}});const hiddenIntent=Object.defineProperty({id:"private-id",digest:"private-digest",expiresAt:"private-time",status:"pending"},"intent",{enumerable:true,get(){calls++;return {}}});const proxyView=new Proxy({...real},{ownKeys(target){calls++;return Reflect.ownKeys(target)}});
  for(const bad of [null,{},getter,proxyView,{...real,approval:hiddenIntent},{...real,id:"different-run"},{...real,state:"unexpected"},{...real,effect:"raw-effect-text"},{...real,version:"1e2"},{...real,version:"1\n"},{...real,approval:undefined},{...real,approval:{id:"x",digest:"x",expiresAt:"x",status:"raw-unrecognized",intent:{}}},{...real,receipt:undefined},{...real,receipt:"private-receipt"},{...real,extra:"private additional value"},{...real,effect:"applied"},{...real,state:"succeeded",effect:"applied",receipt:"valid-receipt"}]){
    malformed=bad;assert.throws(()=>previewDiagnosticReport(f.j,b,a.authorize),opaque);
  }
  const approval=waiting.approval!,intent=approval.intent;
  const privatePayload=Object.defineProperty({},"text",{enumerable:true,get(){calls++;return text}});
  const privateProxy=new Proxy(intent,{ownKeys(target){calls++;return Reflect.ownKeys(target)}});
  for(const malformedIntent of [null,{},privateProxy,{...intent,payload:privatePayload},{...intent,payload:{text:1}},{...intent,destination:null},{...intent,attachmentDigests:["unexpected"]},{...intent,operation:"unknown"}]){
    malformed={...waiting,approval:{...approval,intent:malformedIntent}};
    assert.throws(()=>previewDiagnosticReport(f.j,b,a.authorize),opaque);
  }
  for(const invalid of [{...approval,id:null},{...approval,digest:null},{...approval,expiresAt:null}]){malformed={...waiting,approval:invalid};assert.throws(()=>previewDiagnosticReport(f.j,b,a.authorize),opaque)}
  assert.equal(calls,0);throws=true;assert.throws(()=>previewDiagnosticReport(f.j,b,a.authorize),opaque);
});
test("synthetic database state mismatch and throwing/false/nonboolean host checks fail opaque with no mutation",t=>{
  const f=fixture(t),v=f.j.create("c","create",body("m")),b=scope(v.id),a=guard(f.j,b);
  const db=new DatabaseSync(f.journalPath);try{assert.equal(db.prepare("UPDATE run SET effect='applied' WHERE id=?").run(v.id).changes,1)}finally{db.close()}
  const before=state(f);assert.throws(()=>previewDiagnosticReport(f.j,b,a.authorize),opaque);assert.deepEqual(state(f),before);
  for(const bad of [()=>false,()=>1,()=>Promise.resolve(true),()=>{throw Error("internal sensitive details")}] as unknown as DiagnosticPreviewFence[])assert.throws(()=>previewDiagnosticReport(f.j,b,bad),opaque);
  const closed=f.j;f.close();assert.throws(()=>previewDiagnosticReport(closed,b,()=>true),opaque);
});
