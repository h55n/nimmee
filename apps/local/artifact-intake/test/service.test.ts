import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  ArtifactIntake, IntakeError, MAX_ARTIFACT_BYTES, MAX_ARTIFACT_COUNT,
} from "../service.ts";
import type { ArtifactAuthority, ArtifactMetadata, ArtifactReservation } from "../service.ts";

const defaultAuthority: ArtifactAuthority = {
  workspaceId: "workspace-a", subjectId: "subject-a", revision: "r1",
  expiresAt: 10_000, read: true, write: true,
};
const authToken = "fixture-session";
const child = promisify(execFile);
const worker = fileURLToPath(new URL("./process-worker.ts", import.meta.url));

function request(bytes: Uint8Array, requestKey = "upload-1",
    contentType: ArtifactReservation["contentType"] = "text/plain"): ArtifactReservation {
  return { requestKey, contentType, length: bytes.byteLength,
    digest: createHash("sha256").update(bytes).digest("hex") };
}

function stream(...chunks: Uint8Array[]): ReadableStream<Uint8Array> {
  let next = 0;
  return new ReadableStream({
    pull(controller) {
      if (next < chunks.length) controller.enqueue(chunks[next++]);
      else controller.close();
    },
  }, { highWaterMark: 0 });
}

function code(value: IntakeError["code"]): (error: unknown) => boolean {
  return error => error instanceof IntakeError && error.code === value && error.message === value;
}

async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "nimmee-artifact-"));
  const path = join(dir, "private.sqlite");
  let db = new DatabaseSync(path);
  t.after(async () => {
    if (db.isOpen) db.close();
    await rm(dir, { recursive: true, force: true });
  });
  let authority: ArtifactAuthority | null = defaultAuthority;
  let now = 1;
  const setup = () => new ArtifactIntake(db, session => session === authToken ? authority : null, () => now);
  return {
    get db() { return db; },
    path,
    service: setup(),
    authorize(next: ArtifactAuthority | null) { authority = next; },
    setTime(next: number) { now = next; },
    reopen() {
      if (db.isOpen) db.close();
      db = new DatabaseSync(path);
      return setup();
    },
  };
}

test("actual SQLite stages exact Unicode bytes, hides quarantine, and replays readiness on restart", async t => {
  const f = await fixture(t);
  const content = Buffer.from("Line 1\r\nनमस्ते, مرحبا 😄\n");
  const parameters = request(content);
  const reserved = f.service.reserve(authToken, parameters);
  assert.equal(reserved.state, "reserved");
  assert.deepEqual(f.service.reserve(authToken, parameters), reserved);
  assert.throws(() => f.service.read(authToken, reserved.id), code("not_found"));
  assert.throws(() => f.service.complete(authToken, reserved.id), code("not_staged"));
  const quarantined = await f.service.stage(authToken, reserved.id,
    stream(content.subarray(0, 10), content.subarray(10)));
  assert.equal(quarantined.state, "quarantined");
  const resumed = f.reopen();
  assert.throws(() => resumed.read(authToken, reserved.id), code("not_found"));
  const ready = resumed.complete(authToken, reserved.id);
  assert.equal(ready.state, "ready");
  assert.deepEqual(resumed.complete(authToken, reserved.id), ready);
  assert.deepEqual(resumed.reserve(authToken, parameters), ready);
  const first = resumed.read(authToken, reserved.id);
  assert.deepEqual(Buffer.from(first.bytes), content);
  first.bytes[0] = 0;
  assert.deepEqual(Buffer.from(f.reopen().read(authToken, reserved.id).bytes), content);
  assert((await stat(f.path)).size > 0);
});

test("idempotency rejects changed length, digest, content type, and authorization revision", async t => {
  const f = await fixture(t);
  const content = Buffer.from("{}");
  const input = request(content);
  f.service.reserve(authToken, input);
  for (const changed of [
    { ...input, length: 1 }, { ...input, digest: "0".repeat(64) },
    { ...input, contentType: "application/json" },
  ]) {
    assert.throws(() => f.service.reserve(authToken, changed), code("key_reused"));
  }
  f.authorize({ ...defaultAuthority, revision: "r2" });
  assert.throws(() => f.service.reserve(authToken, input), code("key_reused"));
});

