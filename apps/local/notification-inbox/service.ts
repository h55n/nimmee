import { types } from "node:util";
import { createHash } from "node:crypto";
import { closeSync, fstatSync, lstatSync, openSync, readSync } from "node:fs";
import { dirname, isAbsolute } from "node:path";
import { pathToFileURL } from "node:url";
import { DatabaseSync, type SQLOutputValue } from "node:sqlite";

const APP_ID = 0x4e4d4e49;
const SCHEMA_VERSION = 1;
export const MEMBER_LIMIT = 512;
const CATEGORIES = ["deadline", "reply", "next-step", "idea"] as const;
export type Category = typeof CATEGORIES[number];
export type MemberScope = Readonly<{ workspaceId: string; memberId: string; authorizationRevision: string }>;
export type SourceRef = Readonly<{ hostId: string; agentId: string; eventId: string }>;
export type Notice = Readonly<{ source: SourceRef; category: Category; occurredAt: string; pinned: boolean; urgent: boolean }>;
export type InboxEntry = Notice & Readonly<{ readAt: string | null; acknowledgedAt: string | null }>;
export type AdmissionReceipt = Readonly<{ accepted: true }>;
const accepted: AdmissionReceipt = Object.freeze({ accepted: true });
export type Preferences = Readonly<{
  categories: readonly Category[];
  preview: "generic" | "category";
  sound: boolean;
  quietHours: null | Readonly<{ timeZone: string; startMinute: number; endMinute: number }>;
  attentionLimit: number;
}>;
export type PreferenceSnapshot = Readonly<{ revision: number; settings: Preferences }>;
export type MemberAction = "read" | "preferences" | "ingest" | "read-marker" | "acknowledge";
export type SourceAction = "read" | "ingest" | "read-marker" | "acknowledge";
export type Authority = Readonly<{
  member(scope: MemberScope, action: MemberAction): boolean;
  source(scope: MemberScope, event: Notice, action: SourceAction): boolean;
}>;
type Preview = Readonly<{ kind: "generic" }> | Readonly<{ kind: "category"; category: Category }>;
export type Today = Readonly<{
  preferenceRevision: number;
  quiet: boolean;
  items: readonly (InboxEntry & Readonly<{ preview: Preview }>)[];
  sound: boolean;
}>;
type Code = "invalid" | "forbidden" | "missing-or-hidden" | "event-conflict" | "key-reused" | "stale" | "capacity" | "clock" | "store";
export class NotificationError extends Error {
  readonly code: Code;
  constructor(code: Code) {
    super("Notification inbox: " + code);
    this.name = "NotificationError";
    this.code = code;
  }
}
const fail = (code: Code): never => { throw new NotificationError(code); };
const defaultPreferences: Preferences = Object.freeze({
  categories: Object.freeze([]),
  preview: "generic",
  sound: false,
  quietHours: null,
  attentionLimit: 3,
});

