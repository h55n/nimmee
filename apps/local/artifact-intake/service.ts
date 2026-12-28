import { createHash, randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import type { DatabaseSync, StatementSync } from "node:sqlite";

export const MAX_ARTIFACT_BYTES = 1_048_576;
export const MAX_ARTIFACT_COUNT = 64;
const MAX_STAGE_CHUNKS = 4_096;
const MAX_CONCURRENT_STAGES = 4;
const STAGE_TIMEOUT_MS = 15_000;

type ContentType = "text/plain" | "application/json";
type State = "reserved" | "quarantined" | "ready" | "rejected";
type Operation = "read" | "write";
type ErrorCode = "unauthorized" | "not_found" | "invalid_request" | "key_reused" |
  "capacity_exceeded" | "not_staged" | "content_rejected" | "integrity_mismatch" |
  "stage_busy" | "stage_timeout" | "source_failed" | "storage_unavailable";

export class IntakeError extends Error {
  readonly code: ErrorCode;

  constructor(code: ErrorCode) {
    super(code);
    this.name = "IntakeError";
    this.code = code;
  }
}

export type ArtifactAuthority = Readonly<{
  workspaceId: string;
  subjectId: string;
  revision: string;
  expiresAt: number;
  read: boolean;
  write: boolean;
}>;

export type SessionResolver = (session: unknown) => ArtifactAuthority | null;

export type ArtifactReservation = Readonly<{
  requestKey: string;
  length: number;
  digest: string;
  contentType: ContentType;
}>;

export type ArtifactMetadata = Readonly<{
  id: string;
  length: number;
  digest: string;
  contentType: ContentType;
  state: State;
}>;

export type ReadyArtifact = Readonly<{
  metadata: ArtifactMetadata & { readonly state: "ready" };
  bytes: Uint8Array;
}>;

type Claim = Readonly<{
  workspaceId: string;
  subjectId: string;
  revision: string;
}>;

type Row = Readonly<{
  metadata: ArtifactMetadata;
  revision: string;
  bytes: Uint8Array | null;
}>;

function fail(code: ErrorCode): never {
  throw new IntakeError(code);
}

function validIdentifier(value: unknown): value is string {
  return typeof value === "string" && /^[a-zA-Z0-9_-]{1,96}$/.test(value);
}

function validDigest(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
}

function validContentType(value: unknown): value is ContentType {
  return value === "text/plain" || value === "application/json";
}

function validLength(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) &&
    value >= 0 && value <= MAX_ARTIFACT_BYTES;
}

function validState(value: unknown): value is State {
  return value === "reserved" || value === "quarantined" || value === "ready" ||
    value === "rejected";
}

function requestOf(input: unknown): ArtifactReservation {
  if (typeof input !== "object" || input === null) fail("invalid_request");
  const keys = ["requestKey", "length", "digest", "contentType"] as const;
  const proto = Object.getPrototypeOf(input);
  if (proto !== Object.prototype && proto !== null) fail("invalid_request");
  const descriptors = Object.getOwnPropertyDescriptors(input);
  if (Reflect.ownKeys(descriptors).length !== keys.length ||
      keys.some(key => !Object.hasOwn(descriptors, key) || !("value" in descriptors[key]))) {
    fail("invalid_request");
  }
  const requestKey: unknown = descriptors.requestKey.value;
  const length: unknown = descriptors.length.value;
  const digest: unknown = descriptors.digest.value;
  const contentType: unknown = descriptors.contentType.value;
  if (!validIdentifier(requestKey) || !validLength(length) || !validDigest(digest) ||
      !validContentType(contentType)) fail("invalid_request");
  return { requestKey, length, digest, contentType };
}

function artifactIdOf(input: unknown): string {
  if (typeof input !== "string" ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(input)) {
    fail("not_found");
  }
  return input;
}