test("scoped fresh authority is checked before source bytes, write and ready read", async t => {
  const f = await fixture(t);
  const content = Buffer.from("safe");
  const reserved = f.service.reserve(authToken, request(content));
  let pulls = 0;
  const input = new ReadableStream<Uint8Array>({
    pull(controller) {
      pulls++;
      controller.enqueue(content);
      controller.close();
    },
  }, { highWaterMark: 0 });
  for (const different of [
    { ...defaultAuthority, workspaceId: "workspace-b" },
    { ...defaultAuthority, subjectId: "subject-b" },
    { ...defaultAuthority, revision: "r2" },
  ]) {
    f.authorize(different);
    await assert.rejects(f.service.stage(authToken, reserved.id, input), code("not_found"));
    assert.throws(() => f.service.complete(authToken, reserved.id), code("not_found"));
  }
  assert.equal(pulls, 0);
  f.authorize({ ...defaultAuthority, write: false });
  await assert.rejects(f.service.stage(authToken, reserved.id, input), code("unauthorized"));
  assert.equal(pulls, 0);
  f.authorize(defaultAuthority);
  await f.service.stage(authToken, reserved.id, input);
  f.service.complete(authToken, reserved.id);
  f.authorize({ ...defaultAuthority, workspaceId: "workspace-b" });
  assert.throws(() => f.service.read(authToken, reserved.id), code("not_found"));
  f.authorize({ ...defaultAuthority, subjectId: "subject-b" });
  assert.throws(() => f.service.read(authToken, reserved.id), code("not_found"));
  f.authorize({ ...defaultAuthority, read: false });
  assert.throws(() => f.service.read(authToken, reserved.id), code("unauthorized"));
  f.authorize({ ...defaultAuthority, revision: "r3", write: false });
  assert.equal(f.service.read(authToken, reserved.id).metadata.state, "ready");
  f.setTime(defaultAuthority.expiresAt);
  assert.throws(() => f.service.read(authToken, reserved.id), code("unauthorized"));
});

test("revocation during an asynchronous stage does not commit bytes", async t => {
  const f = await fixture(t);
  const content = Buffer.from("revoke while reading");
  const reserved = f.service.reserve(authToken, request(content));
  const input = new ReadableStream<Uint8Array>({
    pull(controller) {
      f.authorize(null);
      controller.enqueue(content);
      controller.close();
    },
  }, { highWaterMark: 0 });
  await assert.rejects(f.service.stage(authToken, reserved.id, input), code("unauthorized"));
  f.authorize(defaultAuthority);
  assert.throws(() => f.service.complete(authToken, reserved.id), code("not_staged"));
  assert.equal(f.db.prepare("SELECT content FROM artifact_intake_v1 WHERE id = ?").get(reserved.id)?.content, null);
});

test("rejects unbound workspace selectors, accessors, paths, media types and sizes", async t => {
  const f = await fixture(t);
  const synthetic = Buffer.from("plain");
  const valid = request(synthetic);
  let getterInvoked = false;
  const malformed = {
    ...valid,
    get length() { getterInvoked = true; return 1; },
  };
  for (const received of [
    null, [], malformed, { ...valid, workspaceId: "forged" },
    { ...valid, length: MAX_ARTIFACT_BYTES + 1 }, { ...valid, length: -1 }, { ...valid, length: 2.5 },
    { ...valid, digest: valid.digest.toUpperCase() }, { ...valid, requestKey: "../escape" },
    { ...valid, contentType: "text/html" }, { ...valid, contentType: "image/svg+xml" },
  ]) {
    assert.throws(() => f.service.reserve(authToken, received), code("invalid_request"));
  }
  assert.equal(getterInvoked, false);
  assert.throws(() => f.service.read(authToken, "../private.sqlite"), code("not_found"));
  assert.equal(f.db.prepare("SELECT count(*) AS n FROM artifact_intake_v1").get()?.n, 0);
});

test("mismatched and unbounded streams leave no staged bytes; exact retry can proceed", async t => {
  const f = await fixture(t);
  const content = Buffer.from("abc");
  const { id } = f.service.reserve(authToken, request(content));
  for (const input of [stream(Buffer.from("ab")), stream(Buffer.from("abcd")),
    stream(Buffer.from("abx")), stream(...Array.from({ length: 4097 }, () => Buffer.alloc(0)))]) {
    await assert.rejects(f.service.stage(authToken, id, input), code("integrity_mismatch"));
    assert.throws(() => f.service.complete(authToken, id), code("not_staged"));
  }
  const bad = new ReadableStream<Uint8Array>({
    pull(controller) { controller.error(new Error("opaque source detail")); },
  }, { highWaterMark: 0 });
  await assert.rejects(f.service.stage(authToken, id, bad), code("source_failed"));
  assert.equal(f.db.prepare("SELECT content FROM artifact_intake_v1 WHERE id = ?").get(id)?.content, null);
  assert.equal((await f.service.stage(authToken, id, stream(content))).state, "quarantined");
});

