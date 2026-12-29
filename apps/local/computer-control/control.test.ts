import test from "node:test";
import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { createComputerControl } from "./control.ts";
import type { Computer, ControlDriver, ControlOptions, ControlResult, Ticket, VerifiedAccess } from "./control.ts";

const computer: Computer = {
  workspaceId: "fixture-workspace",
  hostId: "fixture-host",
  computerId: "fixture-display",
  volume: "fixture-volume",
  agentId: "fixture-agent",
};
const agent = "fixture-agent-session";
const human = "fixture-human-session";
const other = "fixture-other-session";
const reconnect = "fixture-human-reconnected";
const click = { kind: "click", x: 6, y: 7, button: "primary" } as const;

function gate<T>() {
  let open: (value: T) => void = () => { throw new Error("Fixture gate not initialized."); };
  let reject: (reason: unknown) => void = () => { throw new Error("Fixture gate not initialized."); };
  const promise = new Promise<T>((resolve, fail) => { open = resolve; reject = fail; });
  return { open, reject, promise };
}

function value<T>(result: ControlResult<T>): T {
  assert.equal(result.ok, true, JSON.stringify(result, (_, item: unknown) => typeof item === "bigint" ? String(item) : item));
  if (!result.ok) throw new Error("Expected successful control result.");
  return result.value;
}

type FixtureControls = {
  stopAgent?: () => Promise<void> | void;
  suspendObservation?: () => Promise<void> | void;
  drainInput?: () => Promise<void> | void;
  sendInput?: (event: Parameters<ControlDriver["sendInput"]>[0], ticket: Ticket) => Promise<void> | void;
  readFrame?: ControlDriver["readFrame"];
  receipt?: (ticket: Ticket) => ReturnType<ControlDriver["sendInput"]>;
};

function fixture(overrides: FixtureControls = {}, timeoutMs = 500, target = computer) {
  const sent: Array<{ generation: bigint; kind: string }> = [];
  const steps: string[] = [];
  const denied = new Set<string>();
  let clock = 10_000;
  let proof: Computer = target;
  let expiry = clock + 1000;
  const rawFrame = Uint8Array.of(25, 35, 45);
  const verify: ControlOptions["verify"] = (credential, _, operation) => {
    if (denied.has(credential) || ![agent, human, other, reconnect].includes(credential)) return null;
    const role = credential === agent ? "agent" : "human";
    const principalId = credential === agent ? computer.agentId : credential === other ? "viewer-2" : "viewer-1";
    return { role, principalId, sessionId: credential, computer: proof, operation, expiresAtMs: expiry };
  };
  const driver: ControlDriver = {
    async stopAgent(): Promise<"stopped"> { steps.push("stop"); await overrides.stopAgent?.(); return "stopped"; },
    async suspendObservation(): Promise<"suspended"> { steps.push("suspend"); await overrides.suspendObservation?.(); return "suspended"; },
    async drainInput(): Promise<"drained"> { steps.push("drain"); await overrides.drainInput?.(); return "drained"; },
    async sendInput(event, ticket) {
      sent.push({ generation: ticket.generation, kind: event.kind });
      await overrides.sendInput?.(event, ticket);
      return overrides.receipt?.(ticket) ?? { state: "settled", ticket };
    },
    readFrame(ticket) { steps.push("capture"); return overrides.readFrame?.(ticket) ?? rawFrame; },
  };
  const broker = createComputerControl({ computer: target, driver, verify, timeoutMs, now: () => clock });
  const { client } = broker;
  return {
    ...broker, steps, sent, denied, rawFrame,
    ticket: () => value(client.inspect(human)).ticket,
    phase: () => value(client.inspect(human)).phase,
    setProof: (scope: Computer) => { proof = scope; },
    expire: () => { clock = expiry; },
    renew: () => { expiry = clock + 1000; },
  };
}

test("authorize exact workspace, host and device before reaching the driver", async () => {
  const fx = fixture();
  const stamp = fx.ticket();
  for (const scope of [
    { ...computer, hostId: "another-host" },
    { ...computer, computerId: "another-display" },
    { ...computer, workspaceId: "another-workspace" },
    { ...computer, volume: "another-volume" },
    { ...computer, agentId: "another-agent" },
  ]) {
    fx.setProof(scope);
    assert.deepEqual(fx.client.inspect(human), { ok: false, reason: "denied" });
    assert.deepEqual(await fx.client.input(agent, stamp, click), { ok: false, reason: "denied" });
  }
  fx.setProof(computer);
  assert.deepEqual(await fx.client.input("unknown", stamp, click), { ok: false, reason: "denied" });
  fx.expire();
  assert.deepEqual(await fx.client.take(human, stamp), { ok: false, reason: "denied" });
  assert.deepEqual(fx.sent, []);
  assert.deepEqual(fx.steps, []);
});

