import {readFileSync} from "node:fs";
import assert from "node:assert/strict";
import {test} from "node:test";
import {WireError,parseCommand,parseVersioned,v1,wireSchemas} from "../v1/wire.ts";
import { type Grant,type Preview,type Receipt,checkMutation,checkApprovalBinding,intentDigest } from "../v1/policy.ts";
import {planReplay,seenEvent} from "../v1/replay.ts";

const json=(file:string)=>JSON.parse(readFileSync(new URL("../v1/"+file,import.meta.url),"utf8"));
const examples=json("examples.json");
const a={workspaceId:"w1",subjectId:"owner-1",epoch:"4",authorizationRevision:"10"};
const ok={visible:true,mayMutate:true}; const now="2026-06-12T08:00:00.000Z";
const msg=parseCommand(1,"append",examples.message), decision=parseCommand(1,"decision",examples.decision);
const e=parseVersioned(v1.effect,examples.effect), page=parseVersioned(v1.page,examples.page), ev=page.events[0];
const m={kind:"append" as const,resourceId:"c1",key:"req-1",body:msg};
const d={kind:"decision" as const,resourceId:"approval-1",key:"req-2",ifMatch:"7",body:decision};
const grant:Grant={workspaceId:"w1",subjectId:a.subjectId,runId:e.runId,accountId:e.intent.accountId,
  operation:"demo.deliver",destination:e.intent.destination,revision:"2",policyRevision:"5",
  expiresAt:"2026-06-12T08:00:01.000Z",revoked:false};
const preview:Preview={workspaceId:"w1",subjectId:a.subjectId,effectId:e.id,runId:e.runId,
  grantRevision:"2",policyRevision:"5",intentDigest:e.intentDigest,expiresAt:grant.expiresAt,status:"approved_once"};
const saved={...a,cursor:"cur_81",lastVisibleSeq:"81"};
const code=(s:string,status?:number)=>(err:unknown)=>err instanceof WireError && err.code===s && (status===undefined||err.status===status);

