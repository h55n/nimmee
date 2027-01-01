import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import {
  MAX_TICKETS_PER_DEVICE, MAX_TICKETS_PER_STORE, STREAM_TICKET_TTL_MS,
  StreamTicketError, StreamTickets,
} from "../service.ts";
import type { StreamAuthority } from "../service.ts";

const authority: StreamAuthority = {
  workspaceId: "fixture-workspace",
  subjectId: "fixture-subject",
  deviceId: "fixture-device",
  workspaceEpoch: "1",
  authorizationRevision: "r1",
  expiresAt: 100_000,
  canStream: true,
};
const expectedScope = {
  workspaceId: authority.workspaceId,
  subjectId: authority.subjectId,
  deviceId: authority.deviceId,
  workspaceEpoch: authority.workspaceEpoch,
  authorizationRevision: authority.authorizationRevision,
};
const worker = fileURLToPath(new URL("./consume-process.ts", import.meta.url));

function errorCode(code: StreamTicketError["code"]) {
  return (value: unknown) => value instanceof StreamTicketError && value.code === code && value.message === code;
}

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "nimmee-stream-tickets-"));
  const path = join(root, "store.sqlite");
  let db = new DatabaseSync(path);
  t.after(async () => {
    if (db.isOpen) db.close();
    await rm(root, { recursive: true, force: true });
  });
  const session = {};
  let current: StreamAuthority | null = authority;
  let now = 1_000;
  const open = () => new StreamTickets(db, input => input === session ? current : null, () => now);
  return {
    get db() { return db; },
    path,
    session,
    tickets: open(),
    time(value: number) { now = value; },
    grant(value: StreamAuthority | null) { current = value; },
    reopen() {
      if (db.isOpen) db.close();
      db = new DatabaseSync(path);
      return open();
    },
    count() { return db.prepare("SELECT count(*) AS n FROM stream_ticket_v1").get()?.n; },
  };
}

test("an authorized ticket survives restart and can be consumed exactly once", async t => {
  const f = await fixture(t);
  const issued = f.tickets.issue(f.session);
  assert.equal(issued.expiresAt, 1000 + STREAM_TICKET_TTL_MS);
  assert.equal(issued.token.length, 43);
  const afterIssue = f.reopen();
  assert.deepEqual(afterIssue.consume(f.session, issued.token), expectedScope);
  const afterConsume = f.reopen();
  assert.throws(() => afterConsume.consume(f.session, issued.token), errorCode("ticket_unavailable"));
  assert.equal(f.count(), 1);
});

test("only the digest is durable; the consumed record does not expose the ticket", async t => {
  const f = await fixture(t);
  const first = f.tickets.issue(f.session);
  const second = f.tickets.issue(f.session);
  assert(first.token !== second.token, "distinct issuance must return different tokens");
  const expected = createHash("sha256").update(Buffer.from(first.token, "base64url")).digest();
  const stored = f.db.prepare("SELECT digest FROM stream_ticket_v1").all();
  assert(stored.some(row => row.digest instanceof Uint8Array && Buffer.from(row.digest).equals(expected)));
  f.tickets.consume(f.session, first.token);
  const result = f.db.prepare("SELECT consumed FROM stream_ticket_v1 WHERE digest = ?").get(expected);
  assert.equal(result?.consumed, 1);
  const raw = Buffer.from(first.token, "base64url");
  for (const path of [f.path, f.path + "-wal"]) {
    const persisted = await readFile(path);
    assert(!persisted.includes(first.token) && !persisted.includes(raw), "raw ticket bytes were durable");
  }
});

test("current workspace, owner, device, epoch and authorization revision all bind the ticket", async t => {
  const f = await fixture(t);
  const issued = f.tickets.issue(f.session);
  for (const wrong of [
    { ...authority, workspaceId: "other-workspace" },
    { ...authority, subjectId: "other-subject" },
    { ...authority, deviceId: "other-device" },
    { ...authority, workspaceEpoch: "2" },
    { ...authority, authorizationRevision: "r2" },
  ]) {
    f.grant(wrong);
    assert.throws(() => f.tickets.consume(f.session, issued.token), errorCode("ticket_unavailable"));
  }
  assert.equal(f.db.prepare("SELECT consumed FROM stream_ticket_v1").get()?.consumed, 0);
  f.grant(authority);
  assert.deepEqual(f.tickets.consume(f.session, issued.token), expectedScope);
});

