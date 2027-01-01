import { createHash, randomBytes } from "node:crypto";
import type { DatabaseSync, StatementSync } from "node:sqlite";

export const STREAM_TICKET_TTL_MS = 30_000;
export const MAX_TICKETS_PER_DEVICE = 16;
export const MAX_TICKETS_PER_STORE = 512;
const TICKET_BYTES = 32;
const MAXIMUM_CLOCK = Number.MAX_SAFE_INTEGER - STREAM_TICKET_TTL_MS;

type ErrorCode = "unauthorized" | "ticket_unavailable" | "capacity_exceeded" |
  "clock_unavailable" | "storage_unavailable";

export class StreamTicketError extends Error {
  readonly code: ErrorCode;

  constructor(code: ErrorCode) {
    super(code);
    this.name = "StreamTicketError";
    this.code = code;
  }
}

export type StreamScope = Readonly<{
  workspaceId: string;
  subjectId: string;
  deviceId: string;
  workspaceEpoch: string;
  authorizationRevision: string;
}>;

export type StreamAuthority = Readonly<StreamScope & {
  expiresAt: number;
  canStream: boolean;
}>;

export type IssuedTicket = Readonly<{ token: string; expiresAt: number }>;
export type StreamSessionResolver = (session: unknown) => StreamAuthority | null;

type Decision<T> = { readonly ok: true; readonly value: T } |
  { readonly ok: false; readonly reason: ErrorCode };

function fail(code: ErrorCode): never {
  throw new StreamTicketError(code);
}

function validIdentifier(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_-]{1,96}$/.test(value);
}

function validEpoch(value: unknown): value is string {
  return typeof value === "string" && /^(0|[1-9][0-9]{0,31})$/.test(value);
}

function scopeOf(value: StreamAuthority): StreamScope {
  return {
    workspaceId: value.workspaceId,
    subjectId: value.subjectId,
    deviceId: value.deviceId,
    workspaceEpoch: value.workspaceEpoch,
    authorizationRevision: value.authorizationRevision,
  };
}

function sameScope(a: StreamScope, b: StreamScope): boolean {
  return a.workspaceId === b.workspaceId && a.subjectId === b.subjectId &&
    a.deviceId === b.deviceId && a.workspaceEpoch === b.workspaceEpoch &&
    a.authorizationRevision === b.authorizationRevision;
}

function digestOfToken(input: unknown): Buffer {
  if (typeof input !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(input)) {
    fail("ticket_unavailable");
  }
  const bytes = Buffer.from(input, "base64url");
  try {
    if (bytes.byteLength !== TICKET_BYTES || bytes.toString("base64url") !== input) {
      fail("ticket_unavailable");
    }
    return createHash("sha256").update(bytes).digest();
  } finally {
    bytes.fill(0);
  }
}

const SCHEMA = [
  { type: "table", name: "stream_ticket_clock_v1", table: "stream_ticket_clock_v1", sql: `
CREATE TABLE main.stream_ticket_clock_v1 (
          slot INTEGER PRIMARY KEY CHECK (slot = 1),
          high_water_ms INTEGER NOT NULL CHECK (high_water_ms >= 0)
        ) STRICT
` },
  { type: "table", name: "stream_ticket_v1", table: "stream_ticket_v1", sql: `
CREATE TABLE main.stream_ticket_v1 (
          digest BLOB PRIMARY KEY NOT NULL CHECK (length(digest) = ${TICKET_BYTES}),
          workspace_id TEXT NOT NULL,
          subject_id TEXT NOT NULL,
          device_id TEXT NOT NULL,
          workspace_epoch TEXT NOT NULL,
          authorization_revision TEXT NOT NULL,
          expires_at_ms INTEGER NOT NULL CHECK (expires_at_ms > 0),
          consumed INTEGER NOT NULL DEFAULT 0 CHECK (consumed IN (0,1))
        ) STRICT
` },
  { type: "index", name: "stream_ticket_expiry_v1", table: "stream_ticket_v1", sql: `
CREATE INDEX main.stream_ticket_expiry_v1 ON stream_ticket_v1(expires_at_ms)
` },
  { type: "index", name: "stream_ticket_device_v1", table: "stream_ticket_v1", sql: `
CREATE INDEX main.stream_ticket_device_v1 ON stream_ticket_v1(workspace_id, subject_id, device_id)
` }
] as const;

