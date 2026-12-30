import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { RoutineScheduler, type Authority, type Broker, type RoutineSpec, type Tick } from './index.ts';

const owner: Authority = { workspaceId: 'workspace-fake', subjectId: 'owner-fake', role: 'owner', revision: 1 };
const host: Authority = { workspaceId: 'workspace-fake', subjectId: 'scheduler-fake', role: 'scheduler', revision: 6 };
const otherOwner: Authority = { ...owner, workspaceId: 'workspace-fake-2' };
const otherHost: Authority = { ...host, workspaceId: otherOwner.workspaceId };
const intruder: Authority = { ...owner, subjectId: 'other-owner-fake' };
const baseTime = Date.parse('2026-12-01T00:00:00.000Z');
const initial = '2026-12-01T00:00:00.000Z';
const rid = 'daily-fake';
const fixtureRoot = process.env.NIMMEE_ROUTINE_TEST_ROOT ?? tmpdir();
const retainFixtures = process.env.NIMMEE_ROUTINE_RETAIN_FIXTURES === '1';
const fixtureScope: Broker = r => [owner, host, otherOwner, otherHost, intruder].some(x => x.role === r.role &&
  x.workspaceId === r.workspaceId && x.subjectId === r.subjectId && x.revision === r.revision);

function spec(missed: RoutineSpec['missed'] = { kind: 'skip' }, interval = 60): RoutineSpec {
  return { rule: { kind: 'interval', anchorUtc: initial, everySeconds: interval }, timeZone: 'UTC', missed };
}

function fixture(at = baseTime, authorize = fixtureScope) {
  const dir = mkdtempSync(join(fixtureRoot, 'nimmee-routine-fixture-'));
  const file = join(dir, 'routine.sqlite');
  let now = at, service = new RoutineScheduler(file, { authorize, clock: () => now });
  return { file, now: (value: number) => { now = value; }, get service() { return service; },
    reopen() { service.close(); service = new RoutineScheduler(file, { authorize, clock: () => now }); },
    cleanup() { service.close(); if (!retainFixtures) rmSync(dir, { recursive: true, force: true }); } };
}

function advanced(x: Tick): Extract<Tick, { kind: 'advanced' }> {
  assert.equal(x.kind, 'advanced');
  return x;
}

function child(file: string, at: number, mode: 'normal' | 'precommit-exit' | 'postcommit-exit'):
  Promise<{ code: number | null; data: string; stderr: string }> {
  const entry = new URL('./index.ts', import.meta.url).href, storage = new URL('./store.ts', import.meta.url).href;
  const script = `
    import {RoutineScheduler} from ${JSON.stringify(entry)};
    import {RoutineDatabase} from ${JSON.stringify(storage)};
    const host=${JSON.stringify(host)}, owner=${JSON.stringify(owner)}, mode=${JSON.stringify(mode)};
    const broker = candidate => [host,owner].some(x=>x.role===candidate.role && x.revision===candidate.revision &&
      x.workspaceId===candidate.workspaceId && x.subjectId===candidate.subjectId);
    const [file, at] = process.argv.slice(1);
    const store = new RoutineScheduler(file, { authorize: broker, clock: () => Number(at) });
    if (mode==='precommit-exit') {
      const run=RoutineDatabase.prototype.run;
      RoutineDatabase.prototype.run=function(sql,...args) {
        const result=run.call(this,sql,...args);
        if (sql.startsWith('INSERT INTO outbox')) process.exit(71);
        return result;
      }
    }
    process.stdin.once('data', () => {
      const result=store.tick(host,${JSON.stringify(rid)});
      if (mode==='postcommit-exit') process.exit(72);
      process.stdout.write(JSON.stringify(result), () => process.exit(0));
    });
  `;
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, ['--input-type=module', '-e', script, file, String(at)],
      { stdio: ['pipe', 'pipe', 'pipe'], timeout: 10_000 });
    let data = '', stderr = '';
    p.stdout.setEncoding('utf8').on('data', s => { data += s; });
    p.stderr.setEncoding('utf8').on('data', s => { stderr += s; });
    p.on('error', reject).on('close', code => resolve({ code, data, stderr }));
    p.stdin.on('error', reject); p.stdin.end('start');
  });
}

