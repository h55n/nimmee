import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import type { TestContext } from 'node:test'
import { createRoutineIngress } from '../ingress.ts'
import { AT, binding, open, secret, sign } from './fixture.ts'

const options = { resolveKey: (_: string, revision: number) => secret(revision), now: () => AT }
const expectedOwner = 0x4e4d5237
const rejected = /Dedicated routine event database required/

test('the first routine ownership read already has a bounded busy handler', t => {
  const { location } = fixture(t)
  const db = new DatabaseSync(location)
  const prepare = db.prepare.bind(db)
  let observed = false
  t.mock.method(db, 'prepare', (sql: string) => {
    if (!observed && sql === 'PRAGMA main.application_id') {
      observed = true
      assert.equal(prepare('PRAGMA busy_timeout').get()?.timeout, 5000)
    }
    return prepare(sql)
  })
  try {
    db.exec('PRAGMA busy_timeout=0')
    createRoutineIngress(db, options)
    assert.equal(observed, true)
  } finally { db.close() }
})

test('a concurrent initialization between marker reads cannot split the ownership snapshot', t => {
  const { location } = fixture(t, db => db.exec('PRAGMA journal_mode=WAL'))
  const first = new DatabaseSync(location)
  const second = new DatabaseSync(location)
  const prepare = first.prepare.bind(first)
  let raced = false
  t.mock.method(first, 'prepare', (sql: string) => {
    if (!raced && sql === 'PRAGMA main.user_version') {
      raced = true
      createRoutineIngress(second, options)
    }
    return prepare(sql)
  })
  try {
    createRoutineIngress(first, options)
    assert.equal(raced, true)
    assert.equal(first.isTransaction, false)
    assert.equal(prepare('PRAGMA main.application_id').get()?.application_id, expectedOwner)
  } finally { second.close(); first.close() }
})

function fixture(t: TestContext, initialize?: (db: DatabaseSync) => void) {
  const dir = mkdtempSync(join(tmpdir(), 'routine-database-ownership-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const location = join(dir, 'subject.sqlite')
  const db = new DatabaseSync(location)
  try { initialize?.(db) } finally { db.close() }
  return { dir, location }
}

function assertUnchanged(location: string) {
  const prior = readFileSync(location)
  const db = new DatabaseSync(location)
  try { assert.throws(() => createRoutineIngress(db, options), rejected) }
  finally { db.close() }
  assert.deepEqual(readFileSync(location), prior)
}

test('refusal restores the borrowed connection timeout and preserves an existing transaction', () => {
  const db = new DatabaseSync(':memory:')
  try {
    db.exec('CREATE TABLE other(id INTEGER); PRAGMA busy_timeout=37')
    assert.throws(() => createRoutineIngress(db, options), rejected)
    assert.equal(db.prepare('PRAGMA busy_timeout').get()?.timeout, 37)
    db.exec('BEGIN')
    assert.throws(() => createRoutineIngress(db, options))
    assert.equal(db.isTransaction, true)
    assert.equal(db.prepare('PRAGMA busy_timeout').get()?.timeout, 37)
  } finally { db.close() }
})

test('refuse a foreign database with a legitimate sqliteMetadata table before any persistent write', t => {
  const { location } = fixture(t, db => db.exec(`
    CREATE TABLE sqliteMetadata (note TEXT NOT NULL);
    INSERT INTO sqliteMetadata VALUES ('unrelated synthetic row')
  `))
  assertUnchanged(location)
})

test('refuse an empty main database already marked for another application', t => {
  const { location } = fixture(t, db => db.exec('PRAGMA main.application_id=123'))
  assertUnchanged(location)
})

test('refuse an attached database without mutating either file', t => {
  const { location, dir } = fixture(t)
  const foreignPath = join(dir, 'secondary.sqlite')
  const foreign = new DatabaseSync(foreignPath)
  foreign.exec("CREATE TABLE foreign_data (message TEXT); INSERT INTO foreign_data VALUES ('keep')")
  foreign.close()
  const first = readFileSync(location)
  const second = readFileSync(foreignPath)
  const session = new DatabaseSync(location)
  try {
    session.prepare('ATTACH DATABASE ? AS foreignFixture').run(foreignPath)
    assert.throws(() => createRoutineIngress(session, options), rejected)
  } finally { session.close() }
  assert.deepEqual(readFileSync(location), first)
  assert.deepEqual(readFileSync(foreignPath), second)
})

test('refuse a preexisting temporary schema and preserve the main file', t => {
  const { location } = fixture(t)
  const before = readFileSync(location)
  const db = new DatabaseSync(location)
  try {
    db.exec('CREATE TEMP TABLE routine_ingress_pending (foreign_data TEXT)')
    assert.throws(() => createRoutineIngress(db, options), rejected)
  } finally { db.close() }
  assert.deepEqual(readFileSync(location), before)
})

test('refuse a private layout with unsupported version or unexpected foreign objects', t => {
  const { location } = fixture(t, db => {
    createRoutineIngress(db, options)
    db.exec('PRAGMA main.user_version=9')
  })
  assertUnchanged(location)
  const extra = fixture(t, db => {
    createRoutineIngress(db, options)
    db.exec('CREATE TABLE additional_fixture (private_value TEXT)')
  })
  assertUnchanged(extra.location)
})

test('refuse an unmarked private-looking schema without silently adopting it', t => {
  const { location } = fixture(t, db => {
    createRoutineIngress(db, options)
    db.exec('PRAGMA main.application_id=0; PRAGMA main.user_version=0')
  })
  assertUnchanged(location)
})

test('stamp a new dedicated database, then reopen without changing its pending receipt', t => {
  const { location } = fixture(t)
  const first = open(location)
  try {
    assert.equal(first.db.prepare('PRAGMA main.application_id').get()?.application_id, expectedOwner)
    assert.equal(first.db.prepare('PRAGMA main.user_version').get()?.user_version, 1)
    assert.equal(first.ingress.replaceBinding(binding, null).status, 'updated')
    assert.equal(first.ingress.admit(sign()).status, 'accepted')
  } finally { first.db.close() }
  const second = open(location)
  try {
    assert.equal(second.ingress.admit(sign()).status, 'duplicate')
    assert.equal(second.ingress.listPending('alpha').length, 1)
  } finally { second.db.close() }
})
