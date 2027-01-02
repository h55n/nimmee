import assert from "node:assert/strict";
import { test } from "node:test";
import { makeFixture, privateCanary } from "./fixture.ts";
import { startFixture } from "./server.ts";

test("selected native plan, routine and human snapshots use read-only SQLite and expose history only to the owner", t => {
  const f = makeFixture();
  t.after(f.close);
  const rows = f.rows();
  const plan = f.choose("plan")?.read();
  assert.equal(plan?.kind, "plan");
  if (plan?.kind !== "plan") throw new Error("Plan missing");
  assert.equal(plan.value.plan.brief, "Review the sample opening checklist. Treat <b>fixture markup</b> as text.");
  assert.equal(plan.value.plan.id, plan.value.selection.planId);
  assert.equal(plan.value.plan.kind, "offer");
  const routine = f.choose("routine")?.read();
  assert.equal(routine?.kind, "routine");
  if (routine?.kind !== "routine") throw new Error("Routine missing");
  assert.equal(routine.value.preview.hypothetical, true);
  assert.equal(routine.value.preview.kind, "due");
  assert.equal(routine.value.preview.candidateSlots.length, 3);
  assert.equal(routine.value.preview.revision, routine.value.selection.binding.expectedRevision);

  const owner = f.choose("human-owner")?.read();
  assert.equal(owner?.kind, "human");
  if (owner?.kind !== "human") throw new Error("Owner missing");
  assert.equal(owner.value.inspection.task.revision, 2);
  assert.deepEqual(owner.value.history?.map(x => [x.revision, x.state]), [[1, "offered"], [2, "accepted"]]);
  assert.doesNotMatch(JSON.stringify(owner), new RegExp(privateCanary));
  for (const key of ["assignmentEvidence", "completionEvidence", "requesterId", "roomId"]) assert.ok(!Object.hasOwn(owner.value.inspection.task, key));
  const assignee = f.choose("human-assignee")?.read();
  assert.equal(assignee?.kind, "human");
  if (assignee?.kind !== "human") throw new Error("Assignee missing");
  assert.equal(assignee.value.history, null);
  assert.deepEqual(f.reads(), { planReads: 2, routineFences: 3, humanReads: 4, historyReads: 1 });
  assert.deepEqual(f.rows(), rows);
});

test("actual owner history is the latest contiguous bounded page ending at the selected revision", t => {
  const f = makeFixture();
  t.after(f.close);
  for (let i = 2; i < 70; i++) f.mutateHuman();
  const rows = f.rows();
  const selected = f.choose("human-owner")?.read();
  assert.equal(selected?.kind, "human");
  if (selected?.kind !== "human") throw new Error("Owner missing");
  assert.equal(selected.value.inspection.task.revision, 70);
  assert.deepEqual(selected.value.history?.map(row => row.revision), Array.from({ length: 64 }, (_, i) => i + 7));
  assert.equal(selected.value.history?.at(-1)?.state, selected.value.inspection.task.state);
  assert.deepEqual(f.rows(), rows);
});

test("switch-away-and-back, loss, revocation and reconnect permanently retire previous capabilities", t => {
  const f = makeFixture();
  t.after(f.close);
  const first = f.choose("plan"), interim = f.choose("routine"), last = f.choose("plan");
  assert.ok(first && interim && last);
  assert.equal(first.read(), null);
  assert.equal(interim.read(), null);
  assert.equal(last.read()?.kind, "plan");
  f.lose();
  assert.equal(last.read(), null);
  assert.equal(f.choose("plan"), null);
  f.reconnect();
  assert.equal(last.read(), null);
  assert.equal(f.host.begin(), null);
  const fresh = f.choose("routine");
  assert.ok(fresh);
  f.revoke();
  assert.equal(fresh.read(), null);
  assert.equal(f.choose("routine"), null);
  f.reconnect();
  assert.equal(f.choose("routine"), null);
  f.deny(false);
  assert.equal(f.choose("routine")?.read()?.kind, "routine");
});

test("selection changes within native reads cannot disclose, including reentrant switch to an identical plan", t => {
  const f = makeFixture();
  t.after(f.close);
  const original = f.choose("plan");
  let fresh: typeof original = null;
  f.onPlanRead(() => {
    f.onPlanRead(undefined);
    fresh = f.choose("plan");
  });
  assert.ok(original);
  assert.equal(original.read(), null);
  assert.equal(f.reads().planReads, 1);
  assert.equal((fresh as typeof original | null)?.read()?.kind, "plan");

  const plan = f.selection("plan");
  if (plan.kind !== "plan") throw new Error("Plan unavailable");
  f.replaceSelection({ ...plan, version: 1 });
  assert.equal(f.host.begin()?.read(), null);
  f.replaceSelection({ ...plan, selected: { ...plan.selected, hostId: "other-host" } });
  assert.equal(f.host.begin()?.read(), null);
  f.replaceSelection(new Proxy(plan, { getOwnPropertyDescriptor() { throw new Error("must not run"); } }));
  assert.equal(f.host.begin(), null);
});