test('manual preview is pure: no next-due, clock floor or outbox changes', () => {
  const f = fixture();
  try {
    const saved = f.service.save(owner, rid, null, spec(), true);
    assert.equal(saved.nextDue, '2026-12-01T00:01:00.000Z');
    f.now(baseTime + 70_000);
    assert.equal(f.service.preview(owner, spec()).occurrences[0].utc, '2026-12-01T00:02:00.000Z');
    assert.deepEqual(f.service.get(owner, rid), saved);
    f.now(baseTime + 60_000);
    assert.equal(advanced(f.service.tick(host, rid)).queued.length, 1);
    assert.throws(() => f.service.save(owner, rid, null, spec(), true), /stale_revision/);
    assert.throws(() => f.service.save(owner, rid, 1, { ...spec(), rule: { kind: 'cron', expression: '* * * * *' } }, true), /invalid calendar/);
    assert.equal(f.service.get(owner, rid).revision, 1);
  } finally { f.cleanup(); }
});

test('queued UTC slot, occurrence and due pointer survive restart without double enqueue', () => {
  const f = fixture();
  try {
    f.service.save(owner, rid, null, spec(), true);
    f.now(baseTime + 66_000);
    const first = advanced(f.service.tick(host, rid));
    assert.deepEqual(first.queued, [{ cursor: 1, revision: 1, kind: 'queued', dueAt: '2026-12-01T00:01:00.000Z',
      recordedAt: '2026-12-01T00:01:06.000Z' }]);
    f.reopen();
    assert.equal(f.service.get(owner, rid).nextDue, first.nextDue);
    assert.deepEqual(f.service.tick(host, rid), { kind: 'not-due' });
    assert.deepEqual(f.service.offerOutbox(host, rid), first.queued);
    assert.deepEqual(f.service.history(owner, rid), first.queued);
    assert.deepEqual(f.service.offerOutbox(host, rid, first.queued[0].cursor), []);
  } finally { f.cleanup(); }
});

test('pause and edit invalidate old outbox offers, resume does not backfill a paused span', () => {
  const f = fixture();
  try {
    const old = f.service.save(owner, rid, null, spec(), true);
    f.now(baseTime + 60_000);
    assert.equal(advanced(f.service.tick(host, rid)).queued.length, 1);
    const paused = f.service.setEnabled(owner, rid, old.revision, false);
    assert.equal(paused.nextDue, null);
    assert.deepEqual(f.service.offerOutbox(host, rid), []);
    f.now(baseTime + 600_000);
    assert.deepEqual(f.service.tick(host, rid), { kind: 'paused' });
    assert.throws(() => f.service.setEnabled(owner, rid, old.revision, true), /stale_revision/);
    f.reopen();
    const resumed = f.service.setEnabled(owner, rid, paused.revision, true);
    assert.equal(resumed.nextDue, '2026-12-01T00:11:00.000Z');
    assert.deepEqual(f.service.tick(host, rid), { kind: 'not-due' });
    f.now(baseTime + 660_000);
    assert.equal(advanced(f.service.tick(host, rid)).queued[0].revision, resumed.revision);
    assert.deepEqual(f.service.offerOutbox(host, rid).map(e => e.revision), [resumed.revision]);
    const updated = f.service.save(owner, rid, resumed.revision, spec({ kind: 'skip' }, 120), true);
    assert.equal(updated.nextDue, '2026-12-01T00:12:00.000Z');
    assert.deepEqual(f.service.offerOutbox(host, rid), []);
    assert.equal(f.service.history(owner, rid).length, 2);
  } finally { f.cleanup(); }
});

test('skip records a span and keeps the future cursor without creating stale outbox work', () => {
  const f = fixture();
  try {
    f.service.save(owner, rid, null, spec(), true);
    f.now(baseTime + 100_001);
    const outcome = advanced(f.service.tick(host, rid));
    assert.deepEqual(outcome, { kind: 'advanced', skipped: { cursor: 1, revision: 1, kind: 'skipped',
      firstDueAt: '2026-12-01T00:01:00.000Z', throughAt: '2026-12-01T00:01:40.001Z',
      recordedAt: '2026-12-01T00:01:40.001Z' }, queued: [], nextDue: '2026-12-01T00:02:00.000Z' });
    assert.deepEqual(f.service.offerOutbox(host, rid), []);
  } finally { f.cleanup(); }
});