function record(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return fail("invalid");
  const descriptors = Object.getOwnPropertyDescriptors(value);
  if (Object.getOwnPropertySymbols(value).length || Object.keys(descriptors).length !== keys.length ||
      keys.some(key => !Object.hasOwn(descriptors, key) || !Object.hasOwn(descriptors[key], "value"))) return fail("invalid");
  return Object.fromEntries(keys.map(key => [key, descriptors[key].value]));
}
function id(value: unknown): string {
  if (typeof value !== "string" || value.length === 0 || value.length > 512 ||
      /[\u0000-\u001f\u007f\uD800-\uDFFF]/u.test(value) || Array.from(value).length > 256) return fail("invalid");
  return value;
}
function integer(value: unknown, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max) return fail("invalid");
  return value;
}
function flag(value: unknown): boolean {
  if (typeof value !== "boolean") return fail("invalid");
  return value;
}
function category(value: unknown): Category {
  if (typeof value !== "string" || !CATEGORIES.some(c => c === value)) return fail("invalid");
  return value as Category;
}
function instant(value: unknown): string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u.test(value)) return fail("invalid");
  const ms = Date.parse(value);
  if (!Number.isFinite(ms) || new Date(ms).toISOString() !== value) return fail("invalid");
  return value;
}
function scopeOf(value: unknown): MemberScope {
  const r = record(value, ["workspaceId", "memberId", "authorizationRevision"]);
  return Object.freeze({ workspaceId: id(r.workspaceId), memberId: id(r.memberId), authorizationRevision: id(r.authorizationRevision) });
}
function sourceOf(value: unknown): SourceRef {
  const r = record(value, ["hostId", "agentId", "eventId"]);
  return Object.freeze({ hostId: id(r.hostId), agentId: id(r.agentId), eventId: id(r.eventId) });
}
function noticeOf(value: unknown): Notice {
  const r = record(value, ["source", "category", "occurredAt", "pinned", "urgent"]);
  return Object.freeze({ source: sourceOf(r.source), category: category(r.category), occurredAt: instant(r.occurredAt), pinned: flag(r.pinned), urgent: flag(r.urgent) });
}
function zoneFormatter(zone: unknown): Intl.DateTimeFormat {
  if (typeof zone !== "string" || zone.length > 96 || (zone !== "UTC" && !/^[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+)+$/u.test(zone))) return fail("invalid");
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", hour: "2-digit", minute: "2-digit" });
  } catch { return fail("invalid"); }
}
function categoryList(value: unknown): Category[] {
  if (types.isProxy(value) || !Array.isArray(value) || value.length > CATEGORIES.length || Reflect.ownKeys(value).length !== value.length + 1) return fail("invalid");
  const requested: Category[] = [];
  for (let i = 0; i < value.length; i++) {
    const entry = Object.getOwnPropertyDescriptor(value, String(i));
    if (!entry || !entry.enumerable || !Object.hasOwn(entry, "value")) return fail("invalid");
    requested.push(category(entry.value));
  }
  return requested;
}
function settingsOf(value: unknown): Preferences {
  const r = record(value, ["categories", "preview", "sound", "quietHours", "attentionLimit"]);
  const requested = categoryList(r.categories);
  if (new Set(requested).size !== requested.length || (r.preview !== "generic" && r.preview !== "category")) return fail("invalid");
  let quietHours: Preferences["quietHours"] = null;
  if (r.quietHours !== null) {
    const q = record(r.quietHours, ["timeZone", "startMinute", "endMinute"]);
    zoneFormatter(q.timeZone);
    const startMinute = integer(q.startMinute, 0, 1439);
    const endMinute = integer(q.endMinute, 0, 1439);
    if (startMinute === endMinute) return fail("invalid");
    quietHours = Object.freeze({ timeZone: q.timeZone as string, startMinute, endMinute });
  }
  return Object.freeze({ categories: Object.freeze(CATEGORIES.filter(c => requested.includes(c))), preview: r.preview,
    sound: flag(r.sound), quietHours, attentionLimit: integer(r.attentionLimit, 0, 3) });
}
function quietAt(settings: Preferences, at: string): boolean {
  const interval = settings.quietHours;
  if (interval === null) return false;
  const parts = zoneFormatter(interval.timeZone).formatToParts(new Date(at));
  const hour = Number(parts.find(p => p.type === "hour")?.value);
  const minute = Number(parts.find(p => p.type === "minute")?.value);
  const wall = integer(hour, 0, 23) * 60 + integer(minute, 0, 59);
  return interval.startMinute < interval.endMinute ?
    wall >= interval.startMinute && wall < interval.endMinute :
    wall >= interval.startMinute || wall < interval.endMinute;
}
function digest(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value), "utf8").digest("hex");
}
function parseJSON(value: unknown): unknown {
  if (typeof value !== "string" || value.length > 4096) return fail("store");
  try { return JSON.parse(value); } catch { return fail("store"); }
}
function snapshotOf(value: unknown): PreferenceSnapshot {
  const r = record(value, ["revision", "settings"]);
  return Object.freeze({ revision: integer(r.revision, 0, Number.MAX_SAFE_INTEGER), settings: settingsOf(r.settings) });
}
type Row = Record<string, SQLOutputValue>;
function entryOf(row: Row): InboxEntry {
  if ((row.pinned !== 0 && row.pinned !== 1) || (row.urgent !== 0 && row.urgent !== 1)) return fail("store");
  const source = { hostId: row.host_id, agentId: row.agent_id, eventId: row.event_id };
  const notice = noticeOf({ source, category: row.category, occurredAt: row.occurred_at, pinned: row.pinned === 1, urgent: row.urgent === 1 });
  const readAt = row.read_at === null ? null : instant(row.read_at);
  const acknowledgedAt = row.ack_at === null ? null : instant(row.ack_at);
  if ((readAt !== null && readAt < notice.occurredAt) || (acknowledgedAt !== null && (readAt === null || acknowledgedAt < readAt))) return fail("store");
  return Object.freeze({ ...notice, readAt, acknowledgedAt });
}
function immutable(entry: Notice): Notice {
  return { source: entry.source, category: entry.category, occurredAt: entry.occurredAt, pinned: entry.pinned, urgent: entry.urgent };
}
function compare(a: InboxEntry, b: InboxEntry): number {
  const flagOrder = Number(b.pinned) - Number(a.pinned) || Number(b.urgent) - Number(a.urgent);
  if (flagOrder) return flagOrder;
  if (a.occurredAt !== b.occurredAt) return a.occurredAt < b.occurredAt ? 1 : -1;
  return Buffer.compare(Buffer.from(a.source.hostId), Buffer.from(b.source.hostId)) ||
    Buffer.compare(Buffer.from(a.source.eventId), Buffer.from(b.source.eventId));
}

