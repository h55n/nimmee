import assert from "node:assert/strict";
import test from "node:test";
import { planSelection, presentPlan } from "./presentation.ts";
const selection = planSelection({ workspaceId:"workspace", hostId:"host", actorId:"requester", authorizationRevision:"auth1", policyRevision:"policy1", roomId:"room", rootId:"root", planId:"leaf" });
const read = Object.freeze({ operation:"history.read", accountId:"account-private", resourceId:"resource-private", targetId:"target-private" });
const plan = Object.freeze({ id:"leaf", parentId:"parent", agentId:"agent-two", depth:2, version:0, deadlineMs:Date.UTC(2027,0,2), brief:"Synthetic <img> request", requestedReads:Object.freeze([read]), rootId:"root", roomId:"room", requesterId:"requester", kind:"offer" });
const present = (changes: object = {}) => presentPlan(selection, { selection, plan:Object.freeze({ ...plan, ...changes }) });
test("exact selected second handoff retains original attribution and only bounded read count", () => {
  assert.deepEqual(present(), { kind:"offer", requesterId:"requester", agentId:"agent-two", parentId:"parent", depth:2, version:0, deadline:"2027-01-02T00:00:00.000Z", brief:plan.brief, readCount:1 });
  assert.ok(!JSON.stringify(present()).includes("private"));
});
test("all selected host scope components must match", () => {
  for (const key of Object.keys(selection)) assert.equal(presentPlan(selection,{ selection:{...selection,[key]:"other"},plan}),undefined,key);
  for (const key of ["id","rootId","roomId"]) assert.equal(present({[key]:"other"}),undefined,key);
});
test("root, first and deep offer structure is distinguished", () => {
  const anchor = Object.freeze({...plan,id:"root",parentId:null,depth:0,brief:"",kind:"anchor"});
  const rootSelection = {...selection,planId:"root"};
  assert.equal(presentPlan(rootSelection,{selection:rootSelection,plan:anchor})?.kind,"anchor");
  assert.equal(present({parentId:"root",depth:1})?.depth,1);
  for (const changes of [{depth:0},{depth:9},{parentId:null},{parentId:"root"},{parentId:"leaf"},{kind:"anchor"},{depth:1},{requesterId:"agent-two"}]) assert.equal(present(changes),undefined);
});
test("finite bounds and literal text validation", () => {
  for (const changes of [{version:-1},{version:9},{deadlineMs:Infinity},{deadlineMs:-1},{deadlineMs:Date.UTC(10000,0,1)},{brief:" "},{brief:"x".repeat(2049)},{brief:"a\u0000b"},{agentId:"agent\n"},{extra:"unrecognized"}]) assert.equal(present(changes),undefined);
  assert.equal(present({brief:"😀".repeat(2048)})?.brief.length,4096);
});
test("require exact frozen records, no getters or foreign read requirements", () => {
  assert.equal(presentPlan(selection,{selection,plan:{...plan}}),undefined);
  for (const requestedReads of [[],Object.freeze([read,read]),Object.freeze([Object.freeze({...read,operation:"artifact.send"})]),Object.freeze(Array(1)),Object.freeze(Array(17).fill(read)),Object.freeze([{...read}])]) assert.equal(present({requestedReads}),undefined);
  let called = false;
  const hostile = Object.freeze({...plan,get brief(){called=true;return "secret";}});
  assert.equal(presentPlan(selection,{selection,plan:hostile}),undefined);
  assert.equal(called,false);
  assert.throws(()=>planSelection({...selection,extra:"unexpected"}));
});
