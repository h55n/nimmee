import assert from 'node:assert/strict';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { createRoutineIngress, type Binding } from '../../local/routines-ingress/ingress.ts';
import { startRoutineIngressFixture, type Grant } from './server.ts';

const at = Date.UTC(2026, 11, 27, 8);
const main: Binding = { routeId: 'route-a', workspaceId: 'alpha', installationId: 'install-a', memberId: 'member-a',
  routineId: 'routine-a', topic: 'arrived', senderRef: 'sender-a', state: 'active', keyRef: 'fixture-a', secretRevision: 1 };
const foreign: Binding = { ...main, routeId: 'route-b', workspaceId: 'bravo', installationId: 'install-b', keyRef: 'fixture-b', memberId: 'member-b' };
const originHeader = 'Origin';
const sessionHeader = 'x-nimmee-fixture-session';
const timeHeader = 'x-nimmee-event-timestamp';
const revisionHeader = 'x-nimmee-secret-revision';
const tagHeader = 'x-nimmee-event-tag';
const media = 'application/json; charset=utf-8';
const envelope = (externalEventId: string, senderRef = main.senderRef, topic = main.topic) => Buffer.from(JSON.stringify({ externalEventId, senderRef, topic }));

type Fixture = Awaited<ReturnType<typeof startRoutineIngressFixture>>;
function signed(key: Uint8Array, body: Uint8Array, binding = main, sentAtMs = at, revision = 1) {
  const tag = createHmac('sha256', key).update(`nimmee-routine-event-v1\n${binding.routeId}\n${revision}\n${sentAtMs}\n`, 'ascii').update(body).digest('hex');
  return { routeId: binding.routeId, secretRevision: revision, sentAtMs, tag, body };
}
function headers(host: Fixture, event?: ReturnType<typeof signed>): Record<string, string> {
  return { [originHeader]: host.url, [sessionHeader]: host.session, ...(event ? {
    'Content-Type': media, [timeHeader]: String(event.sentAtMs), [revisionHeader]: String(event.secretRevision), [tagHeader]: event.tag,
  } : {}) };
}
async function withFixture(run: (lab: Awaited<ReturnType<typeof setup>>) => Promise<void>) {
  const lab = await setup();
  try { await run(lab); } finally { await lab.dispose(); }
}
async function setup() {
  const dir = await mkdtemp(join(tmpdir(), 'nimmee-routine-http-'));
  const path = join(dir, 'private.sqlite');
  const key = randomBytes(32), foreignKey = randomBytes(32);
  const resolveKey = (keyRef: string, revision: number) => revision === 1 ? keyRef === main.keyRef ? key : keyRef === foreign.keyRef ? foreignKey : undefined : undefined;
  let clock = at;
  const now = () => clock;
  const scope = { workspaceId: main.workspaceId, routeId: main.routeId, generation: 'grant-a' };
  const original: Grant = { ...scope, expiresAtMs: at + 900_000, canAdmit: true, canRead: true };
  let grant: Grant | undefined = original;
  let observed: (() => void) | undefined;
  const hosts: Fixture[] = [];
  function edit<T>(operation: (ingress: ReturnType<typeof createRoutineIngress>, db: DatabaseSync) => T) {
    const db = new DatabaseSync(path);
    try { return operation(createRoutineIngress(db, { resolveKey, now }), db); } finally { db.close(); }
  }
  try {
    edit(ingress => {
      assert.deepEqual(ingress.replaceBinding(main, null), { status: 'updated', revision: 1 });
      assert.deepEqual(ingress.replaceBinding(foreign, null), { status: 'updated', revision: 1 });
      assert.deepEqual(ingress.admit(signed(foreignKey, envelope('foreign-only'), foreign)), { status: 'accepted' });
    });
    const start = async (enrolled = main) => {
      const fixture = await startRoutineIngressFixture({ path, scope, enrolled, now, resolveKey,
        currentGrant: () => { observed?.(); return grant; } });
      hosts.push(fixture);
      return fixture;
    };
    const snapshot = () => edit((ingress, db) => ({ main: ingress.listPending(main.workspaceId), foreign: ingress.listPending(foreign.workspaceId),
      inbox: db.prepare('SELECT count(*) n FROM routine_ingress_inbox').get()?.n,
      pending: db.prepare('SELECT count(*) n FROM routine_ingress_pending').get()?.n }));
    return { key, foreignKey, original, start, edit, snapshot, grant(value: Grant | undefined) { grant = value; },
      time(value: number) { clock = value; }, observe(callback?: () => void) { observed = callback; },
      async dispose() { for (const host of hosts) await host.close(); await rm(dir, { recursive: true, force: true }); } };
  } catch (error) { await rm(dir, { recursive: true, force: true }); throw error; }
}
function submit(host: Fixture, event: ReturnType<typeof signed>, override: Record<string, string> = {}) {
  return fetch(`${host.url}/fixture/ingress`, { method: 'POST', headers: { ...headers(host, event), ...override }, body: Buffer.from(event.body), signal: AbortSignal.timeout(5_000) });
}
function pending(host: Fixture, override: Record<string, string> = {}) {
  return fetch(`${host.url}/fixture/pending`, { headers: { ...headers(host), ...override }, signal: AbortSignal.timeout(5_000) });
}
async function status(response: Response, code: number, expected: string) {
  assert.equal(response.status, code);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await response.json(), { status: expected });
}
function raw(host: Fixture, supplied: string[] | Record<string, string>, chunks: Buffer[], held?: () => Promise<void>) {
  return new Promise<{ code?: number; text: string }>((resolve, reject) => {
    const req = request(`${host.url}/fixture/ingress`, { method: 'POST', headers: supplied }, res => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (part: string) => { text += part; });
      res.on('end', () => resolve({ code: res.statusCode, text }));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.setTimeout(5_000, () => req.destroy(Error('Fixture request deadline exceeded')));
    void (async () => {
      for (const [index, chunk] of chunks.entries()) {
        req.write(chunk);
        if (index === 0 && held) {
          let timeout: ReturnType<typeof setTimeout> | undefined;
          try {
            await Promise.race([held(), new Promise<never>((_resolve, reject) => { timeout = setTimeout(() => reject(Error('Fixture hold deadline exceeded')), 4_000); })]);
          } finally { if (timeout) clearTimeout(timeout); }
        }
      }
      req.end();
    })().catch(error => { req.destroy(); reject(error); });
  });
}

