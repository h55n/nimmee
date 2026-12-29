import { deepStrictEqual, equal, ok, throws } from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { test, type TestContext } from "node:test";
import { MEMBER_LIMIT, NotificationError, openNotificationInbox, type Authority, type MemberScope, type Notice, type Preferences, type SourceRef } from "../service.ts";

const scope: MemberScope = { workspaceId: "workspace", memberId: "member", authorizationRevision: "rev1" };
const other: MemberScope = { ...scope, memberId: "other" };
const anotherWorkspace: MemberScope = { ...scope, workspaceId: "workspace2" };
const allowed: Authority = { member: () => true, source: () => true };
const occurred = "2026-01-01T00:00:00.000Z";
const current = "2026-12-27T12:30:00.000Z";
const standard: Preferences = { categories: ["reply", "deadline", "idea", "next-step"], preview: "category", quietHours: null, attentionLimit: 3, sound: true };
const canonical: Preferences = { ...standard, categories: ["deadline", "reply", "next-step", "idea"] };
const ref = (eventId: string, hostId = "host-a", agentId = "agent-a"): SourceRef => ({ hostId, agentId, eventId });
const event = (eventId: string, extra: Partial<Notice> = {}): Notice => ({ source: ref(eventId), category: "reply", occurredAt: occurred, pinned: false, urgent: false, ...extra });
const rejection = (code: NotificationError["code"]) => (error: unknown) => error instanceof NotificationError && error.code === code;
const make = (t: TestContext, authority: Authority = allowed, now = () => current) => {
  const dir = mkdtempSync(join(tmpdir(), "nimmee-notices-"));
  const path = join(dir, "inbox.sqlite");
  const store = openNotificationInbox(path, "create-new", authority, now);
  t.after(() => { try { store.close(); } finally { rmSync(dir, { force: true, recursive: true }); } });
  return { dir, path, store, reopen: () => openNotificationInbox(path, "open-existing", authority, now) };
};
function fingerprint(path: string): string { return createHash("sha256").update(readFileSync(path)).digest("hex"); }
const worker = fileURLToPath(new URL("./worker.ts", import.meta.url));

async function race(path: string, operation: string, variations: string[]): Promise<Array<Record<string, unknown>>> {
  const children = variations.map(variation => {
    const p = spawn(process.execPath, [worker, path, operation, variation], { stdio: ["pipe", "pipe", "pipe"] });
    const live = createInterface({ input: p.stdout });
    let output = "", stderr = "";
    let readyResolve: () => void;
    let readyReject: (error: Error) => void;
    const ready = new Promise<void>((resolve, reject) => { readyResolve = resolve; readyReject = reject; });
    live.on("line", line => { if (line === "ready") readyResolve(); else output += line; });
    p.stderr.on("data", chunk => { stderr += String(chunk); });
    const done = new Promise<Record<string, unknown>>((resolve, reject) => {
      p.on("error", err => { readyReject(err); reject(err); });
      p.on("close", code => {
        if (code !== 0) { const error = Error("child failed: " + code + " " + stderr.slice(0, 200)); readyReject(error); reject(error); return; }
        try { resolve(JSON.parse(output)); }
        catch { const error = Error("invalid child output"); readyReject(error); reject(error); }
      });
    });
    return { p, ready, done };
  });
  const timer = setTimeout(() => { for (const child of children) child.p.kill(); }, 10000);
  try {
    const start = Promise.all(children.map(child => child.ready)).then(() => { for (const child of children) child.p.stdin.end("go\n"); });
    const [, results] = await Promise.all([start, Promise.all(children.map(child => child.done))]);
    return results;
  } finally {
    clearTimeout(timer);
    for (const child of children) if (child.p.exitCode === null) child.p.kill();
  }
}