test('latest grace records only its latest eligible run and indexes late status', () => {
  const f = fixture();
  try {
    f.service.save(owner, rid, null, spec({ kind: 'latest', graceSeconds: 45 }), true);
    f.now(baseTime + 280_000);
    const due = advanced(f.service.tick(host, rid));
    assert.deepEqual(due.queued.map(e => [e.kind,e.dueAt]), [['late','2026-12-01T00:04:00.000Z']]);
    assert.equal(due.skipped?.throughAt, '2026-12-01T00:03:59.999Z');
    assert.equal(due.nextDue, '2026-12-01T00:05:00.000Z');
    f.now(baseTime + 346_000);
    assert.deepEqual(advanced(f.service.tick(host, rid)).queued, []);
  } finally { f.cleanup(); }
});

test('bounded catch-up selects latest chronological slots and one old-window record after years offline', () => {
  const f = fixture();
  try {
    f.service.save(owner, rid, null, spec({ kind: 'catch-up', graceSeconds: 604_800, limit: 3 }, 1), true);
    f.now(Date.parse('2056-12-01T00:00:00.125Z'));
    const progress = advanced(f.service.tick(host, rid));
    assert.deepEqual(progress.queued.map(x => x.dueAt),
      ['2056-11-30T23:59:58.000Z','2056-11-30T23:59:59.000Z','2056-12-01T00:00:00.000Z']);
    assert.equal(progress.nextDue, '2056-12-01T00:00:01.000Z');
    assert.equal(progress.skipped?.firstDueAt, '2026-12-01T00:00:01.000Z');
    f.reopen();
    const h1 = f.service.history(owner, rid, 0, 2), h2 = f.service.history(owner, rid, h1[1].cursor, 2);
    assert.deepEqual([...h1,...h2], [progress.skipped,...progress.queued]);
    assert.deepEqual(f.service.history(owner, rid, h2[1].cursor, 2), []);
  } finally { f.cleanup(); }
});

test('named-zone scheduling uses earlier folds, skips gaps and does not duplicate the civil slot', () => {
  const f = fixture(Date.parse('2024-03-03T07:28:00.000Z'));
  try {
    const zone = 'America/New_York';
    const local = (time: string): RoutineSpec => ({ rule: { kind: 'weekly', isoWeekday: 7, time },
      timeZone: zone, missed: { kind: 'skip' } });
    assert.equal(f.service.save(owner, rid, null, local('02:30'), true).nextDue, '2024-03-03T07:30:00.000Z');
    f.now(Date.parse('2024-03-03T07:30:00.000Z'));
    assert.equal(advanced(f.service.tick(host, rid)).nextDue, '2024-03-17T06:30:00.000Z');
    f.now(Date.parse('2024-11-03T04:59:00.000Z'));
    assert.equal(f.service.save(owner, rid, 1, local('01:30'), true).nextDue, '2024-11-03T05:30:00.000Z');
    f.now(Date.parse('2024-11-03T05:30:00.000Z'));
    assert.equal(advanced(f.service.tick(host, rid)).nextDue, '2024-11-10T06:30:00.000Z');
    f.reopen();
    f.now(Date.parse('2024-11-03T06:30:00.000Z'));
    assert.deepEqual(f.service.tick(host, rid), { kind: 'not-due' });
  } finally { f.cleanup(); }
});