test('actual HTTP, durable lost response/reopen, scoped pending readback and simultaneous replay', () => withFixture(async lab => {
  const host = await lab.start();
  const eventBody = envelope('lost-event');
  const event = signed(lab.key, eventBody);
  assert.deepEqual(await (await pending(host)).json(), { events: [], boundedSample: true });
  host.loseNextAcceptedResponse();
  await assert.rejects(submit(host, event));
  const committed = lab.snapshot();
  const expected = { workspaceId: main.workspaceId, installationId: main.installationId, externalEventId: 'lost-event',
    routeId: main.routeId, memberId: main.memberId, routineId: main.routineId, senderRef: main.senderRef,
    topic: main.topic, bindingRevision: 1, receivedAt: new Date(at).toISOString(), bodyDigest: createHash('sha256').update(eventBody).digest('hex') };
  assert.deepEqual(committed.main, [expected]);
  assert.equal(committed.inbox, 2);
  assert.equal(committed.pending, 2);
  assert.equal(committed.foreign.length, 1);
  await host.close();
  await assert.rejects(pending(host));
  const restarted = await lab.start();
  await status(await pending(restarted, { [sessionHeader]: host.session }), 403, 'unavailable');
  await status(await submit(restarted, event), 200, 'duplicate');
  assert.deepEqual(lab.snapshot(), committed);
  const visible = await pending(restarted);
  assert.equal(visible.status, 200);
  assert.deepEqual(await visible.json(), { events: [expected], boundedSample: true });
  const next = signed(lab.key, envelope('concurrent-event'));
  const responses = await Promise.all(Array.from({ length: 12 }, () => submit(restarted, next)));
  assert.equal(responses.filter(response => response.status === 202).length, 1);
  assert.equal(responses.filter(response => response.status === 200).length, 11);
  for (const response of responses) assert.deepEqual(await response.json(), { status: response.status === 202 ? 'accepted' : 'duplicate' });
  const after = lab.snapshot();
  assert.equal(after.main.length, 2);
  assert.equal(after.inbox, 3);
  assert.equal(after.pending, 3);
  assert.deepEqual(after.foreign, committed.foreign);
  assert.deepEqual(await (await pending(restarted)).json(), { events: after.main, boundedSample: true });
  assert.deepEqual(lab.snapshot(), after);
}));