test("grant revocation and session expiry reject issuance and redemption", async t => {
  const f = await fixture(t);
  const issued = f.tickets.issue(f.session);
  const impostor = { ...authority, session: f.session };
  assert.throws(() => f.tickets.issue(impostor), errorCode("unauthorized"));
  assert.throws(() => f.tickets.consume(impostor, issued.token), errorCode("unauthorized"));
  for (const stale of [null, { ...authority, canStream: false }, { ...authority, expiresAt: 1000 }]) {
    f.grant(stale);
    assert.throws(() => f.tickets.issue(f.session), errorCode("unauthorized"));
    assert.throws(() => f.tickets.consume(f.session, issued.token), errorCode("unauthorized"));
  }
  assert.equal(f.db.prepare("SELECT consumed FROM stream_ticket_v1").get()?.consumed, 0);
});

test("a ticket expires no later than its original session and expiry is exclusive", async t => {
  const f = await fixture(t);
  f.grant({ ...authority, expiresAt: 1_005 });
  const issued = f.tickets.issue(f.session);
  assert.equal(issued.expiresAt, 1005);
  f.grant(authority);
  f.time(1005);
  assert.throws(() => f.tickets.consume(f.session, issued.token), errorCode("ticket_unavailable"));
  assert.equal(f.count(), 0);
});

test("a backwards absolute clock does not extend expiry after restart", async t => {
  const f = await fixture(t);
  const issued = f.tickets.issue(f.session);
  f.time(issued.expiresAt);
  assert.throws(() => f.tickets.consume(f.session, issued.token), errorCode("ticket_unavailable"));
  const resumed = f.reopen();
  f.time(issued.expiresAt - 1);
  assert.throws(() => resumed.consume(f.session, issued.token), errorCode("clock_unavailable"));
  assert.throws(() => resumed.issue(f.session), errorCode("clock_unavailable"));
  f.time(issued.expiresAt);
  const fresh = resumed.issue(f.session);
  assert.throws(() => resumed.consume(f.session, issued.token), errorCode("ticket_unavailable"));
  assert.deepEqual(resumed.consume(f.session, fresh.token), expectedScope);
});

test("equal high-water time remains valid while backwards issue is refused", async t => {
  const f = await fixture(t);
  const issued = f.tickets.issue(f.session);
  f.time(999);
  assert.throws(() => f.tickets.consume(f.session, issued.token), errorCode("clock_unavailable"));
  f.time(1000);
  assert.deepEqual(f.tickets.consume(f.session, issued.token), expectedScope);
});

test("a malformed or unknown ticket has no effect and does not acquire authority", async t => {
  const f = await fixture(t);
  const issued = f.tickets.issue(f.session);
  for (const invalid of [null, {}, "", "A".repeat(42), "a.".repeat(21), "A".repeat(43), "A".repeat(43) + "="]) {
    assert.throws(() => f.tickets.consume(f.session, invalid), errorCode("ticket_unavailable"));
  }
  assert.deepEqual(f.tickets.consume(f.session, issued.token), expectedScope);
});

test("invalid verified-host inputs and invalid clocks fail closed", async t => {
  const f = await fixture(t);
  for (const value of [
    { ...authority, workspaceId: "../workspace" },
    { ...authority, deviceId: "" },
    { ...authority, workspaceEpoch: "01" },
    { ...authority, authorizationRevision: "*" },
    { ...authority, expiresAt: Number.NaN },
  ]) {
    f.grant(value);
    assert.throws(() => f.tickets.issue(f.session), errorCode("unauthorized"));
  }
  f.grant(authority);
  for (const now of [-1, 1.5, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER]) {
    f.time(now);
    assert.throws(() => f.tickets.issue(f.session), errorCode("clock_unavailable"));
  }
  assert.equal(f.count(), 0);
});