test('broker revision, tenant, owner and role cannot be reused across authority boundaries', () => {
  let ownerRevision = 1;
  const fresh = (r: Authority) => r.subjectId === owner.subjectId && r.workspaceId === owner.workspaceId && r.role === 'owner'
    ? r.revision === ownerRevision : fixtureScope(r);
  const f = fixture(baseTime, fresh);
  try {
    f.service.save(owner, rid, null, spec(), true);
    f.service.save(otherOwner, rid, null, spec(), false);
    assert.throws(() => f.service.get(intruder, rid), /routine_not_found/);
    assert.throws(() => f.service.save(intruder, rid, 1, spec(), true), /routine_not_found/);
    assert.throws(() => f.service.tick(owner, rid), /not_authorized/);
    f.now(baseTime + 60_000);
    assert.equal(advanced(f.service.tick(host, rid)).queued.length, 1);
    assert.deepEqual(f.service.offerOutbox(otherHost, rid), []);
    ownerRevision++;
    assert.throws(() => f.service.get(owner, rid), /not_authorized/);
    assert.deepEqual(f.service.offerOutbox(host, rid), []);
    assert.deepEqual(f.service.tick(host, rid), { kind: 'authority-changed' });
    const nextOwner = { ...owner, revision: 2 };
    const updated = f.service.setEnabled(nextOwner, rid, 1, true);
    assert.equal(updated.revision, 2);
    assert.deepEqual(f.service.offerOutbox(host, rid), []);
    assert.equal(f.service.history(nextOwner, rid).length, 1);
    assert.deepEqual(f.service.history(otherOwner, rid), []);
  } finally { f.cleanup(); }
});

test('clock regression fails closed after process restart and cannot duplicate a committed slot', () => {
  const f = fixture();
  try {
    f.service.save(owner, rid, null, spec(), true);
    f.now(baseTime + 60_000);
    assert.equal(advanced(f.service.tick(host, rid)).queued.length, 1);
    f.reopen();
    f.now(baseTime + 59_999);
    assert.throws(() => f.service.tick(host, rid), /clock_regression/);
    assert.throws(() => f.service.offerOutbox(host, rid), /clock_regression/);
    assert.throws(() => f.service.setEnabled(owner, rid, 1, false), /clock_regression/);
    f.now(baseTime + 60_000);
    assert.deepEqual(f.service.tick(host, rid), { kind: 'not-due' });
    assert.equal(f.service.offerOutbox(host, rid).length, 1);
  } finally { f.cleanup(); }
});

test('a competing independent process sees the updated cursor and commits one slot', async () => {
  const f = fixture();
  try {
    f.service.save(owner, rid, null, spec(), true);
    const results = await Promise.all([child(f.file, baseTime + 60_000, 'normal'), child(f.file, baseTime + 60_000, 'normal')]);
    for (const r of results) assert.equal(r.code,0,r.stderr);
    const kinds = results.map(r => JSON.parse(r.data).kind).sort();
    assert.deepEqual(kinds, ['advanced','not-due']);
    f.now(baseTime + 60_000);
    assert.equal(f.service.offerOutbox(host, rid).length, 1);
  } finally { f.cleanup(); }
});

test('abrupt loss inside the write rolls back occurrence/outbox; a committed exit does not double publish', async () => {
  const f = fixture();
  try {
    f.service.save(owner, rid, null, spec(), true);
    const before = await child(f.file, baseTime + 60_000, 'precommit-exit');
    assert.equal(before.code,71,before.stderr);
    f.reopen();
    assert.equal(f.service.get(owner, rid).nextDue, '2026-12-01T00:01:00.000Z');
    assert.deepEqual(f.service.history(owner, rid), []);
    assert.deepEqual(f.service.offerOutbox(host, rid), []);
    const after = await child(f.file, baseTime + 60_000, 'postcommit-exit');
    assert.equal(after.code,72,after.stderr);
    f.now(baseTime + 60_000);
    f.reopen();
    assert.deepEqual(f.service.tick(host, rid), { kind: 'not-due' });
    assert.equal(f.service.offerOutbox(host, rid).length, 1);
  } finally { f.cleanup(); }
});

