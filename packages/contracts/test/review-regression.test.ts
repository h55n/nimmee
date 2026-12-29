import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {checkApprovalBinding,checkMutation} from "../v1/policy.ts";
import * as replay from "../v1/replay.ts";
import * as wire from "../v1/wire.ts";

const examples=JSON.parse(readFileSync(new URL("../v1/examples.json",import.meta.url),"utf8"));
const a={workspaceId:"w1",subjectId:"owner",epoch:"4",authorizationRevision:"2"}, now="2026-06-12T08:00:00.000Z";
const e=wire.parseVersioned(wire.v1.effect,examples.effect);
const grant={workspaceId:"w1",subjectId:"owner",epoch:"4",grantRef:"grant-a",runId:e.runId,accountId:e.intent.accountId,
  operation:"demo.deliver" as const,destination:e.intent.destination,revision:e.grantRevision,policyRevision:e.policyRevision,
  expiresAt:"2026-06-12T08:01:00.000Z",revoked:false};
const preview={workspaceId:"w1",subjectId:"owner",epoch:"4",authorizationRevision:"2",grantRef:"grant-a",approvalId:"approval-1",
  version:"7",effectId:e.id,runId:e.runId,intentDigest:e.intentDigest,grantRevision:e.grantRevision,policyRevision:e.policyRevision,
  expiresAt:grant.expiresAt,status:"approved_once" as const};

test("review regression: replacement grant at the same revision cannot authorize the old preview",async()=>{
  await assert.rejects(checkApprovalBinding(a,now,{...grant,grantRef:"grant-b"},preview,e),/forbidden/);
});
test("review regression: new decision without a current pending preview cannot apply",async()=>{
  await assert.rejects(checkMutation(a,1,"w1",{visible:true,mayMutate:true},
    {kind:"decision",resourceId:"approval-1",key:"logical-key",ifMatch:"7",body:examples.decision},undefined,"7"),/preview_required/);
});
test("review regression: version 1 then 3 must request refresh rather than advance the cursor",()=>{
  const p=wire.parseVersioned(wire.v1.page,examples.page);
  const event=p.events[0], subsequent={...event,id:"new",seq:"93",aggregate:{...event.aggregate,version:"3"}};
  const out=replay.planProjection(a,{...a,cursor:p.after,lastVisibleSeq:"81"},{...p,events:[event,subsequent]},()=>undefined,()=>undefined);
  assert.equal(out.kind,"refresh_required");assert.equal("next" in out,false);
});
test("review regression: valid cursor length differs from resource identifiers and aggregate byte cap is required",()=>{
  const page=wire.parseVersioned(wire.v1.page,{...examples.page,nextCursor:"x".repeat(512)});
  assert.equal(page.nextCursor.length,512);
  assert.throws(()=>wire.parseCommandBytes(1,"append",new Uint8Array(1_048_577)),/body_too_large/);
});