test("require a matching operation and assigned agent in the verified proof", async () => {
  const driver: ControlDriver = {
    stopAgent: () => "stopped", suspendObservation: () => "suspended", drainInput: () => "drained",
    sendInput() { assert.fail("Wrong grant reached driver."); },
    readFrame() { assert.fail("Wrong grant reached capture."); },
  };
  let claim: VerifiedAccess = {
    role: "agent", principalId: "not-the-assigned-agent", sessionId: agent, computer,
    operation: "input", expiresAtMs: 20_000,
  };
  const { client } = createComputerControl({ computer, driver, verify: () => claim, now: () => 10_000 });
  const expected = { volume: computer.volume, generation: 0n };
  assert.deepEqual(await client.input(agent, expected, click), { ok: false, reason: "denied" });
  claim = { ...claim, principalId: computer.agentId, operation: "inspect" };
  assert.deepEqual(await client.input(agent, expected, click), { ok: false, reason: "denied" });
});

test("take fences immediately, stops observation and waits for driver drain", async () => {
  const stopped = gate<void>();
  const suspended = gate<void>();
  const drained = gate<void>();
  const drainCalled = gate<void>();
  const fx = fixture({
    stopAgent: () => stopped.promise,
    suspendObservation: () => suspended.promise,
    drainInput() { drainCalled.open(); return drained.promise; },
  });
  const old = fx.ticket();
  const takeover = fx.client.take(human, old);
  assert.equal(fx.phase(), "draining");
  assert.equal(fx.ticket().generation, old.generation + 1n);
  assert.deepEqual(await fx.client.input(agent, old, click), { ok: false, reason: "stale" });
  assert.deepEqual(await fx.client.input(human, fx.ticket(), click), { ok: false, reason: "unavailable" });
  assert.deepEqual(await fx.client.observe(agent, fx.ticket()), { ok: false, reason: "unavailable" });
  assert.deepEqual(fx.steps, ["suspend", "stop"]);
  stopped.open();
  await Promise.resolve();
  assert.deepEqual(fx.steps, ["suspend", "stop"]);
  suspended.open();
  await drainCalled.promise;
  assert.equal(fx.phase(), "draining");
  drained.open();
  assert.equal(value(await takeover).phase, "human");
  assert.deepEqual(fx.steps, ["suspend", "stop", "drain"]);
});

test("route five bounded input kinds only to the exclusive human session", async () => {
  const fx = fixture();
  const old = fx.ticket();
  assert.deepEqual(await fx.client.take(agent, old), { ok: false, reason: "denied" });
  const shared = value(await fx.client.take(human, old)).ticket;
  assert.deepEqual(await fx.client.input(other, shared, click), { ok: false, reason: "unavailable" });
  assert.deepEqual(await fx.client.input(reconnect, shared, click), { ok: false, reason: "unavailable" });
  assert.deepEqual(await fx.client.input(agent, shared, click), { ok: false, reason: "unavailable" });
  assert.deepEqual(await fx.client.observe(agent, shared), { ok: false, reason: "unavailable" });
  const events = [
    click,
    { ...click, kind: "drag", toX: 14, toY: 15 },
    { kind: "scroll", x: 1, y: 2, dx: -14, dy: 20 },
    { kind: "key", code: "KeyA", modifiers: ["Shift"] },
    { kind: "text", text: "Sample 入力" },
  ];
  for (const event of events) value(await fx.client.input(human, shared, event));
  assert.deepEqual(fx.sent, events.map(({ kind }) => ({ kind, generation: shared.generation })));
  assert.ok(!fx.steps.includes("capture"));
});

test("releasing drains pending human input before a fresh agent generation", async () => {
  const pending = gate<void>();
  const fx = fixture({ sendInput: () => pending.promise });
  const stamp = value(await fx.client.take(human, fx.ticket())).ticket;
  const admitted = fx.client.input(human, stamp, click);
  const reset = fx.client.release(human, stamp);
  assert.equal(fx.phase(), "draining");
  assert.deepEqual(await fx.client.input(agent, fx.ticket(), click), { ok: false, reason: "unavailable" });
  assert.deepEqual(await fx.client.input(human, stamp, click), { ok: false, reason: "stale" });
  pending.open();
  value(await admitted);
  const returned = value(await reset);
  assert.equal(returned.phase, "agent");
  assert.equal(returned.ticket.generation, stamp.generation + 1n);
  value(await fx.client.input(agent, returned.ticket, click));
  assert.equal(fx.sent.length, 2);
});