const tables = [
  ["notification_meta", "CREATE TABLE notification_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT, WITHOUT ROWID"],
  ["notification_preferences", "CREATE TABLE notification_preferences (workspace_id TEXT NOT NULL, member_id TEXT NOT NULL, revision INTEGER NOT NULL CHECK(revision > 0), settings TEXT NOT NULL CHECK(length(settings) <= 4096), PRIMARY KEY(workspace_id, member_id)) STRICT, WITHOUT ROWID"],
  ["notification_preference_receipts", "CREATE TABLE notification_preference_receipts (workspace_id TEXT NOT NULL, member_id TEXT NOT NULL, request_id TEXT NOT NULL, request_digest TEXT NOT NULL CHECK(length(request_digest) = 64), response TEXT NOT NULL CHECK(length(response) <= 4096), PRIMARY KEY(workspace_id, member_id, request_id)) STRICT, WITHOUT ROWID"],
  ["notification_events", "CREATE TABLE notification_events (workspace_id TEXT NOT NULL, member_id TEXT NOT NULL, host_id TEXT NOT NULL, event_id TEXT NOT NULL, agent_id TEXT NOT NULL, category TEXT NOT NULL CHECK(category IN ('deadline','reply','next-step','idea')), occurred_at TEXT NOT NULL CHECK(length(occurred_at) = 24), pinned INTEGER NOT NULL CHECK(pinned IN (0,1)), urgent INTEGER NOT NULL CHECK(urgent IN (0,1)), read_at TEXT CHECK(read_at IS NULL OR length(read_at) = 24), ack_at TEXT CHECK(ack_at IS NULL OR (length(ack_at) = 24 AND read_at IS NOT NULL)), PRIMARY KEY(workspace_id, member_id, host_id, event_id)) STRICT, WITHOUT ROWID"],
] as const;
function schema(db: DatabaseSync): void {
  if (db.prepare("PRAGMA application_id").get()?.application_id !== APP_ID ||
      db.prepare("PRAGMA user_version").get()?.user_version !== SCHEMA_VERSION) return fail("store");
  const rows = db.prepare("SELECT name, type, sql FROM sqlite_schema ORDER BY name").all();
  const expected = new Map<string, string>(tables);
  if (rows.length !== expected.size || rows.some(row => typeof row.name !== "string" || row.type !== "table" || expected.get(row.name) !== row.sql)) return fail("store");
  const marker = db.prepare("SELECT key,value FROM notification_meta").all();
  if (marker.length !== 1 || marker[0].key !== "schema" || marker[0].value !== "nimmee-notification-inbox-v1") return fail("store");
}
function checkFile(path: string) {
  const st = lstatSync(path, { bigint: true });
  if (!st.isFile() || st.isSymbolicLink() || st.nlink !== 1n) return fail("store");
  return st;
}
function checkSidecars(path: string): void {
  for (const suffix of ["-wal", "-shm", "-journal"]) {
    try { checkFile(path + suffix); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
}
function header(path: string): void {
  const st = checkFile(path);
  const fd = openSync(path, "r");
  try {
    const opened = fstatSync(fd, { bigint: true });
    const buf = Buffer.alloc(100);
    if (st.dev !== opened.dev || st.ino !== opened.ino || !opened.isFile() ||
        readSync(fd, buf, 0, buf.length, 0) !== buf.length ||
        !buf.subarray(0, 16).equals(Buffer.from("SQLite format 3\0")) ||
        buf.readUInt32BE(68) !== APP_ID || buf.readUInt32BE(60) !== SCHEMA_VERSION) return fail("store");
  } finally { closeSync(fd); }
}
function database(path: string, mode: "create-new" | "open-existing"): DatabaseSync {
  let db: DatabaseSync | undefined;
  try {
    if (typeof path !== "string" || !isAbsolute(path) || (mode !== "create-new" && mode !== "open-existing")) return fail("store");
    const parent = lstatSync(dirname(path));
    if (!parent.isDirectory() || parent.isSymbolicLink()) return fail("store");
    if (mode === "create-new") {
      for (const suffix of ["-wal", "-shm", "-journal"]) {
        try { lstatSync(path + suffix); return fail("store"); }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
      }
      const fd = openSync(path, "wx", 0o600);
      closeSync(fd);
      db = new DatabaseSync(path, { timeout: 5000, allowExtension: false });
      db.exec("BEGIN IMMEDIATE");
      try {
        for (const [, sql] of tables) db.exec(sql);
        db.prepare("INSERT INTO notification_meta(key,value) VALUES(?,?)").run("schema", "nimmee-notification-inbox-v1");
        db.exec("PRAGMA application_id=" + APP_ID + "; PRAGMA user_version=" + SCHEMA_VERSION + "; COMMIT");
      } catch (error) { db.exec("ROLLBACK"); throw error; }
    } else {
      header(path);
      checkSidecars(path);
      const immutableProbe = new DatabaseSync(pathToFileURL(path).href + "?immutable=1", { readOnly: true, timeout: 5000, allowExtension: false });
      try { immutableProbe.exec("PRAGMA trusted_schema=OFF"); schema(immutableProbe); } finally { immutableProbe.close(); }
      const probe = new DatabaseSync(path, { readOnly: true, timeout: 5000, allowExtension: false });
      try { probe.exec("PRAGMA trusted_schema=OFF"); schema(probe); } finally { probe.close(); }
      db = new DatabaseSync(path, { timeout: 5000, allowExtension: false });
    }
    db.exec("PRAGMA busy_timeout=5000; PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=ON");
    schema(db);
    if (db.prepare("PRAGMA journal_mode=WAL").get()?.journal_mode !== "wal") return fail("store");
    return db;
  } catch (error) {
    db?.close();
    if (error instanceof NotificationError) throw error;
    return fail("store");
  }
}

class NotificationInbox {
  readonly #db: DatabaseSync;
  readonly #authority: Authority;
  readonly #now: () => string;
  #closed = false;
  constructor(db: DatabaseSync, authority: Authority, now: () => string) {
    this.#db = db;
    this.#authority = authority;
    this.#now = now;
  }
  close(): void { if (!this.#closed) { this.#db.close(); this.#closed = true; } }

  #member(scope: MemberScope, action: MemberAction): void {
    let allowed = false;
    try { allowed = this.#authority.member(scope, action) === true; } catch { return fail("forbidden"); }
    if (!allowed) return fail("forbidden");
  }
  #visible(scope: MemberScope, event: Notice, action: SourceAction): boolean {
    try { return this.#authority.source(scope, Object.freeze(immutable(event)), action) === true; }
    catch { return false; }
  }
  #source(scope: MemberScope, event: Notice, action: SourceAction): void {
    if (!this.#visible(scope, event, action)) return fail("missing-or-hidden");
  }
  #transaction<T>(write: boolean, execute: () => T): T {
    let active = false;
    try {
      this.#db.exec(write ? "BEGIN IMMEDIATE" : "BEGIN");
      active = true;
      const value = execute();
      this.#db.exec("COMMIT");
      active = false;
      return value;
    } catch (error) {
      if (active) { try { this.#db.exec("ROLLBACK"); } catch { return fail("store"); } }
      if (error instanceof NotificationError) throw error;
      return fail("store");
    }
  }
  #preferences(scope: MemberScope): PreferenceSnapshot {
    const row = this.#db.prepare("SELECT revision,settings FROM notification_preferences WHERE workspace_id=? AND member_id=?").get(scope.workspaceId, scope.memberId);
    if (!row) return Object.freeze({ revision: 0, settings: defaultPreferences });
    return snapshotOf({ revision: row.revision, settings: parseJSON(row.settings) });
  }
  #entry(scope: MemberScope, ref: SourceRef): InboxEntry | undefined {
    const row = this.#db.prepare("SELECT * FROM notification_events WHERE workspace_id=? AND member_id=? AND host_id=? AND event_id=?")
      .get(scope.workspaceId, scope.memberId, ref.hostId, ref.eventId);
    return row ? entryOf(row) : undefined;
  }
  #entries(scope: MemberScope): InboxEntry[] {
    const rows = this.#db.prepare("SELECT * FROM notification_events WHERE workspace_id=? AND member_id=? LIMIT ?")
      .all(scope.workspaceId, scope.memberId, MEMBER_LIMIT + 1);
    if (rows.length > MEMBER_LIMIT) return fail("store");
    return rows.map(entryOf);
  }
  #capacity(scope: MemberScope, table: "notification_events" | "notification_preference_receipts"): void {
    const query = table === "notification_events" ?
      "SELECT count(*) AS total FROM notification_events WHERE workspace_id=? AND member_id=?" :
      "SELECT count(*) AS total FROM notification_preference_receipts WHERE workspace_id=? AND member_id=?";
    const row = this.#db.prepare(query).get(scope.workspaceId, scope.memberId);
    if (typeof row?.total !== "number" || row.total >= MEMBER_LIMIT) return fail("capacity");
  }
  preferences(scope: MemberScope): PreferenceSnapshot {
    const s = scopeOf(scope);
    return this.#transaction(false, () => {
      this.#member(s, "read");
      const snapshot = this.#preferences(s);
      this.#member(s, "read");
      return snapshot;
    });
  }
  setPreferences(scope: MemberScope, expectedRevision: number, requestId: string, settings: Preferences): PreferenceSnapshot {
    const s = scopeOf(scope), revision = integer(expectedRevision, 0, Number.MAX_SAFE_INTEGER - 1);
    const key = id(requestId), next = settingsOf(settings), requestDigest = digest({ revision, settings: next });
    return this.#transaction(true, () => {
      this.#member(s, "preferences");
      const receipt = this.#db.prepare("SELECT request_digest,response FROM notification_preference_receipts WHERE workspace_id=? AND member_id=? AND request_id=?").get(s.workspaceId, s.memberId, key);
      if (receipt) {
        if (receipt.request_digest !== requestDigest) return fail("key-reused");
        const response = snapshotOf(parseJSON(receipt.response));
        this.#member(s, "preferences");
        return response;
      }
      const saved = this.#preferences(s);
      if (saved.revision !== revision) return fail("stale");
      this.#capacity(s, "notification_preference_receipts");
      const response = Object.freeze({ revision: revision + 1, settings: next });
      this.#db.prepare("INSERT INTO notification_preferences(workspace_id,member_id,revision,settings) VALUES(?,?,?,?) ON CONFLICT(workspace_id,member_id) DO UPDATE SET revision=excluded.revision, settings=excluded.settings")
        .run(s.workspaceId, s.memberId, response.revision, JSON.stringify(next));
      this.#db.prepare("INSERT INTO notification_preference_receipts(workspace_id,member_id,request_id,request_digest,response) VALUES(?,?,?,?,?)")
        .run(s.workspaceId, s.memberId, key, requestDigest, JSON.stringify(response));
      this.#member(s, "preferences");
      return response;
    });
  }
  ingest(scope: MemberScope, notice: Notice): AdmissionReceipt {
    const s = scopeOf(scope), n = noticeOf(notice);
    return this.#transaction(true, () => {
      this.#member(s, "ingest");
      this.#source(s, n, "ingest");
      const previous = this.#entry(s, n.source);
      if (previous) {
        this.#source(s, immutable(previous), "ingest");
        if (digest(immutable(previous)) !== digest(n)) return fail("event-conflict");
        this.#member(s, "ingest"); this.#source(s, n, "ingest");
        return accepted;
      }
      if (n.occurredAt > instant(this.#now())) return fail("clock");
      this.#capacity(s, "notification_events");
      this.#db.prepare("INSERT INTO notification_events(workspace_id,member_id,host_id,event_id,agent_id,category,occurred_at,pinned,urgent,read_at,ack_at) VALUES(?,?,?,?,?,?,?,?,?,NULL,NULL)")
        .run(s.workspaceId, s.memberId, n.source.hostId, n.source.eventId, n.source.agentId, n.category, n.occurredAt, Number(n.pinned), Number(n.urgent));
      this.#member(s, "ingest"); this.#source(s, n, "ingest");
      return accepted;
    });
  }
  #mark(scope: MemberScope, source: SourceRef, action: "read-marker" | "acknowledge"): InboxEntry {
    const s = scopeOf(scope), ref = sourceOf(source);
    return this.#transaction(true, () => {
      this.#member(s, action); this.#member(s, "read");
      const previous = this.#entry(s, ref);
      if (!previous || previous.source.agentId !== ref.agentId) return fail("missing-or-hidden");
      this.#source(s, immutable(previous), action); this.#source(s, immutable(previous), "read");
      if ((action === "read-marker" && previous.readAt !== null) ||
          (action === "acknowledge" && previous.acknowledgedAt !== null)) {
        this.#member(s, action); this.#member(s, "read"); this.#source(s, immutable(previous), action); this.#source(s, immutable(previous), "read");
        return previous;
      }
      const at = instant(this.#now());
      if (at < previous.occurredAt || (previous.readAt !== null && at < previous.readAt)) return fail("clock");
      const next = Object.freeze({ ...previous, readAt: previous.readAt ?? at,
        acknowledgedAt: action === "acknowledge" ? at : previous.acknowledgedAt });
      this.#db.prepare("UPDATE notification_events SET read_at=?,ack_at=? WHERE workspace_id=? AND member_id=? AND host_id=? AND event_id=?")
        .run(next.readAt, next.acknowledgedAt, s.workspaceId, s.memberId, ref.hostId, ref.eventId);
      this.#member(s, action); this.#member(s, "read"); this.#source(s, immutable(previous), action); this.#source(s, immutable(previous), "read");
      return next;
    });
  }
  markRead(scope: MemberScope, source: SourceRef): InboxEntry { return this.#mark(scope, source, "read-marker"); }
  acknowledge(scope: MemberScope, source: SourceRef): InboxEntry { return this.#mark(scope, source, "acknowledge"); }

  inbox(scope: MemberScope): readonly InboxEntry[] {
    const s = scopeOf(scope);
    return this.#transaction(false, () => {
      this.#member(s, "read");
      const entries = this.#entries(s).filter(e => this.#visible(s, immutable(e), "read")).sort(compare);
      this.#member(s, "read");
      const visible = entries.filter(e => this.#visible(s, immutable(e), "read"));
      this.#member(s, "read");
      return Object.freeze(visible);
    });
  }
  today(scope: MemberScope): Today {
    const s = scopeOf(scope);
    return this.#transaction(false, () => {
      this.#member(s, "read");
      const p = this.#preferences(s), quiet = quietAt(p.settings, instant(this.#now()));
      const candidates = quiet || p.settings.attentionLimit === 0 ? [] :
        this.#entries(s).filter(e => e.acknowledgedAt === null && p.settings.categories.includes(e.category) && this.#visible(s, immutable(e), "read")).sort(compare);
      this.#member(s, "read");
      const items = candidates.filter(e => this.#visible(s, immutable(e), "read")).slice(0, p.settings.attentionLimit).map(entry => {
        const preview: Preview = p.settings.preview === "category" ?
          Object.freeze({ kind: "category", category: entry.category }) : Object.freeze({ kind: "generic" });
        return Object.freeze({ ...entry, preview });
      });
      this.#member(s, "read");
      return Object.freeze({ preferenceRevision: p.revision, quiet, items: Object.freeze(items), sound: items.length > 0 && p.settings.sound });
    });
  }
}
export function openNotificationInbox(path: string, mode: "create-new" | "open-existing", authority: Authority, now: () => string): NotificationInbox {
  if (typeof authority?.member !== "function" || typeof authority?.source !== "function" || typeof now !== "function") return fail("invalid");
  return new NotificationInbox(database(path, mode), authority, now);
}
