import { performance } from "node:perf_hooks";

export type Computer = Readonly<{
  workspaceId: string;
  hostId: string;
  computerId: string;
  volume: string;
  agentId: string;
}>;

export type Ticket = Readonly<{ volume: string; generation: bigint }>;
type Role = "agent" | "human";
type Operation = "inspect" | "take" | "release" | "input" | "observe";
type Identity = Readonly<{ role: Role; principalId: string; sessionId: string }>;
export type VerifiedAccess = Identity & Readonly<{
  computer: Computer;
  operation: Operation;
  expiresAtMs: number;
}>;

type Point = Readonly<{ x: number; y: number }>;
type Button = "primary" | "secondary" | "middle";
type Modifier = "Alt" | "Control" | "Meta" | "Shift";
export type ControlInput =
  | (Point & Readonly<{ kind: "click"; button: Button }>)
  | (Point & Readonly<{ kind: "drag"; toX: number; toY: number; button: Button }>)
  | (Point & Readonly<{ kind: "scroll"; dx: number; dy: number }>)
  | Readonly<{ kind: "key"; code: string; modifiers: readonly Modifier[] }>
  | Readonly<{ kind: "text"; text: string }>;

export type InputAcknowledgement = Readonly<{ state: "settled"; ticket: Ticket }>;

export interface ControlDriver {
  stopAgent(): Promise<"stopped"> | "stopped";
  suspendObservation(): Promise<"suspended"> | "suspended";
  drainInput(): Promise<"drained"> | "drained";
  sendInput(input: ControlInput, ticket: Ticket): Promise<InputAcknowledgement> | InputAcknowledgement;
  readFrame(ticket: Ticket): Promise<Uint8Array> | Uint8Array;
}

export type Phase = "agent" | "draining" | "human" | "locked" | "closed";
type State =
  | { phase: "agent" | "closed"; generation: bigint }
  | { phase: "human"; generation: bigint; owner: Identity }
  | { phase: "locked"; generation: bigint; owner: Identity | null }
  | { phase: "draining"; generation: bigint; owner: Identity; from: bigint };
export type ControlStatus = Readonly<{ phase: Phase; ticket: Ticket }>;
type Failure = "denied" | "stale" | "unavailable" | "busy" | "invalid_input" | "driver_failed" | "timed_out" | "input_unknown";
export type ControlResult<T> = { ok: true; value: T } | { ok: false; reason: Failure };
type Settled<T> = { ok: true; value: T } | { ok: false };
type Receipt<T> = Settled<T> | { timedOut: true };

export interface ControlOptions {
  computer: Computer;
  driver: ControlDriver;
  verify(credential: string, computer: Computer, operation: Operation): VerifiedAccess | null;
  timeoutMs?: number;
  now?: () => number;
}

const ok = <T>(value: T): ControlResult<T> => ({ ok: true, value });
const fail = (reason: Failure): ControlResult<never> => ({ ok: false, reason });
const id = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value.length <= 128;
const equal = (a: Identity, b: Identity) =>
  a.role === b.role && a.principalId === b.principalId && a.sessionId === b.sessionId;
const resourceMatches = (a: Computer, b: Computer) =>
  a.workspaceId === b.workspaceId && a.hostId === b.hostId && a.computerId === b.computerId &&
  a.volume === b.volume && a.agentId === b.agentId;
const boundedInt = (value: unknown, min: number, max: number): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= min && value <= max;
const coordinate = (value: unknown): value is number => boundedInt(value, 0, 65535);
const button = (value: unknown): value is Button => value === "primary" || value === "secondary" || value === "middle";
const modifier = (value: unknown): value is Modifier =>
  value === "Alt" || value === "Control" || value === "Meta" || value === "Shift";

function inputData(raw: unknown): ControlInput | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const attrs = Object.getOwnPropertyDescriptors(raw);
  if (Object.getOwnPropertySymbols(raw).length || Object.values(attrs).some(item => !Object.hasOwn(item, "value"))) return null;
  const data: Record<string, unknown> = Object.create(null);
  for (const [key, entry] of Object.entries(attrs)) data[key] = entry.value;
  const exact = (...keys: string[]) => Object.keys(attrs).length === keys.length && keys.every(key => Object.hasOwn(attrs, key));
  const { kind, x, y } = data;
  if (kind === "text") {
    return exact("kind", "text") && typeof data.text === "string" && data.text.length > 0 &&
      data.text.length <= 4096 && !data.text.includes("\0") ? { kind, text: data.text } : null;
  }
  if (kind === "key") {
    const items: unknown = data.modifiers;
    if (!exact("kind", "code", "modifiers") || typeof data.code !== "string" || !/^[A-Za-z0-9]{1,32}$/.test(data.code) ||
        !Array.isArray(items) || items.length > 4) return null;
    const modifiers: Modifier[] = [];
    for (let i = 0; i < items.length; i++) {
      const value: unknown = Object.getOwnPropertyDescriptor(items, String(i))?.value;
      if (!modifier(value) || modifiers.includes(value)) return null;
      modifiers.push(value);
    }
    return { kind, code: data.code, modifiers };
  }
  if (!coordinate(x) || !coordinate(y)) return null;
  if (kind === "click" && exact("kind", "x", "y", "button") && button(data.button)) {
    return { kind, x, y, button: data.button };
  }
  if (kind === "drag" && exact("kind", "x", "y", "toX", "toY", "button") &&
      coordinate(data.toX) && coordinate(data.toY) && button(data.button)) {
    return { kind, x, y, toX: data.toX, toY: data.toY, button: data.button };
  }
  if (kind === "scroll" && exact("kind", "x", "y", "dx", "dy") &&
      boundedInt(data.dx, -4096, 4096) && boundedInt(data.dy, -4096, 4096) && (data.dx !== 0 || data.dy !== 0)) {
    return { kind, x, y, dx: data.dx, dy: data.dy };
  }
  return null;
}