test("conservative defaults and durable exact preference CAS/replay", t => {
  const { store, reopen } = make(t);
  deepStrictEqual(store.preferences(scope), { revision: 0, settings: { categories: [], preview: "generic", quietHours: null, attentionLimit: 3, sound: false } });
  const n = event("event-a");
  store.ingest(scope, n);
  deepStrictEqual(store.today(scope).items, []);
  const saved = store.setPreferences(scope, 0, "pref1", standard);
  deepStrictEqual(saved, { revision: 1, settings: canonical });
  deepStrictEqual(store.setPreferences(scope, 0, "pref1", canonical), saved);
  const newSettings = { ...standard, preview: "generic" as const, sound: false, attentionLimit: 1 };
  const changed = store.setPreferences(scope, 1, "pref2", newSettings);
  throws(() => store.setPreferences(scope, 1, "pref3", standard), rejection("stale"));
  throws(() => store.setPreferences(scope, 0, "pref1", newSettings), rejection("key-reused"));
  deepStrictEqual(store.setPreferences(scope, 0, "pref1", standard), saved);
  deepStrictEqual(store.preferences(scope), changed);
  store.close();
  const reopened = reopen();
  try {
    deepStrictEqual(reopened.preferences(scope), changed);
    deepStrictEqual(reopened.setPreferences(scope, 0, "pref1", standard), saved);
    equal(reopened.today(scope).items.length, 1);
    deepStrictEqual(reopened.today(scope).items[0].preview, { kind: "generic" });
    equal(reopened.today(scope).sound, false);
  } finally { reopened.close(); }
});
test("recipient/workspace isolation, private source visibility, and exact dedup conflict", t => {
  let hiddenAgent = "", permittedScope = true;
  const authority: Authority = {
    member: s => permittedScope && s.authorizationRevision === "rev1",
    source: (s, n) => n.source.agentId !== hiddenAgent && s.memberId !== "disallowed",
  };
  const { store } = make(t, authority);
  const n = event("shared-event");
  store.ingest(scope, n);
  deepStrictEqual(store.inbox(other), []);
  deepStrictEqual(store.inbox(anotherWorkspace), []);
  store.ingest(other, n);
  store.ingest(anotherWorkspace, n);
  equal(store.inbox(other).length, 1);
  store.setPreferences(scope, 0, "key", standard);
  deepStrictEqual(store.preferences(other).settings.categories, []);
  throws(() => store.ingest(scope, { ...n, category: "idea" }), rejection("event-conflict"));
  throws(() => store.ingest(scope, { ...n, source: { ...n.source, agentId: "agent-b" } }), rejection("event-conflict"));
  hiddenAgent = "agent-a";
  deepStrictEqual(store.inbox(scope), []);
  deepStrictEqual(store.today(scope).items, []);
  throws(() => store.ingest(scope, n), rejection("missing-or-hidden"));
  throws(() => store.ingest(scope, { ...n, source: { ...n.source, agentId: "agent-b" } }), rejection("missing-or-hidden"));
  throws(() => store.acknowledge(scope, n.source), rejection("missing-or-hidden"));
  throws(() => store.acknowledge(scope, ref("missing")), rejection("missing-or-hidden"));
  throws(() => store.ingest({ ...scope, memberId: "disallowed" }, n), rejection("missing-or-hidden"));
  permittedScope = false;
  throws(() => store.inbox(scope), rejection("forbidden"));
  throws(() => store.setPreferences(scope, 0, "key", standard), rejection("forbidden"));
  permittedScope = true;
  throws(() => store.preferences({ ...scope, authorizationRevision: "stale" }), rejection("forbidden"));
});
test("monotonic read and acknowledgment persist and replay cannot reopen Today", t => {
  let now = current;
  const { store, reopen } = make(t, allowed, () => now);
  store.setPreferences(scope, 0, "prefs", canonical);
  const n = event("read-ack");
  store.ingest(scope, n);
  equal(store.inbox(scope)[0].readAt, null);
  const seen = store.markRead(scope, n.source);
  equal(seen.readAt, current);
  equal(seen.acknowledgedAt, null);
  now = "2026-12-27T12:31:00.000Z";
  deepStrictEqual(store.markRead(scope, n.source), seen);
  const acknowledged = store.acknowledge(scope, n.source);
  equal(acknowledged.readAt, current);
  equal(acknowledged.acknowledgedAt, now);
  equal(store.today(scope).items.length, 0);
  store.close();
  const db = reopen();
  try {
    deepStrictEqual(db.ingest(scope, n), { accepted: true });
    deepStrictEqual(db.inbox(scope)[0], acknowledged);
    deepStrictEqual(db.acknowledge(scope, n.source), acknowledged);
    deepStrictEqual(db.markRead(scope, n.source), acknowledged);
    equal(db.inbox(scope).length, 1);
    equal(db.today(scope).sound, false);
    db.ingest(other, n);
    equal(db.inbox(other)[0].acknowledgedAt, null);
  } finally { db.close(); }
});
test("Today ranks pinned then urgent, recency and bytewise ties across visible hosts; preview never contains scope", t => {
  let hide = false;
  const a: Authority = { member: () => true, source: (_s, n) => !hide || n.source.hostId !== "hidden-host" };
  const { store } = make(t, a);
  const events = [
    event("later", { occurredAt: "2026-06-01T00:00:00.000Z" }),
    event("urgent", { urgent: true }),
    event("pin-b", { source: ref("pin-b", "host-b"), pinned: true }),
    event("pin-a", { source: ref("pin-a", "host-a"), pinned: true }),
    event("hidden", { source: ref("hidden", "hidden-host"), pinned: true, urgent: true }),
    event("idea", { category: "idea", pinned: true, urgent: true }),
  ];
  for (const n of events) store.ingest(scope, n);
  hide = true;
  store.setPreferences(scope, 0, "p", { ...standard, categories: ["reply"] });
  const shown = store.today(scope);
  deepStrictEqual(shown.items.map(n => n.source.eventId), ["pin-a", "pin-b", "urgent"]);
  equal(shown.sound, true);
  for (const n of shown.items) deepStrictEqual(n.preview, { kind: "category", category: "reply" });
  hide = false;
  deepStrictEqual(store.today(scope).items.map(n => n.source.eventId), ["hidden", "pin-a", "pin-b"]);
  store.acknowledge(scope, ref("hidden", "hidden-host"));
  deepStrictEqual(store.today(scope).items.map(n => n.source.eventId), ["pin-a", "pin-b", "urgent"]);
  store.setPreferences(scope, 1, "p2", { ...canonical, attentionLimit: 1, categories: ["reply"], preview: "generic" });
  deepStrictEqual(store.today(scope).items.map(n => n.preview), [{ kind: "generic" }]);
  store.setPreferences(scope, 2, "p3", { ...canonical, attentionLimit: 0 });
  equal(store.today(scope).items.length, 0);
  equal(store.today(scope).sound, false);
  equal(store.inbox(scope).length, events.length);
});
test("quiet time half-open, overnight and DST repeated/nonexistent minutes; retained private inbox", t => {
  let now = "2026-10-20T16:29:00.000Z";
  const { store } = make(t, allowed, () => now);
  const n = event("quiet");
  store.ingest(scope, n);
  const schedule = (timeZone: string, startMinute: number, endMinute: number) => ({ ...canonical, quietHours: { timeZone, startMinute, endMinute } });
  store.setPreferences(scope, 0, "overnight", schedule("Asia/Kolkata", 1320, 360));
  equal(store.today(scope).quiet, false);
  now = "2026-10-20T16:30:00.000Z";
  equal(store.today(scope).quiet, true);
  deepStrictEqual(store.today(scope).items, []);
  equal(store.today(scope).sound, false);
  equal(store.inbox(scope).length, 1);
  now = "2026-10-21T00:29:00.000Z";
  equal(store.today(scope).quiet, true);
  now = "2026-10-21T00:30:00.000Z";
  equal(store.today(scope).quiet, false);
  store.setPreferences(scope, 1, "dst-fall", schedule("America/New_York", 60, 120));
  for (const at of ["2026-11-01T05:30:00.000Z", "2026-11-01T06:30:00.000Z"]) { now = at; equal(store.today(scope).quiet, true); }
  now = "2026-11-01T07:00:00.000Z";
  equal(store.today(scope).quiet, false);
  store.setPreferences(scope, 2, "dst-spring", schedule("America/New_York", 120, 180));
  for (const at of ["2026-03-08T06:59:00.000Z", "2026-03-08T07:00:00.000Z"]) { now = at; equal(store.today(scope).quiet, false); }
});
test("invalid fields, bounds, time and privacy fail before persistence", t => {
  const { store } = make(t);
  throws(() => store.ingest(scope, { ...event("x"), body: "not admitted" } as Notice), rejection("invalid"));
  throws(() => store.ingest(scope, event("x", { occurredAt: "2027-01-01T00:00:00.000Z" })), rejection("clock"));
  throws(() => store.ingest(scope, event("x", { occurredAt: "2026-02-31T00:00:00.000Z" })), rejection("invalid"));
  throws(() => store.ingest(scope, event("x", { occurredAt: "2026-01-01T00:00:00Z" })), rejection("invalid"));
  for (const bad of ["", "x\n", "\ud800", "🦋".repeat(257)]) throws(() => store.ingest(scope, event(bad)), rejection("invalid"));
  deepStrictEqual(store.ingest(scope, event("🦋".repeat(256))), { accepted: true });
  equal(store.inbox(scope)[0].source.eventId.length, 512);
  for (const bad of [{ ...canonical, attentionLimit: 4 }, { ...canonical, categories: ["reply", "reply"] },
    { ...canonical, preview: "full" }, { ...canonical, quietHours: { timeZone: "+05:30", startMinute: 1, endMinute: 2 } },
    { ...canonical, quietHours: { timeZone: "Invalid/Zone", startMinute: 1, endMinute: 2 } },
    { ...canonical, quietHours: { timeZone: "UTC", startMinute: 2, endMinute: 2 } }]) {
    throws(() => store.setPreferences(scope, 0, "key", bad as Preferences), rejection("invalid"));
  }
  equal(store.preferences(scope).revision, 0);
  equal(store.inbox(scope).length, 1);
});
test("authority revocation before commit rolls back event, preference and acknowledgment", t => {
  let denySecond = false, checks = 0;
  const a: Authority = {
    member: (_, action) => action === "read" || !denySecond || ++checks % 2 === 1,
    source: () => true,
  };
  const { store, reopen } = make(t, a);
  const n = event("rollback");
  denySecond = true; checks = 0;
  throws(() => store.ingest(scope, n), rejection("forbidden"));
  denySecond = false;
  equal(store.inbox(scope).length, 0);
  denySecond = true; checks = 0;
  throws(() => store.setPreferences(scope, 0, "retry", standard), rejection("forbidden"));
  denySecond = false;
  equal(store.preferences(scope).revision, 0);
  store.ingest(scope, n);
  denySecond = true; checks = 0;
  throws(() => store.acknowledge(scope, n.source), rejection("forbidden"));
  denySecond = false;
  store.close();
  const db = reopen();
  try {
    equal(db.inbox(scope)[0].acknowledgedAt, null);
    equal(db.setPreferences(scope, 0, "retry", standard).revision, 1);
  } finally { db.close(); }
});
test("per-recipient capacity bounds fail closed without evicting dedup state", t => {
  const { store } = make(t);
  for (let i = 0; i < MEMBER_LIMIT; i++) store.ingest(scope, event("event-" + i));
  throws(() => store.ingest(scope, event("overflow")), rejection("capacity"));
  deepStrictEqual(store.ingest(scope, event("event-0")), { accepted: true });
  store.acknowledge(scope, ref("event-0"));
  throws(() => store.ingest(scope, event("overflow")), rejection("capacity"));
  equal(store.inbox(scope).length, MEMBER_LIMIT);
  deepStrictEqual(store.ingest(other, event("overflow")), { accepted: true });
  for (let i = 0; i < MEMBER_LIMIT; i++) store.setPreferences(scope, i, "pref-" + i, canonical);
  throws(() => store.setPreferences(scope, MEMBER_LIMIT, "overflow", standard), rejection("capacity"));
  equal(store.setPreferences(scope, 0, "pref-0", standard).revision, 1);
  equal(store.preferences(scope).revision, MEMBER_LIMIT);
  equal(store.setPreferences(other, 0, "pref-0", canonical).revision, 1);
});
test("explicit creation, foreign files and extra schema remain unmodified", t => {
  const { dir, path, store } = make(t);
  store.close();
  const dataPath = join(dir, "foreign.txt");
  writeFileSync(dataPath, "unrelated content");
  const dataSha = fingerprint(dataPath);
  for (const mode of ["create-new", "open-existing"] as const) throws(() => openNotificationInbox(dataPath, mode, allowed, () => current), rejection("store"));
  equal(fingerprint(dataPath), dataSha);
  const foreign = join(dir, "foreign.sqlite");
  const raw = new DatabaseSync(foreign);
  raw.exec("CREATE TABLE private_data (x TEXT); INSERT INTO private_data VALUES ('unrelated')");
  raw.close();
  const before = fingerprint(foreign), files = readdirSync(dir).sort();
  throws(() => openNotificationInbox(foreign, "open-existing", allowed, () => current), rejection("store"));
  equal(fingerprint(foreign), before);
  deepStrictEqual(readdirSync(dir).sort(), files);
  const forged = join(dir, "foreign-wal.sqlite");
  const forgedDb = new DatabaseSync(forged);
  forgedDb.exec("CREATE TABLE foreign_extra (x TEXT); PRAGMA application_id=1313689161; PRAGMA user_version=1; PRAGMA journal_mode=WAL");
  forgedDb.close();
  const forgedHash = fingerprint(forged), forgedFiles = readdirSync(dir).sort();
  throws(() => openNotificationInbox(forged, "open-existing", allowed, () => current), rejection("store"));
  equal(fingerprint(forged), forgedHash);
  deepStrictEqual(readdirSync(dir).sort(), forgedFiles);
  const own = new DatabaseSync(path);
  own.exec("CREATE TABLE foreign_extra (x TEXT)");
  own.close();
  const tampered = fingerprint(path);
  throws(() => openNotificationInbox(path, "open-existing", allowed, () => current), rejection("store"));
  equal(fingerprint(path), tampered);
  const exists = join(dir, "missing.sqlite");
  throws(() => openNotificationInbox(exists, "open-existing", allowed, () => current), rejection("store"));
  ok(!readdirSync(dir).includes("missing.sqlite"));
  if (process.platform !== "win32") {
    const link = join(dir, "link.sqlite");
    symlinkSync(foreign, link);
    throws(() => openNotificationInbox(link, "open-existing", allowed, () => current), rejection("store"));
    equal(fingerprint(foreign), before);
  }
});
test("actual independent-process identical source replay and divergent source conflict", async t => {
  const { path, store, reopen } = make(t);
  store.close();
  const result = await race(path, "ingest", ["same", "different"]);
  equal(result.filter(r => "ok" in r).length, 1);
  equal(result.filter(r => r.code === "event-conflict").length, 1);
  const open = reopen();
  const n = open.inbox(scope)[0];
  equal(open.inbox(scope).length, 1);
  open.close();
  const variant = n.category === "idea" ? "different" : "same";
  const both = await race(path, "ingest", [variant, variant]);
  equal(both.filter(r => "ok" in r).length, 2);
  deepStrictEqual(both[0], both[1]);
  const after = reopen();
  try { equal(after.inbox(scope).length, 1); } finally { after.close(); }
});
test("actual independent-process preference CAS and exact replay; concurrent acknowledgment equivalent", async t => {
  const { path, store, reopen } = make(t);
  store.close();
  const prefs = await race(path, "preferences", ["same", "other-key"]);
  equal(prefs.filter(r => "ok" in r).length, 1);
  equal(prefs.filter(r => r.code === "stale").length, 1);
  const winner = "ok" in prefs[0] ? "same" : "other-key";
  const replays = await race(path, "preferences", [winner, winner]);
  equal(replays.filter(r => "ok" in r).length, 2);
  deepStrictEqual(replays[0], replays[1]);
  const db = reopen();
  db.ingest(scope, event("race-event"));
  db.close();
  const ack = await race(path, "ack", ["same", "same"]);
  equal(ack.filter(r => "ok" in r).length, 2);
  deepStrictEqual(ack[0], ack[1]);
  const after = reopen();
  try { equal(after.preferences(scope).revision, 1); equal(after.inbox(scope)[0].acknowledgedAt, current); }
  finally { after.close(); }
});

