import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import type { TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { createRoutineIngress } from '../ingress.ts'
import { AT, binding, open, secret, sign } from './fixture.ts'

const run = promisify(execFile)
const worker = fileURLToPath(new URL('./worker.ts', import.meta.url))
const invoke = (path: string, mode?: string) => run(process.execPath,
  [worker, path, ...(mode ? [mode] : [])], { timeout: 12_000, maxBuffer: 4096 })

function proofPath(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), 'routine-ingress-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return join(dir, 'proof.sqlite')
}

function ready(path: string, now?: () => number) {
  const { db, ingress } = open(path, now)
  assert.deepEqual(ingress.replaceBinding(binding, null), { status: 'updated', revision: 1 })
  return { db, ingress }
}

test('admission persists one scoped, normalized inbox and outbox row', () => {
  const { db, ingress } = ready(':memory:')
  try {
    const input = sign()
    assert.deepEqual(ingress.admit(input), { status: 'accepted' })
    assert.deepEqual(ingress.admit(input), { status: 'duplicate' })
    assert.deepEqual(ingress.listPending('alpha'), [{
      workspaceId: 'alpha', installationId: 'install-a', externalEventId: 'event-1',
      routeId: 'route-a', memberId: 'member-a', routineId: 'routine-a', senderRef: 'sender-a',
      topic: 'arrived', bindingRevision: 1, receivedAt: new Date(AT).toISOString(),
      bodyDigest: createHash('sha256').update(input.body).digest('hex'),
    }])
    assert.deepEqual(ingress.listPending('beta'), [])
    assert.throws(() => ingress.listPending('alpha', 101), /Invalid pending/)
    assert.equal(db.prepare('SELECT count(*) n FROM routine_ingress_inbox').get()?.n, 1)
    assert.equal(db.prepare('SELECT count(*) n FROM routine_ingress_pending').get()?.n, 1)
  } finally { db.close() }
})

test('a route and its installation cannot switch workspace, and tenants deduplicate independently', () => {
  const { db, ingress } = ready(':memory:')
  try {
    const beta = { ...binding, routeId: 'route-b', workspaceId: 'beta' }
    assert.equal(ingress.replaceBinding(beta, null).status, 'updated')
    assert.equal(ingress.replaceBinding({ ...binding, workspaceId: 'beta' }, 1).status, 'conflict')
    assert.equal(ingress.replaceBinding({ ...binding, routeId: 'alternate' }, null).status, 'conflict')
    assert.equal(ingress.admit({ ...sign(), routeId: 'route-b' }).status, 'rejected')
    assert.equal(ingress.admit(sign()).status, 'accepted')
    assert.equal(ingress.admit(sign('event-1', { routeId: 'route-b' })).status, 'accepted')
    assert.equal(ingress.listPending('alpha')[0]?.routeId, 'route-a')
    assert.equal(ingress.listPending('beta')[0]?.routeId, 'route-b')
  } finally { db.close() }
})

test('noncanonical, out-of-scope, oversized and invalid UTF-8 inputs leave no records', () => {
  const { db, ingress } = ready(':memory:')
  try {
    const invalid = [
      Buffer.from('{"externalEventId":"e","senderRef":"sender-a","topic":"arrived","workspaceId":"beta"}'),
      Buffer.from('{"externalEventId":"old","externalEventId":"new","senderRef":"sender-a","topic":"arrived"}'),
      Buffer.from('{"senderRef":"sender-a","externalEventId":"e","topic":"arrived"}'),
      Buffer.from(' {"externalEventId":"e","senderRef":"sender-a","topic":"arrived"}'),
      Buffer.from('{"externalEventId":"e","senderRef":"sender-a","topic":"other"}'),
      Buffer.from('{"externalEventId":"e","senderRef":"other","topic":"arrived"}'),
      Buffer.from(JSON.stringify({ externalEventId: 'e\n', senderRef: 'sender-a', topic: 'arrived' })),
      Buffer.from([0xff]),
      Buffer.alloc(4097, 0x61),
    ]
    for (const body of invalid) assert.equal(ingress.admit(sign('x', { body })).status, 'rejected')
    const signed = sign()
    assert.equal(ingress.admit({ ...signed, tag: signed.tag + '\n' }).status, 'rejected')
    assert.equal(ingress.admit({ ...signed, routeId: binding.routeId + '\n' }).status, 'rejected')
    assert.equal(ingress.admit({ ...signed, body: sign('other').body }).status, 'rejected')
    assert.deepEqual(ingress.listPending('alpha'), [])
  } finally { db.close() }
})