test("stalled stages time out, cancel their sources and preserve no partial upload", async t => {
  const f = await fixture(t);
  const content = Buffer.from("stalled");
  const { id } = f.service.reserve(authToken, request(content));
  let cancelled = false;
  const stalled = new ReadableStream<Uint8Array>({
    cancel() { cancelled = true; },
  }, { highWaterMark: 0 });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const pending = f.service.stage(authToken, id, stalled);
  const rejected = assert.rejects(pending, code("stage_timeout"));
  t.mock.timers.tick(15_000);
  await rejected;
  assert(cancelled);
  assert.throws(() => f.service.complete(authToken, id), code("not_staged"));
});

test("in-flight stage capacity rejects the fifth source before it is pulled", async t => {
  const f = await fixture(t);
  const content = Buffer.from("four");
  const { id } = f.service.reserve(authToken, request(content));
  const controllers: ReadableStreamDefaultController<Uint8Array>[] = [];
  const inflight = Array.from({ length: 4 }, () => f.service.stage(authToken, id,
    new ReadableStream({ start(controller) { controllers.push(controller); } }, { highWaterMark: 0 })));
  let pulls = 0;
  const fifth = new ReadableStream<Uint8Array>({
    pull(controller) { pulls++; controller.close(); },
  }, { highWaterMark: 0 });
  await assert.rejects(f.service.stage(authToken, id, fifth), code("stage_busy"));
  assert.equal(pulls, 0);
  for (const c of controllers) { c.enqueue(content); c.close(); }
  const outcomes = await Promise.all(inflight);
  assert(outcomes.every(result => result.state === "quarantined" && result.id === id));
  assert.equal(f.db.prepare("SELECT count(*) AS n FROM artifact_intake_v1").get()?.n, 1);
});

test("content policy logically discards malformed UTF-8, unsafe controls, and invalid JSON", async t => {
  const f = await fixture(t);
  const bad: [Buffer, ArtifactReservation["contentType"]][] = [
    [Buffer.from([0xc0, 0xaf]), "text/plain"], [Buffer.from("start\u0000end"), "text/plain"],
    [Buffer.from('{"truncated":'), "application/json"],
  ];
  for (const [i, [bytes, type]] of bad.entries()) {
    const service = f.reopen();
    const { id } = service.reserve(authToken, request(bytes, "bad-" + i, type));
    assert.equal((await service.stage(authToken, id, stream(bytes))).state, "quarantined");
    assert.throws(() => service.complete(authToken, id), code("content_rejected"));
    assert.throws(() => service.read(authToken, id), code("not_found"));
    assert.deepEqual({ ...f.db.prepare("SELECT state, content FROM artifact_intake_v1 WHERE id = ?").get(id) },
      { state: "rejected", content: null });
    assert.throws(() => f.reopen().complete(authToken, id), code("content_rejected"));
  }
});

test("valid JSON keeps exact bytes and empty UTF-8 text is valid", async t => {
  const f = await fixture(t);
  const json = Buffer.from(' {\n "fixture": "😄", "items": [1, 2]\n}\r\n');
  const inputs: [Buffer, ArtifactReservation["contentType"]][] = [
    [json, "application/json"], [Buffer.alloc(0), "text/plain"],
  ];
  for (const [i, [bytes, type]] of inputs.entries()) {
    const { id } = f.reopen().reserve(authToken, request(bytes, "good-" + i, type));
    const service = f.reopen();
    await service.stage(authToken, id, stream(bytes));
    assert.equal(service.complete(authToken, id).contentType, type);
    assert.deepEqual(Buffer.from(service.read(authToken, id).bytes), bytes);
  }
});

test("rechecks digest before promotion and on every authorized read", async t => {
  const f = await fixture(t);
  const expected = Buffer.from("abc");
  const modified = Buffer.from("xyz");
  for (const [i, readyBeforeTampering] of [false, true].entries()) {
    const { id } = f.service.reserve(authToken, request(expected, "corrupt-" + i));
    await f.service.stage(authToken, id, stream(expected));
    if (readyBeforeTampering) f.service.complete(authToken, id);
    f.db.prepare("UPDATE artifact_intake_v1 SET content = ? WHERE id = ?").run(modified, id);
    if (readyBeforeTampering) assert.throws(() => f.service.read(authToken, id), code("integrity_mismatch"));
    else assert.throws(() => f.service.complete(authToken, id), code("integrity_mismatch"));
  }
});