test("producer admission receipt cannot disclose existing read/ack state", t => {
  let canRead = true;
  const authority: Authority = {
    member: (_s, action) => action === "ingest" || canRead,
    source: (_s, _n, action) => action === "ingest" || canRead,
  };
  const { store } = make(t, authority);
  const n = event("opaque");
  deepStrictEqual(store.ingest(scope, n), { accepted: true });
  store.acknowledge(scope, n.source);
  canRead = false;
  deepStrictEqual(store.ingest(scope, n), { accepted: true });
  throws(() => store.inbox(scope), rejection("forbidden"));
  canRead = true;
  equal(store.inbox(scope)[0].acknowledgedAt, current);
});
test("independent process exits after SQLite write before commit; exact retry remains possible after restart", t => {
  const { path, store, reopen } = make(t);
  store.close();
  for (const operation of ["crash-ingest", "crash-pref"]) {
    const child = spawnSync(process.execPath, [worker, path, operation, "same"], { input: "go\n", encoding: "utf8", timeout: 10000 });
    equal(child.status, 17);
  }
  const db = reopen();
  try {
    equal(db.inbox(scope).length, 0);
    equal(db.preferences(scope).revision, 0);
    deepStrictEqual(db.ingest(scope, event("race-event")), { accepted: true });
    equal(db.setPreferences(scope, 0, "race-key-1", standard).revision, 1);
  } finally { db.close(); }
});

test("acknowledgment or read-marker authority alone cannot expose hidden inbox state", t => {
  let permitRead = true;
  const authority: Authority = { member: () => true, source: (_s, _n, action) => action !== "read" || permitRead };
  const { store } = make(t, authority);
  const n = event("private-state");
  store.ingest(scope, n);
  permitRead = false;
  throws(() => store.markRead(scope, n.source), rejection("missing-or-hidden"));
  throws(() => store.acknowledge(scope, n.source), rejection("missing-or-hidden"));
  permitRead = true;
  equal(store.inbox(scope)[0].readAt, null);
  equal(store.inbox(scope)[0].acknowledgedAt, null);
});