test('reject foreign namesake and recognized-id drift without changing their rows or SQLite settings', () => {
  const dir = mkdtempSync(join(fixtureRoot, 'nimmee-routine-foreign-'));
  try {
    for (const [name, app, v] of [['foreign',0,0], ['namesake',0x4e535243,1]] as const) {
      const file = join(dir, name + '.sqlite');
      const db = new DatabaseSync(file);
      db.exec(`PRAGMA application_id=${app}; PRAGMA user_version=${v}; CREATE TABLE sqliteMetadata (note TEXT);
        INSERT INTO sqliteMetadata VALUES ('fixture-safe');`);
      db.close();
      assert.throws(() => new RoutineScheduler(file,{ authorize: fixtureScope }), /unrecognized_database/);
      const unchanged = new DatabaseSync(file);
      try {
        assert.equal(unchanged.prepare('SELECT note FROM sqliteMetadata').get()?.note, 'fixture-safe');
        assert.equal(unchanged.prepare('PRAGMA application_id').get()?.application_id, app);
        assert.equal(unchanged.prepare('PRAGMA user_version').get()?.user_version, v);
        assert.equal(unchanged.prepare('PRAGMA journal_mode').get()?.journal_mode, 'delete');
      } finally { unchanged.close(); }
    }
  } finally { if (!retainFixtures) rmSync(dir,{ recursive: true, force: true }); }
});

test('accept Unicode scalar IDs and reject invalid ranges, oversize policies and unsupported inputs', () => {
  const f = fixture();
  try {
    const long = '🪨'.repeat(256);
    assert.equal(f.service.save(owner, long, null, spec(), true).id, long);
    for (const bad of ['','\0','🪨'.repeat(257),'native\uD800']) assert.throws(
      () => f.service.get(owner, bad), /invalid_id/);
    for (const bad of [{ kind: 'latest', graceSeconds: 86_400_000 }, { kind: 'latest', graceSeconds: 29 },
      { kind: 'catch-up', graceSeconds: 60, limit: 17 }, { kind: 'skip', graceSeconds: 60 }])
      assert.throws(() => f.service.save(owner, rid, null, spec(bad), true), /invalid_missed_policy/);
    assert.throws(() => f.service.history(owner, long, 0, 129), /invalid_integer/);
    assert.throws(() => f.service.offerOutbox(host, long, -1), /invalid_integer/);
  } finally { f.cleanup(); }
});

test('an on-time boundary is inclusive and a completed one-off never schedules itself again', () => {
  const f = fixture();
  try {
    const once: RoutineSpec = { rule: { kind: 'once', date: '2026-12-01', time: '00:01' },
      timeZone: 'UTC', missed: { kind: 'skip' } };
    f.service.save(owner, rid, null, once, true);
    f.now(baseTime + 90_000);
    const due = advanced(f.service.tick(host, rid));
    assert.equal(due.queued[0].kind, 'queued');
    assert.equal(due.nextDue, null);
    f.reopen();
    f.now(baseTime + 30 * 24 * 60 * 60 * 1000);
    assert.deepEqual(f.service.tick(host, rid), { kind: 'not-due' });
    assert.equal(f.service.offerOutbox(host, rid).length, 1);
  } finally { f.cleanup(); }
});

test('offer limit and cursor page only the requested routine and current revision', () => {
  const f = fixture();
  try {
    const schedule = spec({ kind: 'catch-up', graceSeconds: 30, limit: 4 }, 1);
    f.service.save(owner, rid, null, schedule, true);
    f.service.save(owner, 'other-fake', null, schedule, true);
    f.now(baseTime + 5_000);
    advanced(f.service.tick(host, 'other-fake'));
    const expected = advanced(f.service.tick(host, rid)).queued;
    const page = f.service.offerOutbox(host, rid, 0, 2);
    assert.equal(page.length, 2);
    assert.deepEqual([...page,...f.service.offerOutbox(host, rid, page[1].cursor, 2)], expected);
    assert.deepEqual(f.service.offerOutbox(host, rid, expected[3].cursor, 2), []);
  } finally { f.cleanup(); }
});

function durableRows(file: string) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    return {
      clocks: db.prepare('SELECT * FROM workspace_clock ORDER BY workspace').all(),
      routines: db.prepare('SELECT * FROM routine ORDER BY workspace,id').all(),
      revisions: db.prepare('SELECT * FROM revision ORDER BY workspace,routine,number').all(),
      occurrences: db.prepare('SELECT * FROM occurrence ORDER BY number').all(),
      outbox: db.prepare('SELECT * FROM outbox ORDER BY number').all(),
    };
  } finally { db.close(); }
}