test("native denial and changed saved versions fail closed instead of reusing prior views", t => {
  const f = makeFixture();
  t.after(f.close);
  for (const choice of ["plan", "routine", "human-owner"] as const) {
    const held = f.choose(choice);
    assert.ok(held);
    f.deny(true);
    assert.equal(held.read(), null);
    f.deny(false);
    assert.equal(held.read(), null);
    assert.ok(f.choose(choice)?.read());
  }
  const previousRoutine = f.choose("routine");
  f.mutateRoutine();
  assert.equal(previousRoutine?.read(), null);
  const nextRoutine = f.choose("routine")?.read();
  assert.equal(nextRoutine?.kind === "routine" ? nextRoutine.value.preview.kind : undefined, "paused");

  const previousHuman = f.choose("human-owner");
  assert.ok(previousHuman);
  f.afterHistory(() => {
    f.afterHistory(undefined);
    f.mutateHuman();
  });
  assert.equal(previousHuman.read(), null);
  const refreshed = f.choose("human-owner")?.read();
  assert.equal(refreshed?.kind === "human" ? refreshed.value.inspection.task.state : undefined, "blocked");
  assert.deepEqual(refreshed?.kind === "human" ? refreshed.value.history?.map(row => row.revision) : undefined, [1, 2, 3]);
});