test("disconnect locks; only an explicit release by the verified human can reopen", async () => {
  const fx = fixture();
  const stamp = value(await fx.client.take(human, fx.ticket())).ticket;
  assert.equal(fx.lifecycle.humanDisconnected(other, stamp), false);
  assert.equal(fx.lifecycle.humanDisconnected(human, stamp), true);
  assert.equal(fx.phase(), "locked");
  assert.equal(fx.lifecycle.humanDisconnected(human, stamp), false);
  assert.deepEqual(await fx.client.input(agent, fx.ticket(), click), { ok: false, reason: "unavailable" });
  assert.deepEqual(await fx.client.release(other, fx.ticket()), { ok: false, reason: "denied" });
  const locked = fx.ticket();
  fx.denied.add(human);
  assert.deepEqual(await fx.client.release(human, locked), { ok: false, reason: "denied" });
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(value(await fx.client.release(reconnect, locked)).phase, "agent");
});

test("disconnect during handoff prevents a late human grant", async () => {
  const stopped = gate<void>();
  const fx = fixture({ stopAgent: () => stopped.promise });
  const old = fx.ticket();
  const take = fx.client.take(human, old);
  assert.equal(fx.lifecycle.humanDisconnected(human, old), true);
  stopped.open();
  assert.deepEqual(await take, { ok: false, reason: "stale" });
  assert.equal(fx.phase(), "locked");
  assert.deepEqual(await fx.client.input(human, fx.ticket(), click), { ok: false, reason: "unavailable" });
});

test("revoke and volume close fence outstanding work and former tickets", async () => {
  const stopped = gate<void>();
  const fx = fixture({ stopAgent: () => stopped.promise });
  const old = fx.ticket();
  const take = fx.client.take(human, old);
  fx.lifecycle.revoke();
  assert.equal(fx.phase(), "locked");
  fx.lifecycle.close();
  stopped.open();
  assert.deepEqual(await take, { ok: false, reason: "stale" });
  assert.equal(fx.phase(), "closed");
  assert.deepEqual(await fx.client.release(human, fx.ticket()), { ok: false, reason: "unavailable" });
  const replacement = fixture({}, 500, { ...computer, volume: "replacement-volume" });
  assert.deepEqual(await replacement.client.input(agent, old, click), { ok: false, reason: "stale" });
  assert.deepEqual(replacement.sent, []);
});

test("fresh authority is required after draining even when the caller was initially allowed", async () => {
  const drained = gate<void>();
  const fx = fixture({ drainInput: () => drained.promise });
  const take = fx.client.take(human, fx.ticket());
  fx.denied.add(human);
  drained.open();
  assert.deepEqual(await take, { ok: false, reason: "denied" });
  fx.denied.delete(human);
  assert.equal(fx.phase(), "locked");
  assert.deepEqual(await fx.client.input(human, fx.ticket(), click), { ok: false, reason: "unavailable" });
});

test("failed suspension locks without leaking device errors or bypassing the drain", async () => {
  const fx = fixture({ suspendObservation() { throw new Error("private driver detail"); } });
  assert.deepEqual(await fx.client.take(human, fx.ticket()), { ok: false, reason: "driver_failed" });
  assert.equal(fx.phase(), "locked");
  assert.deepEqual(fx.steps, ["suspend", "stop", "drain"]);
  assert.deepEqual(fx.sent, []);
});

test("timed-out quiescence stays fenced until old driver work settles", async () => {
  const pending = gate<void>();
  const fx = fixture({ suspendObservation: () => pending.promise }, 20);
  assert.deepEqual(await fx.client.take(human, fx.ticket()), { ok: false, reason: "timed_out" });
  const stamp = fx.ticket();
  assert.equal(fx.phase(), "locked");
  assert.deepEqual(await fx.client.release(human, stamp), { ok: false, reason: "busy" });
  assert.deepEqual(await fx.client.input(agent, stamp, click), { ok: false, reason: "unavailable" });
  pending.open();
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(value(await fx.client.release(human, stamp)).phase, "agent");
});