test("a session changing scope during its database operation cannot move authority", async t => {
  const f = await fixture(t);
  let resolutions = 0;
  const racing = new StreamTickets(f.db, () =>
    ({ ...authority, workspaceId: resolutions++ === 0 ? "fixture-workspace" : "other-workspace" }), () => 1000);
  assert.throws(() => racing.issue(f.session), errorCode("unauthorized"));
  assert.equal(f.count(), 0);
});

test("per-device and store caps persist; only expired ticket rows are pruned", async t => {
  const f = await fixture(t);
  const initial = f.tickets.issue(f.session);
  f.tickets.consume(f.session, initial.token);
  for (let n = 1; n < MAX_TICKETS_PER_DEVICE; n++) f.tickets.issue(f.session);
  assert.throws(() => f.tickets.issue(f.session), errorCode("capacity_exceeded"));
  f.grant({ ...authority, authorizationRevision: "r2" });
  assert.throws(() => f.tickets.issue(f.session), errorCode("capacity_exceeded"));
  const devices = MAX_TICKETS_PER_STORE / MAX_TICKETS_PER_DEVICE;
  for (let device = 1; device < devices; device++) {
    f.grant({ ...authority, deviceId: "device-" + device });
    for (let n = 0; n < MAX_TICKETS_PER_DEVICE; n++) f.tickets.issue(f.session);
  }
  assert.equal(f.count(), MAX_TICKETS_PER_STORE);
  f.grant({ ...authority, workspaceId: "workspace-b", deviceId: "fresh-device" });
  assert.throws(() => f.tickets.issue(f.session), errorCode("capacity_exceeded"));
  f.time(initial.expiresAt);
  const next = f.reopen().issue(f.session);
  assert.equal(next.expiresAt, initial.expiresAt + STREAM_TICKET_TTL_MS);
  assert.equal(f.count(), 1);
});

test("consumption failure rolls back and does not burn an otherwise eligible ticket", async t => {
  const f = await fixture(t);
  const issued = f.tickets.issue(f.session);
  f.db.exec("CREATE TRIGGER fail_test_consumption BEFORE UPDATE ON stream_ticket_v1 " +
    "BEGIN SELECT RAISE(ABORT, 'synthetic refusal'); END");
  assert.throws(() => f.tickets.consume(f.session, issued.token), errorCode("storage_unavailable"));
  assert.equal(f.db.prepare("SELECT consumed FROM stream_ticket_v1").get()?.consumed, 0);
  f.db.exec("DROP TRIGGER fail_test_consumption");
  assert.deepEqual(f.tickets.consume(f.session, issued.token), expectedScope);
});

function processConsume(path: string, ticket: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const processChild = spawn(process.execPath, [worker, path], {
      stdio: ["pipe", "pipe", "ignore"],
      env: {},
      timeout: 7_000,
    });
    let output = "";
    processChild.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      output += chunk;
      if (output.length > 32) processChild.kill();
    });
    processChild.on("error", () => reject(new Error("Fixture worker could not start")));
    processChild.stdin.on("error", () => reject(new Error("Fixture worker input failed")));
    processChild.on("close", code => {
      if (code === 0 && (output === "admitted" || output === "denied")) resolve(output);
      else reject(new Error("Fixture worker did not report a valid outcome"));
    });
    processChild.stdin.end(ticket);
  });
}

test("independent processes admit the same ticket to exactly one caller", async t => {
  const f = await fixture(t);
  const issued = f.tickets.issue(f.session);
  const results = await Promise.all([
    processConsume(f.path, issued.token), processConsume(f.path, issued.token),
  ]);
  assert.deepEqual(results.sort(), ["admitted", "denied"]);
  f.time(1001);
  assert.throws(() => f.reopen().consume(f.session, issued.token), errorCode("ticket_unavailable"));
});

test("an in-memory SQLite database is not treated as durable ticket storage", () => {
  const db = new DatabaseSync(":memory:");
  try {
    assert.throws(() => new StreamTickets(db, () => authority), errorCode("storage_unavailable"));
  } finally {
    db.close();
  }
});