async function settle<T>(call: () => Promise<T> | T): Promise<Settled<T>> {
  try {
    return { ok: true, value: await call() };
  } catch {
    return { ok: false };
  }
}

function bounded<T>(begin: () => Promise<Settled<T>>, timeoutMs: number): Promise<Receipt<T>> {
  const deadline = performance.now() + timeoutMs;
  return new Promise(resolve => {
    const timer = setTimeout(() => resolve({ timedOut: true }), timeoutMs);
    void begin().then(result => {
      clearTimeout(timer);
      resolve(performance.now() >= deadline ? { timedOut: true } : result);
    });
  });
}

export function createComputerControl(options: ControlOptions) {
  const computer = Object.freeze({ ...options.computer });
  if (![computer.workspaceId, computer.hostId, computer.computerId, computer.volume, computer.agentId].every(id)) {
    throw new TypeError("Invalid computer scope.");
  }
  const timeoutMs = options.timeoutMs ?? 5_000;
  if (!boundedInt(timeoutMs, 1, 30_000)) throw new RangeError("Invalid control timeout.");
  const now = options.now ?? Date.now;
  const { driver, verify } = options;
  let state: State = { phase: "agent", generation: 0n };
  let inputPending: Promise<Settled<void>> | null = null;
  let framePending: Promise<Settled<Uint8Array>> | null = null;
  let quiescing: Promise<Settled<void>> | null = null;

  const ticket = (generation: bigint): Ticket => Object.freeze({ volume: computer.volume, generation });
  const current = (): ControlStatus => ({ phase: state.phase, ticket: ticket(state.generation) });
  function matches(value: Ticket, generation: bigint) {
    if (!value || typeof value !== "object") return false;
    try {
      return Object.getOwnPropertyDescriptor(value, "volume")?.value === computer.volume &&
        Object.getOwnPropertyDescriptor(value, "generation")?.value === generation;
    } catch {
      return false;
    }
  }
  const recoveryOwner = () => "owner" in state ? state.owner : null;

  function authorized(credential: string, operation: Operation): Identity | null {
    if (typeof credential !== "string" || credential.length < 1 || credential.length > 2048) return null;
    try {
      const result = verify(credential, computer, operation);
      const instant = now();
      if (!result || result.operation !== operation || !resourceMatches(result.computer, computer) ||
          !id(result.principalId) || !id(result.sessionId) || !Number.isSafeInteger(result.expiresAtMs) ||
          !Number.isFinite(instant) || result.expiresAtMs <= instant ||
          !(result.role === "human" || (result.role === "agent" && result.principalId === computer.agentId))) return null;
      return { role: result.role, principalId: result.principalId, sessionId: result.sessionId };
    } catch {
      return null;
    }
  }

  function quiesce() {
    if (quiescing) return quiescing;
    const input = inputPending;
    const frame = framePending;
    const work = settle(async () => {
      await Promise.resolve();
      const [observations, agent, dispatched, captured] = await Promise.all([
        settle(() => driver.suspendObservation()),
        settle(() => driver.stopAgent()),
        input ?? Promise.resolve(null),
        frame ?? Promise.resolve(null),
      ]);
      const drained = await settle(() => driver.drainInput());
      if (!observations.ok || observations.value !== "suspended" || !agent.ok || agent.value !== "stopped" ||
          dispatched?.ok === false || captured?.ok === false || !drained.ok || drained.value !== "drained") {
        throw new Error("Computer quiescence failed.");
      }
    });
    quiescing = work;
    void work.then(() => {
      if (quiescing === work) quiescing = null;
    });
    return work;
  }

  function lock(owner: Identity | null, suspend: boolean) {
    if (state.phase === "closed") return;
    state = { phase: "locked", generation: state.generation + 1n, owner };
    if (suspend) void quiesce();
  }

  function start<T>(call: () => T | Promise<T>, setPending: (work: Promise<Settled<T>> | null) => void) {
    let complete: (result: Settled<T>) => void = () => { throw new Error("Input slot not initialized."); };
    const slot = new Promise<Settled<T>>(resolve => { complete = resolve; });
    setPending(slot);
    void settle(call).then(result => {
      setPending(null);
      complete(result);
    });
    return slot;
  }

  async function transfer(
    operation: "take" | "release",
    credential: string,
    expected: Ticket,
  ): Promise<ControlResult<ControlStatus>> {
    const actor = authorized(credential, operation);
    if (!actor || actor.role !== "human") return fail("denied");
    const admitted = state;
    if (!matches(expected, admitted.generation) || state !== admitted) return fail("stale");
    if (state.phase === "closed") return fail("unavailable");
    if (state.phase === "draining") return fail("busy");
    const owner = recoveryOwner();
    if (operation === "take") {
      if (state.phase !== "agent" && !(state.phase === "locked" && owner === null)) return fail("unavailable");
    } else if (
      (state.phase !== "human" && state.phase !== "locked") || owner?.principalId !== actor.principalId ||
      (state.phase === "human" && !equal(actor, state.owner))
    ) {
      return fail("denied");
    }
    if (quiescing) return fail("busy");
    const waiting: State = {
      phase: "draining", generation: state.generation + 1n, owner: actor, from: state.generation,
    };
    state = waiting;
    const result = await bounded(quiesce, timeoutMs);
    if (state !== waiting) return fail("stale");
    if ("timedOut" in result) {
      lock(actor, false);
      return fail("timed_out");
    }
    if (!result.ok) {
      lock(actor, false);
      return fail("driver_failed");
    }
    const fresh = authorized(credential, operation);
    if (state !== waiting) return fail("stale");
    if (!fresh || !equal(actor, fresh)) {
      lock(actor, false);
      return fail("denied");
    }
    state = operation === "take" ? { phase: "human", generation: waiting.generation, owner: fresh } :
      { phase: "agent", generation: waiting.generation };
    return ok(current());
  }

  async function input(credential: string, expected: Ticket, raw: unknown): Promise<ControlResult<void>> {
    const actor = authorized(credential, "input");
    if (!actor) return fail("denied");
    const admitted = state;
    if (!matches(expected, admitted.generation) || state !== admitted) return fail("stale");
    if (!(admitted.phase === "agent" && actor.role === "agent") &&
        !(admitted.phase === "human" && equal(actor, admitted.owner))) return fail("unavailable");
    if (inputPending) return fail("busy");
    let event: ControlInput | null;
    try {
      event = inputData(raw);
    } catch {
      return fail("invalid_input");
    }
    if (!event) return fail("invalid_input");
    const fresh = authorized(credential, "input");
    if (!fresh || !equal(actor, fresh)) return fail("denied");
    if (!matches(expected, admitted.generation) || state !== admitted) return fail("stale");
    if (inputPending) return fail("busy");
    const result = await bounded(() => start(
      async () => {
        const receipt = await driver.sendInput(event, ticket(admitted.generation));
        if (receipt?.state !== "settled" || !matches(receipt.ticket, admitted.generation)) {
          throw new Error("Missing matching driver acknowledgement.");
        }
      },
      work => { inputPending = work; },
    ), timeoutMs);
    if ("timedOut" in result || !result.ok) {
      if (state === admitted) lock(recoveryOwner(), true);
      return fail("input_unknown");
    }
    return ok(undefined);
  }

  async function observe(credential: string, expected: Ticket): Promise<ControlResult<Uint8Array>> {
    const actor = authorized(credential, "observe");
    if (!actor || actor.role !== "agent") return fail("denied");
    const admitted = state;
    if (!matches(expected, admitted.generation)) return fail("stale");
    if (admitted.phase !== "agent") return fail("unavailable");
    if (framePending) return fail("busy");
    const result = await bounded(() => start(
      () => driver.readFrame(ticket(admitted.generation)),
      work => { framePending = work; },
    ), timeoutMs);
    if (state !== admitted) return fail("stale");
    const fresh = authorized(credential, "observe");
    if (state !== admitted) return fail("stale");
    if (!fresh || !equal(actor, fresh)) return fail("denied");
    if ("timedOut" in result || !result.ok || !(result.value instanceof Uint8Array) ||
        result.value.byteLength < 1 || result.value.byteLength > 8 * 1024 * 1024) {
      lock(null, true);
      return fail("driver_failed");
    }
    const snapshot = new Uint8Array(result.value);
    return state === admitted ? ok(snapshot) : fail("stale");
  }

  const client = Object.freeze({
    inspect(credential: string): ControlResult<ControlStatus> {
      return authorized(credential, "inspect") ? ok(current()) : fail("denied");
    },
    take: (credential: string, expected: Ticket) => transfer("take", credential, expected),
    release: (credential: string, expected: Ticket) => transfer("release", credential, expected),
    input,
    observe,
  });
  const lifecycle = Object.freeze({
    humanDisconnected(sessionId: string, expected: Ticket): boolean {
      if ((state.phase !== "human" && state.phase !== "draining") || state.owner.sessionId !== sessionId ||
          (!matches(expected, state.generation) && !(state.phase === "draining" && matches(expected, state.from)))) {
        return false;
      }
      lock(state.owner, true);
      return true;
    },
    revoke() {
      if (state.phase !== "closed") lock(recoveryOwner(), true);
    },
    close() {
      if (state.phase === "closed") return;
      state = { phase: "closed", generation: state.generation + 1n };
      void quiesce();
    },
  });
  return { client, lifecycle };
}