function normalizedSql(value: string): string {
  return value.trim().replace(/^CREATE (TABLE|INDEX) main\./, "CREATE $1 ").replace(/\s+/g, " ");
}

function ownedSchema(db: DatabaseSync): boolean {
  const rows = db.prepare(`
    SELECT type, name, tbl_name, sql FROM main.sqlite_schema
    WHERE name NOT GLOB 'sqlite_*'
    LIMIT ?
  `).all(SCHEMA.length + 1);
  if (rows.length === 0) return false;
  if (rows.length !== SCHEMA.length || !SCHEMA.every(expected => rows.some(row =>
    row.type === expected.type && row.name === expected.name && row.tbl_name === expected.table &&
    typeof row.sql === "string" && normalizedSql(row.sql) === normalizedSql(expected.sql)))) {
    fail("storage_unavailable");
  }
  return true;
}

function initializeStore(db: DatabaseSync): void {
  const locations = db.prepare("PRAGMA database_list").all();
  if (db.location() === null || locations.length !== 1 || locations[0].name !== "main") {
    fail("storage_unavailable");
  }
  const existed = ownedSchema(db);
  db.exec("PRAGMA busy_timeout = 3000; PRAGMA trusted_schema = OFF; PRAGMA main.synchronous = FULL;");
  if (db.prepare("PRAGMA main.journal_mode = WAL").get()?.journal_mode !== "wal") {
    fail("storage_unavailable");
  }
  if (existed) return;
  db.exec("BEGIN IMMEDIATE");
  try {
    if (!ownedSchema(db)) for (const entry of SCHEMA) db.exec(entry.sql);
    db.exec("COMMIT");
  } catch (error) {
    if (db.isTransaction) db.exec("ROLLBACK");
    throw error;
  }
}

export class StreamTickets {
  readonly #db: DatabaseSync;
  readonly #resolve: StreamSessionResolver;
  readonly #clock: () => number;
  readonly #readClock: StatementSync;
  readonly #writeClock: StatementSync;
  readonly #prune: StatementSync;
  readonly #countStore: StatementSync;
  readonly #countDevice: StatementSync;
  readonly #insert: StatementSync;
  readonly #consume: StatementSync;

