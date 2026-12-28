import assert from "node:assert/strict";
import test from "node:test";
import { createCommandPalette, LIMITS } from "./model.ts";
import type { Snapshot, Host } from "./model.ts";

const scope = { viewer: "v1", workspace: "w1", revision: "r1", context: "chat" };
const commands = [
  { id: "new", label: "New conversation", description: "Open a chat", available: true, reason: "" },
  { id: "computer", label: "Computer", description: "Open remote controls", available: false, reason: "No granted host" },
  { id: "search", label: "Find café", description: "Search messages <literal>", available: true, reason: "" },
];
function harness(dispatch?: Host["dispatch"]) {
  let current: Snapshot | null = { scope, commands, shortcuts: true };
  const requests: string[] = [];
  const model = createCommandPalette({ current: () => current, dispatch: dispatch ?? (async request => { requests.push(request.commandId); }) });
  model.refresh();
  return { model, requests, set(next: Snapshot | null) { current = next; } };
}

test("visible commands filter literally and keyboard cycles available rows, not disabled rows", async () => {
  const { model, requests } = harness();
  assert.ok(model.open());
  assert.equal(model.view().selectedId, "new");
  assert.ok(model.move(1));
  assert.equal(model.view().selectedId, "search");
  assert.ok(model.move(1));
  assert.equal(model.view().selectedId, "new");
  assert.ok(model.setQuery("CAFE\u0301 <literal>"));
  assert.deepEqual(model.view().rows.map(x => x.id), ["search"]);
  assert.ok(await model.activate());
  assert.deepEqual(requests, ["search"]);
  assert.equal(model.view().open, false);
});

test("unavailable, unlisted or filtered IDs cannot dispatch", async () => {
  const { model, requests } = harness();
  model.open();
  assert.equal(await model.activate("computer"), false);
  assert.equal(await model.activate("hidden"), false);
  model.setQuery("remote");
  assert.equal(model.view().selectedId, null);
  assert.equal(await model.activate("new"), false);
  assert.deepEqual(requests, []);
});

test("exact viewer, workspace, revision and context changes close and clear the old palette", async () => {
  for (const field of ["viewer", "workspace", "revision", "context"] as const) {
    const { model, requests, set } = harness();
    model.open(); model.setQuery("conversation");
    set({ scope: { ...scope, [field]: "changed" }, commands, shortcuts: true });
    assert.equal(await model.activate(), false);
    assert.equal(model.view().open, false);
    assert.equal(model.view().query, "");
    assert.deepEqual(model.view().rows, []);
    assert.deepEqual(requests, []);
  }
});

test("availability and labels altered under the same revision invalidate a stale activation", async () => {
  const { model, requests, set } = harness();
  model.open();
  set({ scope, commands: [ { ...commands[0], available: false, reason: "Revoked" }, ...commands.slice(1) ], shortcuts: true });
  assert.equal(await model.activate(), false);
  assert.deepEqual(requests, []);
});

test("a synchronous observer that revokes authority cannot race the dispatch", async () => {
  const { model, requests, set } = harness();
  model.open();
  model.subscribe(view => { if (view.busy) set(null); });
  assert.equal(await model.activate(), false);
  assert.equal(model.view().scope, null);
  assert.deepEqual(requests, []);
});

test("late completion after revocation is cancelled and cannot reopen or overwrite newer scope", async () => {
  let finish!: () => void;
  let signal: AbortSignal | undefined;
  const { model, set } = harness(async (_, abort) => { signal = abort; await new Promise<void>(resolve => { finish = resolve; }); });
  model.open();
  const result = model.activate();
  assert.equal(await model.activate(), false);
  set({ scope: { ...scope, workspace: "w2" }, commands: [commands[2]], shortcuts: true });
  model.refresh(); model.open();
  assert.equal(signal?.aborted, true);
  finish();
  assert.equal(await result, false);
  assert.equal(model.view().scope?.workspace, "w2");
  assert.equal(model.view().selectedId, "search");
});

test("disconnect requires explicit refresh before reopening even if host still exposes stale state", () => {
  const { model } = harness();
  model.open(); model.disconnect();
  assert.equal(model.open(), false);
  assert.equal(model.view().scope, null);
  assert.deepEqual(model.view().rows, []);
  model.refresh();
  assert.equal(model.open(), true);
});

test("malformed or excessive visible descriptors fail closed", () => {
  const { model, set } = harness();
  for (const list of [[commands[0], commands[0]], [{ ...commands[0], id: "../other" }],
    [{ ...commands[0], label: "x".repeat(LIMITS.label + 1) }],
    [{ ...commands[0], available: false }], [{ ...commands[0], description: "hidden\u202e" }],
    Array.from({ length: LIMITS.commands + 1 }, (_, i) => ({ ...commands[0], id: String(i) }))]) {
    set({ scope, commands: list, shortcuts: true });
    assert.equal(model.refresh(), false);
    assert.equal(model.open(), false);
    assert.deepEqual(model.view().rows, []);
  }
});

test("error is generic and never leaks dispatcher details or retries automatically", async () => {
  let calls = 0;
  const { model } = harness(async () => { calls++; throw new Error("private driver payload"); });
  model.open(); assert.equal(await model.activate(), false);
  assert.equal(model.view().status, "failed");
  assert.equal(calls, 1);
  assert.ok(model.view().open);
  model.dispose();
  assert.equal(model.open(), false);
  assert.equal(await model.activate(), false);
});

test("Greek sigma case variants match the same literal label and description terms",()=>{
  const {model,requests,set}=harness();
  const translated=[
    {id:"label",label:"ΟΣ",description:"Greek label",available:true,reason:""},
    {id:"description",label:"Greek note",description:"ΤΕΛΟΣ",available:true,reason:""},
    {id:"disabled",label:"Σήμα",description:"Unavailable choice",available:false,reason:"No selection"},
    {id:"accent",label:"Find café <literal>",description:"Search [.*]",available:true,reason:""},
  ];
  set({scope,commands:translated,shortcuts:true});assert.equal(model.refresh(),true);assert.equal(model.open(),true);
  for(const query of ["Σ","σ","ς"]){
    assert.equal(model.setQuery(query),true);assert.deepEqual(model.view().rows.map(row=>row.id),["label","description","disabled"]);
    assert.equal(model.view().selectedId,"label");assert.equal(model.move(1),true);assert.equal(model.view().selectedId,"description");assert.equal(model.move(1),true);assert.equal(model.view().selectedId,"label");
  }
  assert.equal(model.setQuery("τελοσ"),true);assert.deepEqual(model.view().rows.map(row=>row.id),["description"]);
  assert.equal(model.setQuery("Σ Greek"),true);assert.deepEqual(model.view().rows.map(row=>row.id),["label","description"]);
  assert.equal(model.setQuery("CAFE\u0301 [.*]"),true);assert.deepEqual(model.view().rows.map(row=>row.id),["accent"]);
  assert.deepEqual(requests,[]);model.dispose();
});