test("actual loopback fixture holds stale in-flight reads and refuses wrong session, origin, revision and action", async t => {
  const server = await startFixture();
  t.after(server.close);
  const { url, session } = server;
  let page = "";
  async function document() {
    const response = await fetch(url + "/", { headers: { "x-nimmee-fixture-session": session } });
    assert.equal(response.status, 200);
    const admitted = (await response.text()).match(/name="fixture-page" content="([a-f0-9-]+)"/u)?.[1];
    assert.ok(admitted);
    return admitted;
  }
  const headers = (order: number, credential: string = session, id = page) => ({
    "x-nimmee-fixture-session": credential, "x-inspector-page": id, "x-inspector-sequence": String(order),
  });
  const open = (order: number, choice: string, origin = url) => fetch(url + "/fixture/select",
    { method: "POST", headers: { ...headers(order), "x-inspector-choice": choice, origin } });
  const read = (order: number, credential?: string, id?: string) => fetch(url + "/fixture/read", { headers: headers(order, credential, id) });
  const rows = server.fixture.rows();
  assert.equal((await fetch(url + "/")).status, 403);
  assert.equal((await open(1, "plan")).status, 403);
  page = await document();
  assert.equal((await read(1, "different-local-session")).status, 403);
  assert.equal((await open(1, "plan", "http://127.0.0.1:1")).status, 403);
  assert.equal((await open(1, "arbitrary-record")).status, 403);
  assert.equal((await open(1, "plan")).status, 200);
  assert.equal((await read(2)).status, 403);
  assert.equal((await open(1, "human-owner")).status, 403);
  assert.deepEqual(server.fixture.reads(), { planReads: 0, routineFences: 0, humanReads: 0, historyReads: 0 });

  let release!: () => void, entering!: () => void;
  const entered = new Promise<void>(resolve => { entering = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  server.beforeRead(async () => { entering(); await gate; });
  const stale = read(1);
  try {
    await entered;
    assert.equal((await open(2, "human-owner")).status, 200);
  } finally { server.beforeRead(undefined); release(); }
  assert.equal((await stale).status, 403);
  assert.equal(server.fixture.reads().planReads, 0);
  const latest = await read(2);
  assert.equal(latest.status, 200);
  assert.match(latest.headers.get("cache-control") ?? "", /no-store/u);
  assert.doesNotMatch(await latest.text(), new RegExp(privateCanary));
  assert.equal((await open(3, "revoke")).status, 200);
  assert.equal((await read(2)).status, 403);
  assert.equal((await open(4, "plan")).status, 403);
  assert.equal((await open(5, "reconnect")).status, 200);
  assert.equal((await read(5)).status, 403);
  assert.equal((await open(6, "plan")).status, 403);
  server.fixture.deny(false);
  assert.equal((await open(7, "plan")).status, 200);
  assert.equal((await read(7)).status, 200);
  const previousPage = page;
  page = await document();
  assert.notEqual(page, previousPage);
  assert.equal((await read(7, session, previousPage)).status, 403);
  assert.equal((await read(1)).status, 403);
  assert.equal((await open(1, "plan")).status, 200);
  assert.equal((await read(1)).status, 200);
  assert.deepEqual(server.fixture.rows(), rows);
});

test("explicit loopback task refresh retires the old revision and checks the same actor's current native view", async t => {
  const server = await startFixture();
  t.after(server.close);
  const { url, session, fixture } = server;
  const document = await fetch(url + "/", { headers: { "x-nimmee-fixture-session": session } });
  const page = (await document.text()).match(/name="fixture-page" content="([a-f0-9-]+)"/u)?.[1];
  assert.ok(page);
  const headers = (sequence: number) => ({
    "x-nimmee-fixture-session": session, "x-inspector-page": page, "x-inspector-sequence": String(sequence),
  });
  const select = (sequence: number, choice: string) => fetch(url + "/fixture/select", {
    method: "POST", headers: { ...headers(sequence), "x-inspector-choice": choice, origin: url },
  });
  const read = (sequence: number) => fetch(url + "/fixture/read", { headers: headers(sequence) });
  assert.equal((await select(1, "refresh-task")).status, 403, "No implicit task selection");
  assert.equal((await select(2, "human-owner")).status, 200);
  assert.equal((await read(2)).status, 200);
  fixture.mutateHuman();
  const rows = fixture.rows();
  const refreshed = await select(3, "refresh-task");
  assert.equal(refreshed.status, 200);
  assert.equal(await refreshed.json(), null, "Selection acknowledgement contains no task metadata");
  assert.equal((await read(2)).status, 403);
  const snapshot = await read(3);
  assert.equal(snapshot.status, 200);
  const value = await snapshot.json() as { value: { inspection: { task: { revision: number; state: string } }; history: { revision: number; state: string }[] } };
  assert.deepEqual(value.value.history?.map(row => [row.revision, row.state]), [[1, "offered"], [2, "accepted"], [3, "blocked"]]);
  assert.equal(value.value.inspection.task.revision, value.value.history.at(-1)?.revision);
  assert.equal(value.value.inspection.task.state, value.value.history.at(-1)?.state);
  assert.deepEqual(fixture.rows(), rows);

  assert.equal((await select(4, "human-assignee")).status, 200);
  assert.equal((await read(4)).status, 200);
  fixture.reassignHuman();
  const reassignedRows = fixture.rows(), beforeDenied = fixture.reads();
  assert.equal((await select(5, "refresh-task")).status, 200);
  const denied = await read(5);
  assert.equal(denied.status, 403);
  assert.deepEqual(await denied.json(), { code: "unavailable" });
  assert.equal(fixture.reads().historyReads, beforeDenied.historyReads);
  assert.equal((await read(4)).status, 403);
  assert.deepEqual(fixture.rows(), reassignedRows);

  assert.equal((await select(6, "human-owner")).status, 200);
  assert.equal((await read(6)).status, 200);
  assert.equal((await select(7, "refresh-task")).status, 200);
  let release!: () => void, entered!: () => void;
  const holding = new Promise<void>(resolve => { release = resolve; });
  const started = new Promise<void>(resolve => { entered = resolve; });
  server.beforeRead(async () => { entered(); await holding; });
  const stale = read(7);
  const beforeSwitch = fixture.reads();
  try {
    await started;
    assert.equal((await select(8, "plan")).status, 200);
  } finally { server.beforeRead(undefined); release(); }
  assert.equal((await stale).status, 403);
  assert.deepEqual(fixture.reads(), beforeSwitch, "Superseded refresh performs no native reads");
  assert.equal((await read(8)).status, 200);
  assert.equal((await select(9, "refresh-task")).status, 403, "A plan cannot be refreshed as a task");
  assert.equal((await read(8)).status, 403);
  assert.equal((await select(10, "human-owner")).status, 200);
  assert.equal((await select(12, "refresh-task")).status, 403, "No rebinding to a different predecessor");
  assert.equal((await read(10)).status, 403);
  assert.equal((await select(13, "human-owner")).status, 200);
  assert.equal((await select(14, "refresh-task")).status, 200);
  fixture.deny(true);
  assert.equal((await read(14)).status, 403);
  fixture.deny(false);
  assert.equal((await select(15, "refresh-task")).status, 403, "Refusal retires the task until explicit reselection");
  assert.equal((await read(15)).status, 403);
  assert.equal((await select(16, "human-owner")).status, 200);
  assert.equal((await read(16)).status, 200);
  assert.deepEqual(fixture.rows(), reassignedRows);
});

test("explicit loopback plan refresh uses the exact selected current authorized version", async t => {
  const server = await startFixture();
  t.after(server.close);
  const { url, session, fixture } = server;
  const document = await fetch(url + "/", { headers: { "x-nimmee-fixture-session": session } });
  const page = (await document.text()).match(/name="fixture-page" content="([a-f0-9-]+)"/u)?.[1];
  assert.ok(page);
  const headers = (sequence: number) => ({
    "x-nimmee-fixture-session": session, "x-inspector-page": page, "x-inspector-sequence": String(sequence),
  });
  const select = (sequence: number, choice: string) => fetch(url + "/fixture/select", {
    method: "POST", headers: { ...headers(sequence), "x-inspector-choice": choice, origin: url },
  });
  const read = (sequence: number) => fetch(url + "/fixture/read", { headers: headers(sequence) });
  assert.equal((await select(1, "refresh-plan")).status, 403, "No implicit plan selection");
  assert.equal((await select(2, "plan")).status, 200);
  const old = await read(2);
  assert.equal(old.status, 200);
  const prior = await old.json();
  assert.equal(prior.value.plan.version, 0);
  fixture.mutatePlan();
  const rows = fixture.rows();
  const refreshed = await select(3, "refresh-plan");
  assert.equal(refreshed.status, 200);
  assert.equal(await refreshed.json(), null, "Selection acknowledgement contains no plan metadata");
  assert.equal((await read(2)).status, 403);
  const fresh = await read(3);
  assert.equal(fresh.status, 200);
  const current = await fresh.json();
  assert.deepEqual(current, { ...prior, value: { ...prior.value, plan: { ...prior.value.plan, version: 1 } } });
  assert.deepEqual(fixture.rows(), rows);

  assert.equal((await select(4, "refresh-plan")).status, 200);
  let release!: () => void, entered!: () => void;
  const holding = new Promise<void>(resolve => { release = resolve; });
  const started = new Promise<void>(resolve => { entered = resolve; });
  server.beforeRead(async () => { entered(); await holding; });
  const stale = read(4);
  const beforeSwitch = fixture.reads();
  try {
    await started;
    assert.equal((await select(5, "human-owner")).status, 200);
  } finally { server.beforeRead(undefined); release(); }
  assert.equal((await stale).status, 403);
  assert.deepEqual(fixture.reads(), beforeSwitch, "Superseded plan refresh performs no native reads");
  assert.equal((await read(5)).status, 200);
  assert.equal((await select(6, "refresh-plan")).status, 403, "A task cannot be refreshed as a plan");
  assert.equal((await read(5)).status, 403);

  assert.equal((await select(7, "plan")).status, 200);
  assert.equal((await read(7)).status, 200);
  assert.equal((await select(8, "refresh-plan")).status, 200);
  fixture.mutatePlan();
  const nextRows = fixture.rows();
  const changed = await read(8);
  assert.equal(changed.status, 403);
  assert.deepEqual(await changed.json(), { code: "unavailable" }, "Plan version drift after refresh binding is refused");
  assert.equal((await read(7)).status, 403);
  assert.equal((await select(9, "refresh-plan")).status, 403, "Refusal retires the plan until explicit reselection");
  assert.equal((await read(9)).status, 403);
  assert.equal((await select(10, "plan")).status, 200);
  assert.equal((await (await read(10)).json()).value.plan.version, 2);

  const plan = fixture.selection("plan");
  if (plan.kind !== "plan") throw new Error("Plan missing");
  fixture.replaceSelection({ ...plan, selected: { ...plan.selected, roomId: "foreign-room" } });
  assert.equal((await select(11, "refresh-plan")).status, 403, "Refresh cannot adopt changed scope");
  assert.equal((await read(10)).status, 403);
  assert.equal((await select(12, "plan")).status, 200);
  assert.equal((await read(12)).status, 200);
  assert.equal((await select(14, "refresh-plan")).status, 403, "No repinning to a different predecessor");
  assert.equal((await read(12)).status, 403);

  assert.equal((await select(15, "plan")).status, 200);
  assert.equal((await read(15)).status, 200);
  assert.equal((await select(16, "refresh-plan")).status, 200);
  fixture.onPlanRead(() => { fixture.onPlanRead(undefined); fixture.deny(true); });
  const denied = await read(16);
  assert.equal(denied.status, 403);
  assert.deepEqual(await denied.json(), { code: "unavailable" });
  assert.equal((await read(15)).status, 403);
  fixture.deny(false);
  assert.equal((await select(17, "plan")).status, 200);
  assert.equal((await select(18, "refresh-plan")).status, 200);
  let successor: ReturnType<typeof fixture.choose> = null;
  fixture.onPlanRead(() => {
    fixture.onPlanRead(undefined);
    successor = fixture.choose("plan");
  });
  assert.equal((await read(18)).status, 403);
  assert.equal((successor as ReturnType<typeof fixture.choose>)?.read()?.kind, "plan", "Refused stale wrapper does not retire a newer trusted selection");
  assert.deepEqual(fixture.rows(), nextRows);
});