test('current entitlement, fixed scope, native binding revalidation and replay conflict', () => withFixture(async lab => {
  const host = await lab.start();
  const event = signed(lab.key, envelope('same-event'));
  await status(await submit(host, event), 202, 'accepted');
  const original = lab.snapshot();
  for (const grant of [undefined, { ...lab.original, expiresAtMs: at }, { ...lab.original, workspaceId: foreign.workspaceId },
    { ...lab.original, routeId: foreign.routeId }, { ...lab.original, generation: 'changed' }, { ...lab.original, canAdmit: false, canRead: false }]) {
    lab.grant(grant);
    await status(await submit(host, event), 403, 'unavailable');
    await status(await pending(host), 403, 'unavailable');
    assert.deepEqual(lab.snapshot(), original);
  }
  lab.grant({ ...lab.original, canAdmit: false });
  await status(await submit(host, event), 403, 'unavailable');
  assert.deepEqual(await (await pending(host)).json(), { events: original.main, boundedSample: true });
  lab.grant({ ...lab.original, canRead: false });
  await status(await pending(host), 403, 'unavailable');
  await status(await submit(host, event), 200, 'duplicate');
  lab.grant(lab.original);
  let readFences = 0;
  lab.observe(() => { if (++readFences === 3) lab.grant(undefined); });
  await status(await pending(host), 403, 'unavailable');
  lab.observe();
  lab.grant(lab.original);
  lab.time(lab.original.expiresAtMs);
  await status(await pending(host), 403, 'unavailable');
  await status(await submit(host, event), 403, 'unavailable');
  lab.time(at);
  await status(await submit(host, signed(lab.foreignKey, envelope('foreign-only'), foreign)), 403, 'rejected');
  for (const value of [signed(lab.key, envelope('old'), main, at - 300_001), signed(lab.key, envelope('future'), main, at + 30_001),
    signed(lab.key, envelope('wrong-key-revision'), main, at, 2), signed(lab.key, envelope('sender', 'another-sender')), signed(lab.key, envelope('topic', main.senderRef, 'another-topic'))]) {
    await status(await submit(host, value), 403, 'rejected');
  }
  lab.edit(ingress => assert.deepEqual(ingress.replaceBinding({ ...main, state: 'membership-revoked' }, 1), { status: 'updated', revision: 2 }));
  await status(await submit(host, event), 403, 'rejected');
  lab.edit(ingress => assert.deepEqual(ingress.replaceBinding({ ...main, senderRef: 'sender-next' }, 2), { status: 'updated', revision: 3 }));
  await status(await submit(host, signed(lab.key, envelope('same-event', 'sender-next'))), 409, 'conflict');
  assert.deepEqual(await (await pending(host)).json(), { events: original.main, boundedSample: true });
  assert.deepEqual(lab.snapshot(), original);
}));