test("portable schema catalog matches declarations and all published examples are readable",()=>{
  assert.deepEqual(json("schemas.json"),wireSchemas());
  assert.deepEqual(msg,examples.message); assert.deepEqual(decision,examples.decision);
  assert.deepEqual(e,examples.effect); assert.deepEqual(page,examples.page);
});
test("command variants reject unknown fields, invalid content and unsupported versions",()=>{
  for(const x of [null,[],{}, {...msg,subjectId:"someone"}, {...msg,parts:[{kind:"tool",text:"x"}]},
    {...msg,parts:[{kind:"text",text:"x",stale:true}]},{...msg,parts:[]},{...msg,mentions:["a","a"]},
    {...msg,mentions:["\u0000"]},{...msg,parts:Array(33).fill(msg.parts[0])},
    {...msg,parts:[{kind:"text",text:"a".repeat(32769)}]}]) assert.throws(()=>parseCommand(1,"append",x),code("invalid_input"));
  assert.throws(()=>parseCommand("1","append",msg),code("unsupported_version"));
  assert.throws(()=>parseVersioned(v1.effect,{...e,v:2}),code("unsupported_version"));
  for(const x of [{...decision,decision:"approve_always"},{...decision,decision:"approved"},{...decision,intentDigest:"aa"},
    {...decision,workspaceId:"w1"}]) assert.throws(()=>parseCommand(1,"decision",x),code("invalid_input"));
});
test("receipt replay is authorized, scoped and matched against original preconditions", async()=>{
  const first=await checkMutation<string>(a,1,"w1",ok,d,undefined,"7");
  assert.equal(first.kind,"apply"); if(first.kind!=="apply") assert.fail();
  const prior:Receipt<string>={scope:first.scope,digest:first.digest,result:"original receipt"};
  assert.deepEqual(await checkMutation(a,1,"w1",ok,d,prior,"8"),{kind:"replay",result:"original receipt"});
  for(const changed of [{...d,ifMatch:"8"},{...d,body:{...decision,decision:"deny"}}])
    await assert.rejects(checkMutation(a,1,"w1",ok,changed,prior,"8"),code("key_reused",409));
  await assert.rejects(checkMutation(a,1,"w1",ok,d,undefined,"8"),code("version_conflict",412));
  await assert.rejects(checkMutation(a,1,"w2",ok,d,prior,"8"),code("not_found",404));
  await assert.rejects(checkMutation(a,1,"w1",{...ok,visible:false},d,prior,"8"),code("not_found",404));
  await assert.rejects(checkMutation(a,1,"w1",{...ok,mayMutate:false},d,prior,"8"),code("forbidden",403));
  for(const change of [{workspaceId:"w2"},{subjectId:"another"},{epoch:"5"},{operation:"append" as const},
    {resourceId:"approval-2"},{key:"another-key"}])
    await assert.rejects(checkMutation(a,1,"w1",ok,d,{...prior,scope:{...prior.scope,...change}},"8"),code("receipt_scope_mismatch"));
});
test("canonical request comparison ignores input property order, not distinct logical IDs",async()=>{
  const first=await checkMutation(a,1,"w1",ok,m,undefined);
  assert.equal(first.kind,"apply"); if(first.kind!=="apply") assert.fail();
  const reordered={mentions:msg.mentions,parts:[{text:msg.parts[0].text,kind:"text"}],id:msg.id};
  const prior={scope:first.scope,digest:first.digest,result:"accepted"};
  assert.equal((await checkMutation(a,1,"w1",ok,{...m,body:reordered},prior)).kind,"replay");
  await assert.rejects(checkMutation(a,1,"w1",ok,{...m,body:{...msg,id:"m2"}},prior),code("key_reused"));
});
test("a matching current approved intent passes; grant or preview expiry is exclusive",async()=>{
  assert.equal(await intentDigest(e.intent),e.intentDigest);
  assert.deepEqual(await checkApprovalBinding(a,now,grant,preview,e),e);
  for(const expiresAt of [now,"2026-06-11T23:59:59.999Z"]) {
    await assert.rejects(checkApprovalBinding(a,now,{...grant,expiresAt},preview,e),code("expired"));
    await assert.rejects(checkApprovalBinding(a,now,grant,{...preview,expiresAt},e),code("expired"));
  }
  await assert.rejects(checkApprovalBinding(a,now,{...grant,expiresAt:"2026-02-30T00:00:00.000Z"},preview,e),code("invalid_input"));
});
test("approval binding rejects wrong tenant, principal, revoked grant, changed intent and consumed approval",async()=>{
  await assert.rejects(checkApprovalBinding({...a,workspaceId:"w2"},now,grant,preview,e),code("not_found"));
  await assert.rejects(checkApprovalBinding(a,now,{...grant,workspaceId:"w2"},preview,e),code("not_found"));
  await assert.rejects(checkApprovalBinding(a,now,grant,{...preview,workspaceId:"w2"},e),code("not_found"));
  for(const g of [{...grant,revoked:true},{...grant,revision:"3"},{...grant,policyRevision:"6"},
    {...grant,subjectId:"other"},{...grant,accountId:"other"},{...grant,destination:"other"},{...grant,runId:"other"}])
    await assert.rejects(checkApprovalBinding(a,now,g,preview,e),code("forbidden"));
  for(const p of [{...preview,effectId:"other"},{...preview,status:"denied" as const},{...preview,status:"consumed" as const}])
    await assert.rejects(checkApprovalBinding(a,now,grant,p,e),code("forbidden"));
  for(const intent of [{...e.intent,payload:{text:"changed"}},{...e.intent,maxChargeMicroUsd:"1"},
    {...e.intent,attachmentDigests:["b".repeat(64)]},{...e.intent,preconditions:{...e.intent.preconditions,resourceVersion:"4"}}])
    await assert.rejects(checkApprovalBinding(a,now,grant,preview,{...e,intent}),code("intent_changed"));
});
test("replay tolerates sequence gaps and additive fields; empty page advances the server cursor",()=>{
  const p={...page,events:[{...ev,future:"ignored",aggregate:{...ev.aggregate,future:"ignored"}}]};
  const out=planReplay(a,saved,p,()=>undefined);
  assert.deepEqual(out.events,[ev]);assert.equal(out.next.cursor,"cur_93");assert.equal(out.next.lastVisibleSeq,"89");
  const empty=planReplay(a,out.next,{...page,after:"cur_93",nextCursor:"cur_105",events:[]},()=>undefined);
  assert.deepEqual(empty.events,[]);assert.equal(empty.next.lastVisibleSeq,"89");assert.equal(empty.next.cursor,"cur_105");
});
test("replay deduplicates matching IDs but not identical content from different events or runs",()=>{
  const second={...ev,id:"e2",seq:"92",aggregate:{...ev.aggregate,id:"r2"}};
  assert.deepEqual(planReplay(a,saved,{...page,events:[ev,ev,second]},()=>undefined).events,[ev,second]);
  const overlap={...saved,lastVisibleSeq:ev.seq}; const known=(key:string)=>key===ev.id?seenEvent(ev):undefined;
  assert.deepEqual(planReplay(a,overlap,{...page,events:[ev,second]},known).events,[second]);
  assert.throws(()=>planReplay(a,overlap,{...page,events:[{...ev,causeId:"other"}]},known),code("event_conflict"));
});
test("replay rejects stale authority, hidden event leakage and out-of-order or unsupported input atomically",()=>{
  for(const s of [{...saved,workspaceId:"w2"},{...saved,subjectId:"other"},{...saved,epoch:"5"},{...saved,authorizationRevision:"11"}])
    assert.throws(()=>planReplay(a,s,page,()=>undefined),code("snapshot_required"));
  for(const p of [{...page,epoch:"3"},{...page,workspaceId:"w2"},{...page,after:"wrong"},
    {...page,events:[{...ev,workspaceId:"w2"}]}]) assert.throws(()=>planReplay(a,saved,p,()=>undefined),code("snapshot_required"));
  for(const seq of [89,"09","-1","1e4"]) assert.throws(()=>planReplay(a,saved,{...page,events:[{...ev,seq}]},()=>undefined),code("invalid_input"));
  assert.throws(()=>planReplay(a,saved,{...page,events:[ev,{...ev,id:"other"}]},()=>undefined),code("invalid_feed_order"));
  assert.throws(()=>planReplay(a,saved,{...page,nextCursor:saved.cursor},()=>undefined),code("cursor_stalled"));
  assert.throws(()=>planReplay(a,saved,{...page,events:[{...ev,type:"new.privilege"}]},()=>undefined),code("invalid_input"));
  assert.throws(()=>planReplay(a,saved,page,()=>seenEvent(ev)),code("checkpoint_conflict"));
  assert.equal(saved.lastVisibleSeq,"81");
});