test('timestamp windows are checked before replay and duplicates remain idempotent after re-signing', () => {
  let clock = AT
  const { db, ingress } = ready(':memory:', () => clock)
  try {
    assert.equal(ingress.admit(sign('past', { sentAtMs: AT - 300_001 })).status, 'rejected')
    assert.equal(ingress.admit(sign('future', { sentAtMs: AT + 30_001 })).status, 'rejected')
    assert.equal(ingress.admit(sign('past', { sentAtMs: AT - 300_000 })).status, 'accepted')
    assert.equal(ingress.admit(sign('future', { sentAtMs: AT + 30_000 })).status, 'accepted')
    clock += 1
    assert.equal(ingress.admit(sign('past', { sentAtMs: AT - 300_000 })).status, 'rejected')
    assert.equal(ingress.admit(sign('past', { sentAtMs: clock })).status, 'duplicate')
    assert.equal(ingress.listPending('alpha').length, 2)
  } finally { db.close() }
})

test('rotation and membership revocation fence old signatures and replay', () => {
  const { db, ingress } = ready(':memory:')
  try {
    assert.equal(ingress.admit(sign()).status, 'accepted')
    const rotated = { ...binding, secretRevision: 2, keyRef: 'rotated-ref' }
    assert.equal(ingress.replaceBinding(rotated, 0).status, 'rejected')
    assert.equal(ingress.replaceBinding(rotated, null).status, 'stale')
    assert.deepEqual(ingress.replaceBinding(rotated, 1), { status: 'updated', revision: 2 })
    assert.equal(ingress.replaceBinding(binding, 2).status, 'rejected')
    assert.equal(ingress.replaceBinding({ ...rotated, keyRef: 'unversioned' }, 2).status, 'rejected')
    assert.equal(ingress.admit(sign()).status, 'rejected')
    assert.equal(ingress.admit(sign('event-1', { secretRevision: 2 })).status, 'duplicate')
    assert.equal(ingress.admit(sign('event-2', { secretRevision: 2 })).status, 'accepted')
    assert.equal(ingress.replaceBinding({ ...rotated, state: 'membership-revoked' }, 2).status, 'updated')
    assert.equal(ingress.admit(sign('event-2', { secretRevision: 2 })).status, 'rejected')
    assert.equal(ingress.replaceBinding({ ...rotated, state: 'disabled' }, 3).status, 'updated')
    assert.equal(ingress.admit(sign('event-3', { secretRevision: 2 })).status, 'rejected')
    assert.equal(ingress.listPending('alpha').length, 2)
  } finally { db.close() }
})

test('same signed event ID with changed destination or normalized body conflicts', () => {
  const { db, ingress } = ready(':memory:')
  try {
    assert.equal(ingress.admit(sign()).status, 'accepted')
    const relocated = { ...binding, routineId: 'routine-next' }
    assert.equal(ingress.replaceBinding(relocated, 1).status, 'updated')
    assert.equal(ingress.admit(sign()).status, 'conflict')
    assert.equal(ingress.replaceBinding({ ...relocated, senderRef: 'new-sender' }, 2).status, 'updated')
    const body = Buffer.from(JSON.stringify({ externalEventId: 'event-1', senderRef: 'new-sender', topic: binding.topic }))
    assert.equal(ingress.admit(sign('event-1', { body })).status, 'conflict')
    assert.equal(ingress.listPending('alpha')[0]?.routineId, 'routine-a')
    assert.equal(ingress.listPending('alpha').length, 1)
  } finally { db.close() }
})

test('key resolution is scoped to a current active binding and unavailable keys fail closed', () => {
  const db = new DatabaseSync(':memory:')
  let reads = 0
  try {
    const ingress = createRoutineIngress(db, { now: () => AT, resolveKey: (ref, version) => {
      reads++
      assert.equal(ref, 'test-ref')
      assert.equal(version, 1)
      return undefined
    } })
    assert.equal(ingress.admit(sign()).status, 'rejected')
    assert.equal(reads, 0)
    assert.equal(ingress.replaceBinding(binding, null).status, 'updated')
    assert.equal(ingress.admit(sign('old', { secretRevision: 2 })).status, 'rejected')
    assert.equal(reads, 0)
    assert.equal(ingress.admit(sign()).status, 'rejected')
    assert.equal(reads, 1)
    assert.deepEqual(ingress.listPending('alpha'), [])
    const inaccessible = createRoutineIngress(db, { now: () => AT, resolveKey: () => { throw Error('Vault failed') } })
    assert.deepEqual(inaccessible.admit(sign()), { status: 'unavailable' })
  } finally { db.close() }
})