test('historical occurrence inspection retains the exact original revision after edit and restart', t => {
  const f = fixture();
  try {
    const a = f.service.save(owner, rid, null, { ...spec({ kind: 'latest', graceSeconds: 45 }),
      timeZone: 'America/New_York' }, true);
    f.now(baseTime + 220_000);
    const first = advanced(f.service.tick(host, rid));
    assert.ok(first.skipped);
    assert.equal(first.queued.length, 1);
    assert.equal(first.queued[0].kind, 'late');
    const b = f.service.save(owner, rid, a.revision, { ...spec({ kind: 'catch-up', graceSeconds: 120, limit: 2 }, 90),
      timeZone: 'Asia/Tokyo' }, true);
    f.now(baseTime + 270_000);
    const second = advanced(f.service.tick(host, rid));
    assert.equal(second.queued.length, 1);
    assert.equal(second.queued[0].kind, 'queued');
    assert.deepEqual(f.service.history(owner, rid), [first.skipped, ...first.queued, ...second.queued]);
    assert.deepEqual(f.service.get(owner, rid).schedule, b.schedule);
    assert.notDeepEqual(a.schedule, b.schedule);
    f.reopen();
    const before = durableRows(f.file);
    const latest = f.service.get(owner, rid);
    const offered = f.service.offerOutbox(host, rid);
    f.now(baseTime);
    t.mock.method(Intl, 'DateTimeFormat', () => { throw new Error('Historical inspection must not resolve a zone again'); });
    for (const occurrence of [first.skipped, first.queued[0]]) {
      assert.deepEqual(f.service.inspectOccurrence(owner, rid, occurrence.cursor), { occurrence, schedule: a.schedule });
    }
    assert.deepEqual(f.service.inspectOccurrence(owner, rid, second.queued[0].cursor), { occurrence: second.queued[0], schedule: b.schedule });
    const editedCopy = f.service.inspectOccurrence(owner, rid, first.queued[0].cursor);
    editedCopy.schedule.timeZone = 'changed-only-in-returned-copy';
    assert.deepEqual(f.service.inspectOccurrence(owner, rid, first.queued[0].cursor).schedule, a.schedule);
    assert.deepEqual(f.service.get(owner, rid), latest);
    f.now(baseTime + 270_000);
    assert.deepEqual(f.service.offerOutbox(host, rid), offered);
    assert.deepEqual(durableRows(f.file), before);
    assert.equal(before.revisions.length, 2);
    assert.equal(before.occurrences.length, 3);
    assert.equal(before.outbox.length, 2);
  } finally { f.cleanup(); }
});

test('historical occurrence inspection binds all current owner, tenant, routine and cursor fields', () => {
  let grant = 1, recheck = false, checks = 0, throwAtRecheck = false;
  const authorize: Broker = r => {
    if (r.workspaceId !== owner.workspaceId || r.subjectId !== owner.subjectId || r.role !== 'owner') return fixtureScope(r);
    if (r.revision !== grant) return false;
    if (recheck && ++checks > 1) {
      if (throwAtRecheck) throw new Error('synthetic private broker canary');
      return false;
    }
    return true;
  };
  const f = fixture(baseTime, authorize);
  try {
    f.service.save(owner, rid, null, spec(), true);
    f.service.save(owner, 'other-routine', null, spec(), true);
    f.service.save(otherOwner, rid, null, spec(), true);
    f.now(baseTime + 60_000);
    const one = advanced(f.service.tick(host, rid)).queued[0];
    const foreignRoutine = advanced(f.service.tick(host, 'other-routine')).queued[0];
    const foreignWorkspace = advanced(f.service.tick(otherHost, rid)).queued[0];
    const before = durableRows(f.file);
    for (const [scope, routineId, cursor] of [
      [intruder, rid, one.cursor], [otherOwner, rid, one.cursor],
      [owner, rid, foreignWorkspace.cursor], [owner, rid, foreignRoutine.cursor],
      [owner, 'missing-routine', one.cursor], [owner, rid, Number.MAX_SAFE_INTEGER],
    ] as const) {
      assert.throws(() => f.service.inspectOccurrence(scope, routineId, cursor), /^Error: occurrence_not_found$/);
    }
    assert.throws(() => f.service.inspectOccurrence(host, rid, one.cursor), /^Error: not_authorized$/);
    for (const cursor of [0, -1, 1.5, Infinity, NaN, Number.MAX_SAFE_INTEGER + 1, '1' as unknown as number]) {
      assert.throws(() => f.service.inspectOccurrence(owner, rid, cursor), /invalid_integer/);
    }
    for (const bad of ['', '\0', '🪨'.repeat(257)]) assert.throws(
      () => f.service.inspectOccurrence(owner, bad, one.cursor), /invalid_id/);
    grant = 2;
    assert.throws(() => f.service.inspectOccurrence(owner, rid, one.cursor), /^Error: not_authorized$/);
    const current = { ...owner, revision: grant };
    assert.deepEqual(f.service.inspectOccurrence(current, rid, one.cursor).occurrence, one);
    assert.deepEqual(f.service.inspectOccurrence(otherOwner, rid, foreignWorkspace.cursor).occurrence, foreignWorkspace);
    recheck = true;
    checks = 0;
    assert.throws(() => f.service.inspectOccurrence(current, rid, one.cursor), /^Error: not_authorized$/);
    assert.equal(checks, 2);
    checks = 0;
    throwAtRecheck = true;
    assert.throws(() => f.service.inspectOccurrence(current, rid, one.cursor), /^Error: not_authorized$/);
    assert.deepEqual(durableRows(f.file), before);
  } finally { f.cleanup(); }
});