test("accepts the exact byte and row limits and preserves retries at capacity", async t => {
  const f = await fixture(t);
  const bytes = Buffer.alloc(MAX_ARTIFACT_BYTES, 97);
  const first = request(bytes);
  const { id } = f.service.reserve(authToken, first);
  await f.service.stage(authToken, id, stream(bytes.subarray(0, 400_000), bytes.subarray(400_000)));
  assert.equal(f.service.complete(authToken, id).length, MAX_ARTIFACT_BYTES);
  for (let n = 1; n < MAX_ARTIFACT_COUNT; n++) {
    f.service.reserve(authToken, request(Buffer.alloc(0), "capacity-" + n));
  }
  assert.throws(() => f.service.reserve(authToken, request(bytes, "excess")), code("capacity_exceeded"));
  assert.equal(f.service.reserve(authToken, first).id, id);
});

async function runWorker(path: string, operation: string, id?: string): Promise<ArtifactMetadata> {
  const args = [worker, path, operation];
  if (id !== undefined) args.push(id);
  const result = await child(process.execPath, args, { timeout: 7000, maxBuffer: 32768 });
  return JSON.parse(result.stdout);
}

test("independent processes serialize exact reservation, staging and completion races", async t => {
  const f = await fixture(t);
  const reserve = await Promise.all([runWorker(f.path, "reserve"), runWorker(f.path, "reserve")]);
  assert.deepEqual(reserve[0], reserve[1]);
  const id = reserve[0].id;
  const stages = await Promise.all([runWorker(f.path, "stage", id), runWorker(f.path, "stage", id)]);
  assert(stages.every(value => value.state === "quarantined"));
  assert.throws(() => f.service.read(authToken, id), code("not_found"));
  const completed = await Promise.all([
    runWorker(f.path, "complete", id), runWorker(f.path, "complete", id),
  ]);
  assert(completed.every(value => value.state === "ready" && value.id === id));
  assert.equal(f.db.prepare("SELECT count(*) AS n FROM artifact_intake_v1").get()?.n, 1);
  assert.equal(Buffer.from(f.service.read(authToken, id).bytes).toString(), "private synthetic artifact\n");
});

test("abrupt process exit during a partial stream leaves only its reservation", async t => {
  const f = await fixture(t);
  const { id } = await runWorker(f.path, "reserve");
  await assert.rejects(runWorker(f.path, "interrupt", id), { code: 74 });
  const resumed = f.reopen();
  assert.throws(() => resumed.read(authToken, id), code("not_found"));
  assert.throws(() => resumed.complete(authToken, id), code("not_staged"));
  assert.deepEqual({ ...f.db.prepare("SELECT state, content FROM artifact_intake_v1 WHERE id = ?").get(id) },
    { state: "reserved", content: null });
  await runWorker(f.path, "stage", id);
  assert.equal(f.reopen().complete(authToken, id).state, "ready");
});

test("a failed database promotion rolls back to quarantine and exposes no bytes", async t => {
  const f = await fixture(t);
  const bytes = Buffer.from("atomic");
  const { id } = f.service.reserve(authToken, request(bytes));
  await f.service.stage(authToken, id, stream(bytes));
  f.db.exec("CREATE TRIGGER stop_test_publication BEFORE UPDATE ON artifact_intake_v1 " +
    "WHEN NEW.state = 'ready' BEGIN SELECT RAISE(ABORT, 'synthetic database refusal'); END");
  assert.throws(() => f.service.complete(authToken, id), code("storage_unavailable"));
  assert.throws(() => f.service.read(authToken, id), code("not_found"));
  assert.equal(f.db.prepare("SELECT state FROM artifact_intake_v1 WHERE id = ?").get(id)?.state, "quarantined");
  f.db.exec("DROP TRIGGER stop_test_publication");
  assert.equal(f.service.complete(authToken, id).state, "ready");
});

test("does not present in-memory SQLite as a durable artifact store", () => {
  const db = new DatabaseSync(":memory:");
  try {
    assert.throws(() => new ArtifactIntake(db, () => defaultAuthority, () => 1),
      code("storage_unavailable"));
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
    assert.throws(() => new ArtifactIntake(db, () => defaultAuthority, () => 1), code("storage_unavailable"));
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
    db.exec("CREATE TABLE artifact_intake_v1 (other TEXT); INSERT INTO artifact_intake_v1 VALUES ('synthetic')");
    assert.throws(() => new ArtifactIntake(db, () => defaultAuthority, () => 1), code("storage_unavailable"));
    assert.equal(db.prepare("PRAGMA journal_mode").get()?.journal_mode, "delete");
    assert.equal(db.prepare("SELECT other FROM artifact_intake_v1").get()?.other, "synthetic");
  } finally {
    db.close();
  }
});