test('raw byte bounds, canonical envelope, duplicate headers, no identity injection and held-body authority drift', () => withFixture(async lab => {
  const host = await lab.start();
  const body = envelope('test-event'), event = signed(lab.key, body), base = headers(host, event);
  const before = lab.snapshot();
  for (const bad of [Buffer.from('{'), Buffer.from([0xff]), Buffer.from('{"externalEventId":"x","senderRef":"sender-a","topic":"arrived","topic":"arrived"}'),
    Buffer.from('{"senderRef":"sender-a","externalEventId":"x","topic":"arrived"}'), Buffer.from(JSON.stringify({ externalEventId: 'x', senderRef: 'sender-a', topic: 'arrived', workspaceId: 'bravo' }))]) {
    await status(await submit(host, signed(lab.key, bad)), 403, 'rejected');
  }
  await status(await submit(host, event, { [tagHeader]: 'a'.repeat(64) }), 403, 'rejected');
  await status(await submit(host, event, { [timeHeader]: `0${at}` }), 400, 'invalid');
  await status(await submit(host, event, { [sessionHeader]: 'a'.repeat(64) }), 403, 'unavailable');
  await status(await submit(host, event, { [originHeader]: 'http://example.invalid' }), 403, 'unavailable');
  await status(await submit(host, event, { 'Content-Encoding': '' }), 400, 'invalid');
  await status(await submit(host, event, { 'X-Workspace-Id': 'bravo' }), 400, 'invalid');
  await status(await pending(host, { 'X-Workspace-Id': 'bravo' }), 400, 'invalid');
  await status(await fetch(`${host.url}/fixture/pending?workspaceId=bravo`, { headers: headers(host) }), 404, 'unavailable');
  await status(await submit(host, signed(lab.key, Buffer.alloc(4_097, 65))), 413, 'input-limit');
  const overflow = await raw(host, base, [Buffer.alloc(4_096, 65), Buffer.of(66)]);
  assert.equal(overflow.code, 413);
  assert.deepEqual(JSON.parse(overflow.text), { status: 'input-limit' });
  const wire = ['Host', new URL(host.url).host, 'Content-Length', String(body.length), ...Object.entries(base).flat()];
  for (const header of [timeHeader, revisionHeader, tagHeader, 'Content-Type', originHeader, sessionHeader, 'Host']) {
    const value = header === 'Host' ? new URL(host.url).host : base[header];
    const result = await raw(host, [...wire, header, value], [body]);
    assert.ok(result.code === 400 || result.code === 403);
    assert.deepEqual(JSON.parse(result.text), { status: result.code === 400 ? 'invalid' : 'unavailable' });
  }
  for (const drift of ['revoked', 'expired', 'foreign'] as const) {
    let admitted = () => {};
    const entrance = new Promise<void>(resolve => { admitted = resolve; });
    lab.observe(admitted);
    const rejected = await raw(host, base, [body.subarray(0, 8), body.subarray(8)], async () => {
      await entrance;
      if (drift === 'revoked') lab.grant(undefined);
      else if (drift === 'expired') lab.time(lab.original.expiresAtMs);
      else lab.grant({ ...lab.original, workspaceId: foreign.workspaceId, generation: 'other-grant' });
    });
    lab.observe();
    assert.equal(rejected.code, 403);
    assert.deepEqual(JSON.parse(rejected.text), { status: 'unavailable' });
    lab.grant(lab.original); lab.time(at);
  }
  assert.deepEqual(lab.snapshot(), before);
  assert.deepEqual(await (await pending(host)).json(), { events: [], boundedSample: true });
}));

test('same-workspace sibling route is never disclosed under a route-specific grant', () => withFixture(async lab => {
  const before = lab.snapshot();
  await assert.rejects(lab.start(foreign), /Invalid fixture scope/);
  assert.deepEqual(lab.snapshot(), before);
  const host = await lab.start();
  const sibling: Binding = { ...main, routeId: 'sibling', installationId: 'sibling-install', memberId: 'sibling-member', routineId: 'sibling-routine' };
  lab.edit(ingress => {
    assert.deepEqual(ingress.replaceBinding(sibling, null), { status: 'updated', revision: 1 });
    assert.deepEqual(ingress.admit(signed(lab.key, envelope('sibling-only'), sibling)), { status: 'accepted' });
  });
  assert.deepEqual(await (await pending(host)).json(), { events: [], boundedSample: true });
  const other: Binding = { ...sibling, routeId: 'sibling-two', installationId: 'sibling-install-two' };
  lab.edit(ingress => {
    assert.deepEqual(ingress.replaceBinding(other, null), { status: 'updated', revision: 1 });
    for (let i = 0; i < 50; i++) for (const binding of [sibling, other]) {
      assert.deepEqual(ingress.admit(signed(lab.key, envelope(`sibling-${i}`), binding)), { status: 'accepted' });
    }
  });
  await status(await submit(host, signed(lab.key, envelope('hidden-by-sample-cap'))), 202, 'accepted');
  assert.deepEqual(await (await pending(host)).json(), { events: [], boundedSample: true });
  const rows = lab.snapshot();
  assert.equal(rows.inbox, 103);
  assert.equal(rows.pending, 103);
}));