test('historical occurrence inspection projects each reviewed rule kind without new calendar preview', () => {
  const f = fixture();
  const rules: RoutineSpec['rule'][] = [
    { kind: 'once', date: '2026-12-01', time: '00:01' },
    { kind: 'interval', anchorUtc: initial, everySeconds: 60 },
    { kind: 'weekly', isoWeekday: 2, time: '00:01' },
    { kind: 'monthly', day: 1, time: '00:01' },
    { kind: 'last-day', time: '00:01' },
    { kind: 'annual', month: 12, day: 1, time: '00:01' },
  ];
  try {
    const saved = rules.map((rule, i) => f.service.save(owner, 'rule-' + i, null, { rule, timeZone: 'UTC', missed: { kind: 'skip' } }, true));
    const ordered = saved.sort((x, y) => Date.parse(x.nextDue!) - Date.parse(y.nextDue!));
    for (const routine of ordered) {
      f.now(Date.parse(routine.nextDue!));
      const occurrence = advanced(f.service.tick(host, routine.id)).queued[0];
      assert.deepEqual(f.service.inspectOccurrence(owner, routine.id, occurrence.cursor), { occurrence, schedule: routine.schedule });
    }
    const before = durableRows(f.file);
    assert.equal(before.revisions.length, rules.length);
    assert.equal(before.occurrences.length, rules.length);
  } finally { f.cleanup(); }
});

test('historical occurrence inspection fails closed for malformed stored revision data', () => {
  const f = fixture();
  try {
    f.service.save(owner, rid, null, spec(), true);
    f.now(baseTime + 60_000);
    const occurrence = advanced(f.service.tick(host, rid)).queued[0];
    const db = new DatabaseSync(f.file);
    try {
      for (const [rule, zone, policy] of [
        ['{"kind":"interval","anchorUtc":"synthetic-private-canary","everySeconds":60}', 'UTC', '{"kind":"skip"}'],
        [JSON.stringify({ ...spec().rule as object, extra: 'synthetic-private-canary' }), 'UTC', '{"kind":"skip"}'],
        [JSON.stringify(spec().rule), 'UTC', '{"kind":"skip","extra":"synthetic-private-canary"}'],
        [JSON.stringify(spec().rule), 'x'.repeat(3_000), '{"kind":"skip"}'],
        ['{invalid-synthetic-record', 'UTC', '{"kind":"skip"}'],
      ]) {
        db.prepare('UPDATE revision SET rule=?,zone=?,policy=? WHERE workspace=? AND routine=? AND number=?')
          .run(rule, zone, policy, owner.workspaceId, rid, 1);
        const unchanged = durableRows(f.file);
        assert.throws(() => f.service.inspectOccurrence(owner, rid, occurrence.cursor), /^Error: (invalid_record|occurrence_not_found)$/);
        assert.deepEqual(durableRows(f.file), unchanged);
      }
    } finally { db.close(); }
  } finally { f.cleanup(); }
});
