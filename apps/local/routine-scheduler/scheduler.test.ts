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
const fixtureScope: Broker = r => [owner, host, otherOwner, otherHost, intruder].some(x => x.role === r.role &&
  x.workspaceId === r.workspaceId && x.subjectId === r.subjectId && x.revision === r.revision);

function spec(missed: RoutineSpec['missed'] = { kind: 'skip' }, interval = 60): RoutineSpec {
  return { rule: { kind: 'interval', anchorUtc: initial, everySeconds: interval }, timeZone: 'UTC', missed };
}

function fixture(at = baseTime, authorize = fixtureScope) {
  const dir = mkdtempSync(join(tmpdir(), 'nimmee-routine-fixture-'));
  const file = join(dir, 'routine.sqlite');
  let now = at, service = new RoutineScheduler(file, { authorize, clock: () => now });
  return { file, now: (value: number) => { now = value; }, get service() { return service; },
    reopen() { service.close(); service = new RoutineScheduler(file, { authorize, clock: () => now }); },
    cleanup() { service.close(); rmSync(dir, { recursive: true, force: true }); } };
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
  const dir = mkdtempSync(join(tmpdir(), 'nimmee-routine-foreign-'));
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
  } finally { rmSync(dir,{ recursive: true, force: true }); }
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