test('rate applies to new admissions but not duplicates; a full pending inbox refuses new work', () => {
  let clock = AT
  const { db, ingress } = ready(':memory:', () => clock)
  try {
    for (let i = 0; i < 4096; i++) {
      if (i > 0 && i % 60 === 0) {
        assert.equal(ingress.admit(sign('overflow', { sentAtMs: clock })).status, 'rate-limited')
        assert.equal(ingress.admit(sign('e0', { sentAtMs: clock })).status, 'duplicate')
        clock += 60_000
      }
      assert.equal(ingress.admit(sign('e' + i, { sentAtMs: clock })).status, 'accepted')
    }
    assert.equal(ingress.admit(sign('overflow', { sentAtMs: clock })).status, 'at-capacity')
    assert.equal(ingress.listPending('alpha').length, 100)
    assert.equal(db.prepare('SELECT count(*) n FROM routine_ingress_pending').get()?.n, 4096)
  } finally { db.close() }
})

test('inbox insert rolls back when pending insert cannot complete', () => {
  const { db, ingress } = ready(':memory:')
  try {
    db.exec(`CREATE TEMP TRIGGER fail_pending BEFORE INSERT ON routine_ingress_pending
      BEGIN SELECT RAISE(ABORT, 'synthetic failure'); END`)
    assert.equal(ingress.admit(sign()).status, 'unavailable')
    assert.equal(db.prepare('SELECT count(*) n FROM routine_ingress_inbox').get()?.n, 0)
    assert.equal(ingress.listPending('alpha').length, 0)
    db.exec('DROP TRIGGER fail_pending')
    assert.equal(ingress.admit(sign()).status, 'accepted')
  } finally { db.close() }
})

test('actual process interruption before and after commit preserves exactly one event', async t => {
  const path = proofPath(t)
  const configured = ready(path)
  configured.db.close()
  await assert.rejects(invoke(path, 'before-commit'), { code: 73 })
  const before = open(path)
  assert.equal(before.db.prepare('SELECT count(*) n FROM routine_ingress_inbox').get()?.n, 0)
  assert.equal(before.ingress.listPending('alpha').length, 0)
  before.db.close()

  await assert.rejects(invoke(path, 'after-commit'), { code: 74 })
  assert.deepEqual(JSON.parse((await invoke(path)).stdout), { status: 'duplicate' })
  const after = open(path)
  try {
    assert.equal(after.db.prepare('SELECT count(*) n FROM routine_ingress_inbox').get()?.n, 1)
    assert.equal(after.ingress.listPending('alpha').length, 1)
  } finally { after.db.close() }
})

test('two actual processes admit the same event concurrently, once', async t => {
  const path = proofPath(t)
  const configured = ready(path)
  configured.db.close()
  const results = await Promise.all([invoke(path), invoke(path)])
  assert.deepEqual(results.map(result => JSON.parse(result.stdout).status).sort(), ['accepted', 'duplicate'])
  const { db, ingress } = open(path)
  try {
    assert.equal(db.prepare('SELECT count(*) n FROM routine_ingress_inbox').get()?.n, 1)
    assert.equal(ingress.listPending('alpha').length, 1)
  } finally { db.close() }
})

test('synthetic key bytes never appear among persisted values', t => {
  const { db, ingress } = ready(proofPath(t))
  try {
    const signed = sign()
    ingress.admit(signed)
    const rows = [
      ...db.prepare('SELECT * FROM routine_ingress_binding').all(),
      ...db.prepare('SELECT * FROM routine_ingress_inbox').all(),
      ...db.prepare('SELECT * FROM routine_ingress_pending').all(),
    ]
    const dumped = JSON.stringify(rows)
    for (const item of [Buffer.from(secret(1)).toString('hex'), signed.tag, Buffer.from(signed.body).toString('hex')]) {
      assert.equal(dumped.includes(item), false)
    }
    assert.ok(rows.every(row => Object.values(row).every(value => !(value instanceof Uint8Array))))
  } finally { db.close() }
})