test("malformed input is rejected without touching the real driver entry", async () => {
  const fx = fixture();
  const raw = Object.defineProperty({ ...click }, "x", {
    get() { assert.fail("Input validation invoked a getter."); },
  });
  const cases = [
    null, raw, { ...click, x: -1 }, { ...click, secret: "synthetic extra property" },
    { ...click, y: Infinity }, { ...click, y: 1.2 }, { ...click, button: "unknown" },
    { kind: "scroll", x: 0, y: 0, dx: 0, dy: 0 }, { kind: "key", code: "KeyA", modifiers: ["Shift", "Shift"] },
    { kind: "key", code: "KeyA", modifiers: Array(1) }, { kind: "text", text: "".padEnd(4097, "x") },
    { kind: "text", text: "null\0character" }, { kind: "text", text: "" }, { kind: "unknown" },
  ];
  for (const item of cases) {
    assert.deepEqual(await fx.client.input(agent, fx.ticket(), item), { ok: false, reason: "invalid_input" });
  }
  assert.deepEqual(fx.sent, []);
});

test("input failure stays uncertain, locks and is never retried", async () => {
  const fx = fixture({ sendInput() { throw new Error("private error"); } });
  const stamp = fx.ticket();
  assert.deepEqual(await fx.client.input(agent, stamp, click), { ok: false, reason: "input_unknown" });
  assert.equal(fx.phase(), "locked");
  assert.deepEqual(await fx.client.input(agent, stamp, click), { ok: false, reason: "stale" });
  assert.equal(fx.sent.length, 1);
});

test("pending driver input is not queued and takeover waits for it", async () => {
  const pending = gate<void>();
  const fx = fixture({ sendInput: () => pending.promise });
  const stamp = fx.ticket();
  const sent = fx.client.input(agent, stamp, click);
  assert.deepEqual(await fx.client.input(agent, stamp, click), { ok: false, reason: "busy" });
  const take = fx.client.take(human, stamp);
  assert.equal(fx.phase(), "draining");
  await Promise.resolve();
  assert.ok(!fx.steps.includes("drain"));
  pending.open();
  value(await sent);
  assert.equal(value(await take).phase, "human");
  assert.equal(fx.sent.length, 1);
});

test("late frame never reaches the model after protection starts", async () => {
  const frame = gate<Uint8Array>();
  const fx = fixture({ readFrame: () => frame.promise });
  const old = fx.ticket();
  const observation = fx.client.observe(agent, old);
  const handoff = fx.client.take(human, old);
  assert.equal(fx.phase(), "draining");
  assert.deepEqual(await fx.client.observe(agent, fx.ticket()), { ok: false, reason: "unavailable" });
  frame.open(Uint8Array.of(14, 15, 16));
  assert.deepEqual(await observation, { ok: false, reason: "stale" });
  assert.equal(value(await handoff).phase, "human");
});

test("ordinary frames return an independent copy and expire on lost access", async () => {
  const fx = fixture();
  const frame = value(await fx.client.observe(agent, fx.ticket()));
  frame[0] = 0;
  assert.deepEqual([...fx.rawFrame], [25, 35, 45]);
  const later = gate<Uint8Array>();
  const second = fixture({ readFrame: () => later.promise });
  const delayed = second.client.observe(agent, second.ticket());
  second.expire();
  later.open(Uint8Array.of(9));
  assert.deepEqual(await delayed, { ok: false, reason: "denied" });
  second.renew();
  assert.equal(second.phase(), "agent");
});

test("concurrent take requests cannot create two human controllers", async () => {
  const stop = gate<void>();
  const fx = fixture({ stopAgent: () => stop.promise });
  const stamp = fx.ticket();
  const assigned = fx.client.take(human, stamp);
  assert.deepEqual(await fx.client.take(other, stamp), { ok: false, reason: "stale" });
  assert.deepEqual(await fx.client.take(other, fx.ticket()), { ok: false, reason: "busy" });
  stop.open();
  const lease = value(await assigned);
  assert.deepEqual(await fx.client.input(other, lease.ticket, click), { ok: false, reason: "unavailable" });
});

test("capture errors and empty data fail closed", async () => {
  const fx = fixture({ readFrame: () => new Uint8Array() });
  assert.deepEqual(await fx.client.observe(agent, fx.ticket()), { ok: false, reason: "driver_failed" });
  assert.equal(fx.phase(), "locked");
});

test("a forged ticket accessor never invokes client code", async () => {
  const fx = fixture();
  const forged: Ticket = Object.defineProperty({ generation: 0n, volume: computer.volume }, "volume", {
    get() { assert.fail("Ticket validation invoked a getter."); },
  });
  assert.deepEqual(await fx.client.input(agent, forged, click), { ok: false, reason: "stale" });
  assert.deepEqual(fx.sent, []);
});