  constructor(db: DatabaseSync, resolve: StreamSessionResolver, clock: () => number = Date.now) {
    this.#db = db;
    this.#resolve = resolve;
    this.#clock = clock;
    try {
      initializeStore(db);
      this.#readClock = db.prepare("SELECT high_water_ms FROM main.stream_ticket_clock_v1 WHERE slot = 1");
      this.#writeClock = db.prepare(`
        INSERT INTO main.stream_ticket_clock_v1 (slot, high_water_ms) VALUES (1, ?)
        ON CONFLICT (slot) DO UPDATE SET high_water_ms = excluded.high_water_ms
      `);
      this.#prune = db.prepare("DELETE FROM main.stream_ticket_v1 WHERE expires_at_ms <= ?");
      this.#countStore = db.prepare("SELECT count(*) AS total FROM main.stream_ticket_v1");
      this.#countDevice = db.prepare(`
        SELECT count(*) AS total FROM main.stream_ticket_v1
        WHERE workspace_id = ? AND subject_id = ? AND device_id = ?
      `);
      this.#insert = db.prepare(`
        INSERT INTO main.stream_ticket_v1
          (digest, workspace_id, subject_id, device_id, workspace_epoch, authorization_revision, expires_at_ms)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `);
      this.#consume = db.prepare(`
        UPDATE main.stream_ticket_v1 SET consumed = 1
        WHERE digest = ? AND workspace_id = ? AND subject_id = ? AND device_id = ?
          AND workspace_epoch = ? AND authorization_revision = ? AND expires_at_ms > ? AND consumed = 0
      `);
    } catch {
      fail("storage_unavailable");
    }
  }

  #time(): number {
    let now: number;
    try {
      now = this.#clock();
    } catch {
      return fail("clock_unavailable");
    }
    if (!Number.isSafeInteger(now) || now < 0 || now > MAXIMUM_CLOCK) fail("clock_unavailable");
    return now;
  }

  #authorize(session: unknown, now: number): StreamAuthority {
    let value: StreamAuthority | null;
    try {
      value = this.#resolve(session);
    } catch {
      return fail("unauthorized");
    }
    if (!value || !validIdentifier(value.workspaceId) || !validIdentifier(value.subjectId) ||
        !validIdentifier(value.deviceId) || !validEpoch(value.workspaceEpoch) ||
        !validIdentifier(value.authorizationRevision) || value.canStream !== true ||
        !Number.isSafeInteger(value.expiresAt) || value.expiresAt <= now) fail("unauthorized");
    return { ...scopeOf(value), expiresAt: value.expiresAt, canStream: true };
  }

  #advanceClock(now: number): boolean {
    const previous = this.#readClock.get();
    if (previous) {
      const highWater = previous.high_water_ms;
      if (typeof highWater !== "number" || !Number.isSafeInteger(highWater) || highWater < 0) {
        fail("storage_unavailable");
      }
      if (now < highWater) return false;
      if (now === highWater) return true;
    }
    this.#writeClock.run(now);
    return true;
  }

  #transact<T>(body: () => Decision<T>): T {
    let begun = false;
    let result: Decision<T>;
    try {
      this.#db.exec("BEGIN IMMEDIATE");
      begun = true;
      result = body();
      this.#db.exec("COMMIT");
    } catch (error) {
      if (begun) {
        try {
          this.#db.exec("ROLLBACK");
        } catch {
          return fail("storage_unavailable");
        }
      }
      if (error instanceof StreamTicketError) throw error;
      return fail("storage_unavailable");
    }
    if (!result.ok) fail(result.reason);
    return result.value;
  }

  #expected<T>(codes: readonly ErrorCode[], body: () => T): Decision<T> {
    try {
      return { ok: true, value: body() };
    } catch (error) {
      if (error instanceof StreamTicketError && codes.includes(error.code))
        return { ok: false, reason: error.code };
      throw error;
    }
  }

  #admit<T, P>(session: unknown, prepare: () => P,
    operation: (now: number, authority: StreamAuthority, payload: P) => Decision<T>): T {
    const initialTime = this.#time();
    const initial = this.#expected(["unauthorized", "ticket_unavailable"], () => ({
      authority: this.#authorize(session, initialTime),
      payload: prepare(),
    }));
    return this.#transact<T>(() => {
      const initialClock = this.#advanceClock(initialTime);
      if (!initial.ok) return initial;
      const lockedTime = this.#expected(["clock_unavailable"], () => this.#time());
      if (!lockedTime.ok) return lockedTime;
      const now = lockedTime.value;
      const lockedClock = this.#advanceClock(now);
      const lockedAuthority = this.#expected(["unauthorized"], () => this.#authorize(session, now));
      if (!lockedAuthority.ok) return lockedAuthority;
      const authority = lockedAuthority.value;
      if (!sameScope(initial.value.authority, authority)) return { ok: false, reason: "unauthorized" };
      if (!initialClock || !lockedClock) return { ok: false, reason: "clock_unavailable" };
      return operation(now, authority, initial.value.payload);
    });
  }

  issue(session: unknown): IssuedTicket {
    return this.#admit<IssuedTicket, undefined>(session, () => undefined, (now, authority) => {
      this.#prune.run(now);
      const total = this.#countStore.get()?.total;
      const device = this.#countDevice.get(authority.workspaceId, authority.subjectId, authority.deviceId)?.total;
      if (typeof total !== "number" || typeof device !== "number") fail("storage_unavailable");
      if (total >= MAX_TICKETS_PER_STORE || device >= MAX_TICKETS_PER_DEVICE) {
        return { ok: false, reason: "capacity_exceeded" };
      }
      const secret = randomBytes(TICKET_BYTES);
      const expiresAt = Math.min(now + STREAM_TICKET_TTL_MS, authority.expiresAt);
      try {
        this.#insert.run(createHash("sha256").update(secret).digest(), authority.workspaceId,
          authority.subjectId, authority.deviceId, authority.workspaceEpoch,
          authority.authorizationRevision, expiresAt);
        return { ok: true, value: { token: secret.toString("base64url"), expiresAt } };
      } finally {
        secret.fill(0);
      }
    });
  }

  consume(session: unknown, token: unknown): StreamScope {
    return this.#admit<StreamScope, Buffer>(session, () => digestOfToken(token), (now, authority, digest) => {
      this.#prune.run(now);
      const result = this.#consume.run(digest, authority.workspaceId, authority.subjectId,
        authority.deviceId, authority.workspaceEpoch, authority.authorizationRevision, now);
      if (result.changes !== 1) return { ok: false, reason: "ticket_unavailable" };
      return { ok: true, value: scopeOf(authority) };
    });
  }
}