function rowOf(row: Record<string, unknown> | undefined): Row {
  if (!row) fail("not_found");
  if (typeof row.id !== "string" || !validLength(row.length_bytes) || !validDigest(row.digest) ||
      !validContentType(row.content_type) || !validState(row.state) ||
      !validIdentifier(row.authorization_revision) ||
      !(row.content === null || row.content instanceof Uint8Array)) {
    fail("storage_unavailable");
  }
  return {
    metadata: {
      id: row.id,
      length: row.length_bytes,
      digest: row.digest,
      contentType: row.content_type,
      state: row.state,
    },
    revision: row.authorization_revision,
    bytes: row.content,
  };
}

function sameClaim(left: Claim, right: Claim): boolean {
  return left.workspaceId === right.workspaceId && left.subjectId === right.subjectId &&
    left.revision === right.revision;
}

function verifyBytes(bytes: Uint8Array, expected: ArtifactMetadata): void {
  if (bytes.byteLength !== expected.length ||
      createHash("sha256").update(bytes).digest("hex") !== expected.digest) {
    fail("integrity_mismatch");
  }
}

function validatedBytes(row: Row): Uint8Array {
  if (!row.bytes) fail("storage_unavailable");
  verifyBytes(row.bytes, row.metadata);
  return row.bytes;
}

function acceptsContent(bytes: Uint8Array, contentType: ContentType): boolean {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return false;
  }
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/u.test(text)) return false;
  if (contentType === "text/plain") return true;
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