test("a wrong-generation device acknowledgement cannot complete a concurrent handoff", async () => {
  const pending = gate<void>();
  const fx = fixture({
    sendInput: () => pending.promise,
    receipt: ticket => ({ state: "settled", ticket: { ...ticket, generation: ticket.generation + 1n } }),
  });
  const stamp = fx.ticket();
  const dispatch = fx.client.input(agent, stamp, click);
  const takeover = fx.client.take(human, stamp);
  pending.open();
  assert.deepEqual(await dispatch, { ok: false, reason: "input_unknown" });
  assert.deepEqual(await takeover, { ok: false, reason: "driver_failed" });
  assert.equal(fx.phase(), "locked");
});

test("revocation during frame snapshot never returns protected bytes", async () => {
  const frame = Uint8Array.of(1, 2);
  const fx = fixture({ readFrame: () => frame });
  Object.defineProperty(frame, "byteLength", {
    get() { fx.lifecycle.revoke(); return 2; },
  });
  assert.deepEqual(await fx.client.observe(agent, fx.ticket()), { ok: false, reason: "stale" });
  assert.equal(fx.phase(), "locked");
});

const driverDeadlineMs = 100;
function blockPastDriverDeadline() {
  const before = performance.now();
  const sleeper = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT));
  assert.equal(Atomics.wait(sleeper, 0, 0, 250), "timed-out");
  assert.ok(performance.now() - before >= driverDeadlineMs);
}

test("a synchronous late input acknowledgement is uncertain and never retries", async () => {
  const fx = fixture({ sendInput: blockPastDriverDeadline }, driverDeadlineMs);
  const stamp = fx.ticket();
  assert.deepEqual(await fx.client.input(agent, stamp, click), { ok: false, reason: "input_unknown" });
  assert.equal(fx.phase(), "locked");
  assert.deepEqual(fx.sent, [{ generation: stamp.generation, kind: "click" }]);
  assert.deepEqual(await fx.client.input(agent, stamp, click), { ok: false, reason: "stale" });
  assert.deepEqual(await fx.client.input(agent, fx.ticket(), click), { ok: false, reason: "unavailable" });
  assert.equal(fx.sent.length, 1);
});

test("a synchronous late frame is not released and the broker locks", async () => {
  let captures = 0;
  const fx = fixture({ readFrame() { captures++; blockPastDriverDeadline(); return Uint8Array.of(7, 8); } }, driverDeadlineMs);
  const stamp = fx.ticket();
  assert.deepEqual(await fx.client.observe(agent, stamp), { ok: false, reason: "driver_failed" });
  assert.equal(fx.phase(), "locked");
  assert.deepEqual(await fx.client.observe(agent, stamp), { ok: false, reason: "stale" });
  assert.deepEqual(await fx.client.observe(agent, fx.ticket()), { ok: false, reason: "unavailable" });
  assert.equal(captures, 1);
});

test("synchronous quiescence that settles after the deadline cannot grant human control", async () => {
  const fx = fixture({ stopAgent: blockPastDriverDeadline }, driverDeadlineMs);
  const stamp = fx.ticket();
  assert.deepEqual(await fx.client.take(human, stamp), { ok: false, reason: "timed_out" });
  assert.equal(fx.phase(), "locked");
  assert.equal(fx.ticket().generation, stamp.generation + 2n);
  assert.deepEqual(await fx.client.input(agent, stamp, click), { ok: false, reason: "stale" });
  assert.deepEqual(await fx.client.input(human, fx.ticket(), click), { ok: false, reason: "unavailable" });
  assert.deepEqual(await fx.client.input(agent, fx.ticket(), click), { ok: false, reason: "unavailable" });
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.deepEqual(fx.steps, ["suspend", "stop", "drain"]);
  assert.equal(fx.phase(), "locked");
  assert.deepEqual(fx.sent, []);
});

test("synchronous late release drain cannot restore agent control", async () => {
  let delayed = false;
  const fx = fixture({ drainInput() { if (delayed) blockPastDriverDeadline(); } }, driverDeadlineMs);
  const humanTicket = value(await fx.client.take(human, fx.ticket())).ticket;
  delayed = true;
  assert.deepEqual(await fx.client.release(human, humanTicket), { ok: false, reason: "timed_out" });
  assert.equal(fx.phase(), "locked");
  assert.equal(fx.ticket().generation, humanTicket.generation + 2n);
  assert.deepEqual(await fx.client.input(human, humanTicket, click), { ok: false, reason: "stale" });
  assert.deepEqual(await fx.client.input(agent, fx.ticket(), click), { ok: false, reason: "unavailable" });
  assert.deepEqual(await fx.client.input(human, fx.ticket(), click), { ok: false, reason: "unavailable" });
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.deepEqual(fx.steps, ["suspend", "stop", "drain", "suspend", "stop", "drain"]);
  assert.equal(fx.phase(), "locked");
  assert.deepEqual(fx.sent, []);
});