test("foreign sqliteMetadata database is refused without touching rows or pragmas", async t => {
  const home = await mkdtemp(join(tmpdir(), "nimmee-foreign-db-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const db = new DatabaseSync(join(home, "foreign.sqlite"));
  try {
    db.exec("PRAGMA journal_mode = DELETE; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 17");
    db.exec("CREATE TABLE sqliteMetadata (label TEXT); INSERT INTO sqliteMetadata VALUES ('synthetic')");
    const settings = () => ({
      journal: db.prepare("PRAGMA journal_mode").get()?.journal_mode,
      synchronous: db.prepare("PRAGMA synchronous").get()?.synchronous,
      timeout: db.prepare("PRAGMA busy_timeout").get()?.timeout,
      schemaTrust: db.prepare("PRAGMA trusted_schema").get()?.trusted_schema,
    });
    const before = settings();
    assert.throws(() => new StreamTickets(db, () => authority, () => 1000), errorCode("storage_unavailable"));
    assert.deepEqual(settings(), before);
    assert.equal(db.prepare("SELECT label FROM sqliteMetadata").get()?.label, "synthetic");
    assert.deepEqual(db.prepare("SELECT name FROM sqlite_schema").all().map(x => x.name), ["sqliteMetadata"]);
  } finally {
    db.close();
  }
});

test("unexpected reserved namesake schema is refused without altering its rows", async t => {
  const home = await mkdtemp(join(tmpdir(), "nimmee-wrong-schema-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const db = new DatabaseSync(join(home, "namesake.sqlite"));
  try {
    db.exec("PRAGMA journal_mode = DELETE");
    db.exec("CREATE TABLE stream_ticket_v1 (other TEXT); INSERT INTO stream_ticket_v1 VALUES ('synthetic')");
    assert.throws(() => new StreamTickets(db, () => authority, () => 1000), errorCode("storage_unavailable"));
    assert.equal(db.prepare("PRAGMA journal_mode").get()?.journal_mode, "delete");
    assert.equal(db.prepare("SELECT other FROM stream_ticket_v1").get()?.other, "synthetic");
  } finally {
    db.close();
  }
});

function clockWater(db: DatabaseSync) {
  return db.prepare("SELECT high_water_ms FROM stream_ticket_clock_v1 WHERE slot = 1").get()?.high_water_ms;
}

test("session-aligned expiry on issue or consume persists denial across restart", async t => {
  for (const operation of ["issue", "consume"] as const) {
    const f = await fixture(t);
    f.grant({ ...authority, expiresAt: 1005 });
    const old = f.tickets.issue(f.session);
    f.time(1005);
    assert.throws(() => operation === "issue" ? f.tickets.issue(f.session) :
      f.tickets.consume(f.session, old.token), errorCode("unauthorized"));
    assert.equal(f.count(), 1);
    assert.equal(f.db.prepare("SELECT consumed FROM stream_ticket_v1").get()?.consumed, 0);
    const resumed = f.reopen();
    f.time(1004);
    assert.throws(() => resumed.consume(f.session, old.token), errorCode("clock_unavailable"));
    assert.equal(clockWater(f.db), 1005);
    f.grant(authority);
    f.time(1005);
    const fresh = resumed.issue(f.session);
    assert.throws(() => resumed.consume(f.session, old.token), errorCode("ticket_unavailable"));
    assert.deepEqual(resumed.consume(f.session, fresh.token), expectedScope);
  }
});

test("session expires under lock without reverting a valid renewed clock observation", async t => {
  for (const operation of ["issue", "consume"] as const) {
    const f = await fixture(t);
    const aligned = { ...authority, expiresAt: 1005 };
    f.grant(aligned);
    const old = f.tickets.issue(f.session);
    const racing = new StreamTickets(f.db, () => aligned,
      (() => { let i = 0; return () => i++ === 0 ? 1004 : 1005; })());
    assert.throws(() => operation === "issue" ? racing.issue(f.session) :
      racing.consume(f.session, old.token), errorCode("unauthorized"));
    assert.equal(f.count(), 1);
    assert.equal(f.db.prepare("SELECT consumed FROM stream_ticket_v1").get()?.consumed, 0);
    const resumed = f.reopen();
    f.time(1004);
    assert.throws(() => resumed.consume(f.session, old.token), errorCode("clock_unavailable"));
    assert.equal(clockWater(f.db), 1005);
  }
});

test("a valid initial observation survives a locked invalid or backwards clock without touching tickets", async t => {
  for (const next of [NaN, 1003]) {
    const f = await fixture(t);
    const old = f.tickets.issue(f.session);
    let calls = 0;
    const racing = new StreamTickets(f.db, () => authority,
      () => calls++ === 0 ? 1004 : next);
    assert.throws(() => racing.consume(f.session, old.token), errorCode("clock_unavailable"));
    assert.equal(clockWater(f.db), 1004);
    assert.equal(f.count(), 1);
    assert.equal(f.db.prepare("SELECT consumed FROM stream_ticket_v1").get()?.consumed, 0);
    f.time(1004);
    assert.deepEqual(f.reopen().consume(f.session, old.token), expectedScope);
  }
});

test("initial unauthorized or malformed token persists valid time without admitting a changed session", async t => {
  const f = await fixture(t);
  const old = f.tickets.issue(f.session);
  let resolved = 0;
  const denied = new StreamTickets(f.db, () => ++resolved === 1 ? null : authority, () => 1002);
  assert.throws(() => denied.consume(f.session, old.token), errorCode("unauthorized"));
  assert.equal(resolved, 1);
  assert.equal(clockWater(f.db), 1002);
  const invalidToken = new StreamTickets(f.db, () => authority, () => 1003);
  assert.throws(() => invalidToken.consume(f.session, "malformed"), errorCode("ticket_unavailable"));
  assert.equal(clockWater(f.db), 1003);
  assert.equal(f.db.prepare("SELECT consumed FROM stream_ticket_v1").get()?.consumed, 0);
  f.time(NaN);
  assert.throws(() => f.tickets.issue(f.session), errorCode("clock_unavailable"));
  assert.equal(clockWater(f.db), 1003);
  f.time(1003);
  assert.deepEqual(f.tickets.consume(f.session, old.token), expectedScope);
});

test("scope drift after admission preserves both valid clock observations but cannot move ticket authority", async t => {
  const f = await fixture(t);
  const old = f.tickets.issue(f.session);
  let resolveCalls = 0, clockCalls = 0;
  const drift = new StreamTickets(f.db,
    () => resolveCalls++ === 0 ? authority : { ...authority, workspaceId: "other-workspace" },
    () => clockCalls++ === 0 ? 1002 : 1005);
  assert.throws(() => drift.consume(f.session, old.token), errorCode("unauthorized"));
  assert.equal(clockWater(f.db), 1005);
  assert.equal(f.count(), 1);
  assert.equal(f.db.prepare("SELECT consumed FROM stream_ticket_v1").get()?.consumed, 0);
  f.time(1004);
  assert.throws(() => f.reopen().consume(f.session, old.token), errorCode("clock_unavailable"));
});

test("unexpected SQLite failure with later clock rolls back all observations and ticket changes", async t => {
  const f = await fixture(t);
  const old = f.tickets.issue(f.session);
  let calls = 0;
  const race = new StreamTickets(f.db, () => authority, () => calls++ === 0 ? 1002 : 1005);
  f.db.exec("CREATE TRIGGER fail_test_rollback BEFORE UPDATE ON stream_ticket_v1 " +
    "BEGIN SELECT RAISE(ABORT, 'synthetic refusal'); END");
  assert.throws(() => race.consume(f.session, old.token), errorCode("storage_unavailable"));
  assert.equal(clockWater(f.db), 1000);
  assert.equal(f.db.prepare("SELECT consumed FROM stream_ticket_v1").get()?.consumed, 0);
  f.db.exec("DROP TRIGGER fail_test_rollback");
  f.time(1004);
  assert.deepEqual(f.reopen().consume(f.session, old.token), expectedScope);
});