async function readBounded(
  source: ReadableStream<Uint8Array>,
  expected: ArtifactMetadata,
): Promise<Uint8Array> {
  if (!(source instanceof ReadableStream)) fail("source_failed");
  const deadlineAt = performance.now() + STAGE_TIMEOUT_MS;
  const checkDeadline = () => {
    if (performance.now() >= deadlineAt) fail("stage_timeout");
  };
  let reader: ReadableStreamDefaultReader<Uint8Array>;
  try {
    reader = source.getReader();
  } catch {
    return fail(performance.now() >= deadlineAt ? "stage_timeout" : "source_failed");
  }
  const bytes = new Uint8Array(expected.length);
  let offset = 0;
  let chunks = 0;
  let finished = false;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timeout = setTimeout(() => reject(new IntakeError("stage_timeout")), Math.max(1, Math.ceil(deadlineAt - performance.now())));
  });
  try {
    for (;;) {
      checkDeadline();
      const result = await Promise.race([reader.read(), deadline]);
      checkDeadline();
      if (result.done) {
        finished = true;
        break;
      }
      const chunk = result.value;
      if (!(chunk instanceof Uint8Array)) fail("source_failed");
      if (++chunks > MAX_STAGE_CHUNKS || chunk.byteLength > expected.length - offset) {
        fail("integrity_mismatch");
      }
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    if (offset !== expected.length) fail("integrity_mismatch");
    verifyBytes(bytes, expected);
    checkDeadline();
    return bytes;
  } catch (error) {
    if (error instanceof IntakeError) throw error;
    checkDeadline();
    return fail("source_failed");
  } finally {
    if (timeout !== undefined) clearTimeout(timeout);
    if (!finished) void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

const SCHEMA = [{ type: "table", name: "artifact_intake_v1", table: "artifact_intake_v1", sql: `
CREATE TABLE main.artifact_intake_v1 (
          id TEXT PRIMARY KEY NOT NULL,
          workspace_id TEXT NOT NULL,
          subject_id TEXT NOT NULL,
          authorization_revision TEXT NOT NULL,
          request_key TEXT NOT NULL,
          length_bytes INTEGER NOT NULL CHECK (length_bytes BETWEEN 0 AND ${MAX_ARTIFACT_BYTES}),
          digest TEXT NOT NULL CHECK (length(digest) = 64),
          content_type TEXT NOT NULL CHECK (content_type IN ('text/plain', 'application/json')),
          state TEXT NOT NULL CHECK (state IN ('reserved', 'quarantined', 'ready', 'rejected')),
          content BLOB,
          UNIQUE (workspace_id, subject_id, request_key),
          CHECK (
            (state IN ('reserved', 'rejected') AND content IS NULL)
            OR (state IN ('quarantined', 'ready') AND typeof(content) = 'blob'
                AND length(content) = length_bytes)
          )
        ) STRICT
` }] as const;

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

export class ArtifactIntake {
  readonly #db: DatabaseSync;
  readonly #resolve: SessionResolver;
  readonly #now: () => number;
  readonly #byId: StatementSync;
  readonly #byKey: StatementSync;
  readonly #count: StatementSync;
  readonly #insert: StatementSync;
  readonly #setQuarantine: StatementSync;
  readonly #setReady: StatementSync;
  readonly #setRejected: StatementSync;
  #activeStages = 0;

  constructor(db: DatabaseSync, resolve: SessionResolver, now: () => number = Date.now) {
    this.#db = db;
    this.#resolve = resolve;
    this.#now = now;
    try {
      initializeStore(db);
      this.#byId = db.prepare("SELECT * FROM main.artifact_intake_v1 WHERE workspace_id = ? AND subject_id = ? AND id = ?");
      this.#byKey = db.prepare("SELECT * FROM main.artifact_intake_v1 WHERE workspace_id = ? AND subject_id = ? AND request_key = ?");
      this.#count = db.prepare("SELECT count(*) AS total FROM main.artifact_intake_v1");
      this.#insert = db.prepare(`
        INSERT INTO main.artifact_intake_v1 (
          id, workspace_id, subject_id, authorization_revision, request_key, length_bytes,
          digest, content_type, state
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'reserved')
      `);
      this.#setQuarantine = db.prepare(`
        UPDATE main.artifact_intake_v1 SET state = 'quarantined', content = ?
        WHERE workspace_id = ? AND subject_id = ? AND id = ? AND state = 'reserved'
      `);
      this.#setReady = db.prepare(`
        UPDATE main.artifact_intake_v1 SET state = 'ready'
        WHERE workspace_id = ? AND subject_id = ? AND id = ? AND state = 'quarantined'
      `);
      this.#setRejected = db.prepare(`
        UPDATE main.artifact_intake_v1 SET state = 'rejected', content = NULL
        WHERE workspace_id = ? AND subject_id = ? AND id = ? AND state = 'quarantined'
      `);
    } catch {
      fail("storage_unavailable");
    }
  }

  #authorize(session: unknown, operation: Operation): Claim {
    let authority: ArtifactAuthority | null;
    let now: number;
    try {
      authority = this.#resolve(session);
      now = this.#now();
    } catch {
      return fail("unauthorized");
    }
    if (!authority || !validIdentifier(authority.workspaceId) || !validIdentifier(authority.subjectId) ||
        !validIdentifier(authority.revision) || !Number.isSafeInteger(now) ||
        !Number.isSafeInteger(authority.expiresAt) || now >= authority.expiresAt ||
        authority[operation] !== true) fail("unauthorized");
    return {
      workspaceId: authority.workspaceId,
      subjectId: authority.subjectId,
      revision: authority.revision,
    };
  }

  #transaction<T>(fn: () => T): T {
    let begun = false;
    try {
      this.#db.exec("BEGIN IMMEDIATE");
      begun = true;
      const result = fn();
      this.#db.exec("COMMIT");
      return result;
    } catch (error) {
      if (begun) {
        try {
          this.#db.exec("ROLLBACK");
        } catch {
          return fail("storage_unavailable");
        }
      }
      if (error instanceof IntakeError) throw error;
      return fail("storage_unavailable");
    }
  }

  #owned(claim: Claim, id: string, requireRevision: boolean): Row {
    let row: Record<string, unknown> | undefined;
    try {
      row = this.#byId.get(claim.workspaceId, claim.subjectId, id);
    } catch {
      return fail("storage_unavailable");
    }
    const found = rowOf(row);
    if (requireRevision && found.revision !== claim.revision) fail("not_found");
    return found;
  }

  reserve(session: unknown, input: unknown): ArtifactMetadata {
    const initial = this.#authorize(session, "write");
    let request: ArtifactReservation;
    try {
      request = requestOf(input);
    } catch {
      return fail("invalid_request");
    }
    return this.#transaction(() => {
      const claim = this.#authorize(session, "write");
      if (!sameClaim(initial, claim)) fail("unauthorized");
      const existing = this.#byKey.get(claim.workspaceId, claim.subjectId, request.requestKey);
      if (existing) {
        const row = rowOf(existing);
        if (row.revision !== claim.revision ||
            row.metadata.digest !== request.digest || row.metadata.length !== request.length ||
            row.metadata.contentType !== request.contentType) fail("key_reused");
        return row.metadata;
      }
      const count = this.#count.get()?.total;
      if (typeof count !== "number") fail("storage_unavailable");
      if (count >= MAX_ARTIFACT_COUNT) fail("capacity_exceeded");
      const id = randomUUID();
      this.#insert.run(id, claim.workspaceId, claim.subjectId, claim.revision, request.requestKey,
        request.length, request.digest, request.contentType);
      return {
        id,
        length: request.length,
        digest: request.digest,
        contentType: request.contentType,
        state: "reserved",
      };
    });
  }

  async stage(
    session: unknown,
    artifactId: unknown,
    source: ReadableStream<Uint8Array>,
  ): Promise<ArtifactMetadata> {
    const initial = this.#authorize(session, "write");
    const id = artifactIdOf(artifactId);
    const original = this.#owned(initial, id, true);
    if (original.metadata.state === "rejected") fail("content_rejected");
    if (this.#activeStages >= MAX_CONCURRENT_STAGES) fail("stage_busy");
    this.#activeStages++;
    try {
      const bytes = await readBounded(source, original.metadata);
      return this.#transaction(() => {
        const claim = this.#authorize(session, "write");
        if (!sameClaim(initial, claim)) fail("unauthorized");
        const current = this.#owned(claim, id, true);
        if (current.metadata.state === "rejected") fail("content_rejected");
        if (current.metadata.state !== "reserved") {
          validatedBytes(current);
          return current.metadata;
        }
        const updated = this.#setQuarantine.run(bytes, claim.workspaceId, claim.subjectId, id);
        if (updated.changes !== 1) fail("storage_unavailable");
        return { ...current.metadata, state: "quarantined" };
      });
    } finally {
      this.#activeStages--;
    }
  }

  complete(session: unknown, artifactId: unknown): ArtifactMetadata {
    const initial = this.#authorize(session, "write");
    const id = artifactIdOf(artifactId);
    const metadata = this.#transaction(() => {
      const claim = this.#authorize(session, "write");
      if (!sameClaim(initial, claim)) fail("unauthorized");
      const current = this.#owned(claim, id, true);
      if (current.metadata.state === "reserved") fail("not_staged");
      if (current.metadata.state === "rejected") return current.metadata;
      const bytes = validatedBytes(current);
      if (current.metadata.state === "ready") return current.metadata;
      const allowed = acceptsContent(bytes, current.metadata.contentType);
      const update = (allowed ? this.#setReady : this.#setRejected)
        .run(claim.workspaceId, claim.subjectId, id);
      if (update.changes !== 1) fail("storage_unavailable");
      return { ...current.metadata, state: allowed ? "ready" as const : "rejected" as const };
    });
    if (metadata.state === "rejected") fail("content_rejected");
    return metadata;
  }

  read(session: unknown, artifactId: unknown): ReadyArtifact {
    const claim = this.#authorize(session, "read");
    const row = this.#owned(claim, artifactIdOf(artifactId), false);
    if (row.metadata.state !== "ready") fail("not_found");
    const bytes = validatedBytes(row);
    return { metadata: { ...row.metadata, state: "ready" }, bytes: new Uint8Array(bytes) };
  }
}
