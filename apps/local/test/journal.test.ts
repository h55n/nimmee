import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, rmSync, chmodSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { FakeNoteProvider } from '../src/fake-provider.ts';
import { LocalJournal } from '../src/journal.ts';
import { JournalError } from '../src/database.ts';
import type { RunView, Delta } from '../src/journal.ts';
const child = fileURLToPath(new URL('./fault-child.ts', import.meta.url));
const body = (id = 'm1', text = 'A test note.') => ({ id, parts: [{ kind: 'text', text }], mentions: ['a1'] });
const code = (s: string) => (e: unknown) => e instanceof JournalError && e.code === s;
function fixture<T>(f: (dir: string) => T): T {
    const dir = mkdtempSync(join(tmpdir(), 'nimmee-issue2-'));
    try {
        return f(dir);
    }
    finally {
        rmSync(dir, { recursive: true, force: true });
    }
}
function open(dir: string, now?: () => number) { return new LocalJournal(join(dir, 'journal.sqlite'), 'w1', 'owner', { now }); }
function provider(dir: string) { return new FakeNoteProvider(join(dir, 'provider.sqlite')); }
function approve(j: LocalJournal, v: RunView, allow = true, key = 'decision') {
    const a = v.approval!;
    return j.decide(v.id, key, v.version, a.id, a.digest, allow);
}
function crash(dir: string, id: string, point: string) {
    const p = spawnSync(process.execPath, [child, dir, id, point], { encoding: 'utf8', timeout: 10000 });
    assert.equal(p.status, 77, p.error?.message ?? p.stderr);
}
test('durable accept, ephemeral stream, restart, single effect, ordered replay', () => fixture(dir => {
    let j = open(dir);
    const p = provider(dir);
    try {
        const created = j.create('c1', 'request', body()), deltas: Delta[] = [];
        assert.equal(created.state, 'queued');
        const waiting = j.advance(created.id, p, d => deltas.push(d));
        assert.equal(waiting.state, 'waiting');
        assert.deepEqual(deltas.map(d => [d.offset, d.generation]), [['0', '1'], ['1', '1']]);
        assert.equal(p.countNotes(), 0);
        j.close();
        j = open(dir);
        assert.deepEqual(j.get(created.id), waiting);
        const approved = approve(j, waiting), finished = j.advance(created.id, p);
        assert.equal(finished.state, 'succeeded');
        assert.ok(finished.receipt);
        assert.equal(finished.approval?.status, 'consumed');
        assert.deepEqual(approve(j, waiting), approved); // replay precedes stale version
        assert.deepEqual(j.create('c1', 'request', body()), created);
        assert.deepEqual(j.advance(created.id, p), finished);
        assert.equal(p.countNotes(), 1);
        const events = j.events(), a = j.events('0', 2), b = j.events(a.at(-1)!.seq, 256);
        assert.deepEqual([...a, ...b], events);
        assert.deepEqual(events.map(e => e.type), ['run.queued', 'run.running', 'run.waiting', 'run.queued', 'run.running', 'run.succeeded']);
        assert.deepEqual(events.map(e => e.aggregate.version), ['1', '2', '3', '4', '5', '6']);
        assert.ok(events.every(e => e.v === 1 && e.workspaceId === 'w1' && e.epoch === '1' && e.traceId === created.id));
        assert.equal(new Set(events.map(e => e.id)).size, events.length);
        assert.doesNotMatch(JSON.stringify(events), /A test note/);
    }
    finally {
        j.close();
        p.close();
    }
}));
test('input, version, exact consent, immutable message ID and tenant checks', () => fixture(dir => {
    const j = open(dir), p = provider(dir);
    try {
        const v = j.create('c1', 'k1', body()), w = j.advance(v.id, p), a = w.approval!;
        assert.equal(j.create('c1', 'k2', body()).id, v.id);
        assert.throws(() => j.create('c1', 'k1', body('m1', 'different')), code('key_reused'));
        assert.throws(() => j.create('c1', 'k3', body('m1', 'different')), code('message_reused'));
        for (const invalid of [{ ...body(), principal: 'admin' }, { ...body(), parts: [{ kind: 'file', text: 'x' }] }, null, body('m2', 'x'.repeat(8193))]) {
            assert.throws(() => j.create('c1', 'k3', invalid), JournalError);
        }
        assert.throws(() => new LocalJournal(join(dir, 'journal.sqlite'), 'other', 'owner'), code('not_found'));
        assert.throws(() => new LocalJournal(join(dir, 'journal.sqlite'), 'w1', 'other'), code('not_found'));
        assert.throws(() => j.decide(v.id, 'decision', '1', a.id, a.digest, true), code('version_conflict'));
        assert.throws(() => j.decide(v.id, 'decision', w.version, a.id, 'a'.repeat(64), true), code('intent_mismatch'));
        assert.throws(() => j.decide(v.id, 'decision', w.version, 'other', a.digest, true), code('intent_mismatch'));
        assert.equal(approve(j, w, false).state, 'cancelled');
        assert.throws(() => approve(j, w, true), code('key_reused'));
        assert.throws(() => approve(j, w, true, 'late'), code('version_conflict'));
        assert.equal(j.advance(v.id, p).state, 'cancelled');
        assert.equal(p.countNotes(), 0);
        assert.throws(() => j.events('1e3'), code('invalid_integer'));
        assert.throws(() => j.events('0', 10000), code('invalid_page'));
    }
    finally {
        j.close();
        p.close();
    }
}));
test('FIFO waiting run keeps its session slot; cancel bypasses the queue', () => fixture(dir => {
    const j = open(dir), p = provider(dir);
    try {
        const a = j.create('c1', 'a', body()), b = j.create('c1', 'b', body('m2'));
        const w = j.advance(a.id, p);
        assert.equal(j.advance(b.id, p).state, 'queued');
        assert.equal(j.cancel(a.id, 'stop', w.version).state, 'cancelled');
        assert.equal(j.advance(b.id, p).state, 'waiting');
        assert.throws(() => approve(j, w), code('version_conflict'));
        assert.equal(p.countNotes(), 0);
    }
    finally {
        j.close();
        p.close();
    }
}));
test('expired approval cannot be granted or dispatched', () => fixture(dir => {
    let time = Date.parse('2026-12-20T00:00:00.000Z');
    const j = open(dir, () => time), p = provider(dir);
    try {
        const a = j.create('c1', 'a', body()), b = j.create('c2', 'b', body('m2'));
        const x = j.advance(a.id, p), y = j.advance(b.id, p);
        approve(j, y);
        time += 300000;
        assert.throws(() => approve(j, x), code('approval_expired'));
        assert.equal(j.get(a.id).state, 'failed');
        assert.equal(j.get(a.id).approval?.status, 'revoked');
        assert.equal(j.advance(b.id, p).state, 'failed');
        assert.equal(p.countNotes(), 0);
    }
    finally {
        j.close();
        p.close();
    }
}));
for (const point of ['after_prepare', 'after_dispatch_intent', 'after_provider_commit', 'after_receipt']) {
    test('process exits ' + point + '; reopen and execute exactly one fixture effect', () => fixture(dir => {
        let j = open(dir), p = provider(dir), id = '';
        try {
            const v = j.create('c1', 'create', body());
            id = v.id;
            if (point !== 'after_prepare')
                approve(j, j.advance(id, p));
        }
        finally {
            j.close();
            p.close();
        }
        crash(dir, id, point);
        j = open(dir);
        p = provider(dir);
        try {
            assert.equal(p.countNotes(), point === 'after_receipt' || point === 'after_provider_commit' ? 1 : 0);
            if (point === 'after_prepare') {
                assert.equal(j.get(id).state, 'waiting');
                approve(j, j.get(id));
            }
            const final = j.advance(id, p);
            assert.equal(final.state, 'succeeded');
            assert.ok(final.receipt);
            assert.deepEqual(j.advance(id, p), final);
            assert.equal(p.countNotes(), 1);
            assert.equal(j.events().filter(e => e.type === 'run.succeeded').length, 1);
        }
        finally {
            j.close();
            p.close();
        }
    }));
}
for (const point of ['after_dispatch_intent', 'after_provider_commit']) {
    test('cancel after crash at ' + point + ' never submits a new effect', () => fixture(dir => {
        let j = open(dir), p = provider(dir);
        const v = j.create('c1', 'k', body());
        approve(j, j.advance(v.id, p));
        j.close();
        p.close();
        crash(dir, v.id, point);
        j = open(dir);
        p = provider(dir);
        try {
            const r = j.get(v.id);
            assert.equal(r.effect, 'dispatching');
            const cancelled = j.cancel(v.id, 'stop', r.version);
            const dbPath = join(dir, 'journal.sqlite');
            function durableRun() {
                const db = new DatabaseSync(dbPath);
                try {
                    return db.prepare('SELECT * FROM run WHERE id=?').get(v.id);
                }
                finally { db.close(); }
            }
            const unchanged = durableRun();
            const final = j.advance(v.id, p);
            assert.deepEqual(durableRun(), unchanged);
            assert.equal(final.state, 'cancelled');
            assert.equal(final.version, cancelled.version);
            assert.equal(p.countNotes(), point === 'after_provider_commit' ? 1 : 0);
            assert.equal(Boolean(final.receipt), point === 'after_provider_commit');
            assert.equal(final.effect, point === 'after_provider_commit' ? 'applied' : 'none');
            j.close();
            j = open(dir);
            assert.deepEqual(j.get(v.id), final);
            assert.deepEqual(j.resumePending(p), []);
            assert.deepEqual(j.advance(v.id, p), final);
            let cursor = '0', terminal: { state: string; version: string } | undefined;
            let effect: { state: string; receipt?: string } | undefined;
            let reconciliations = 0;
            for (;;) {
                const events = j.events(cursor, 2);
                if (events.length === 0) break;
                cursor = events.at(-1)!.seq;
                for (const e of events) {
                    if (e.aggregate.kind === 'run' && e.aggregate.id === v.id && e.type === 'run.cancelled')
                        terminal = { state: e.type.slice(4), version: e.aggregate.version };
                    if (e.aggregate.kind === 'effect' && e.type === 'effect.reconciled' && e.data.runId === v.id) {
                        assert.equal(e.aggregate.id, j.effectPreview(v.id).id);
                        assert.equal(e.aggregate.version, '1');
                        assert.equal(e.data.effectId, e.aggregate.id);
                        reconciliations++;
                        if (e.data.outcome === 'applied' && typeof e.data.receipt === 'string')
                            effect = { state: 'applied', receipt: e.data.receipt };
                        else {
                            assert.equal(e.data.outcome, 'absent');
                            assert(!Object.hasOwn(e.data, 'receipt'));
                            effect = { state: 'none' };
                        }
                    }
                }
            }
            assert.equal(reconciliations, 1);
            assert.deepEqual(terminal, { state: final.state, version: final.version });
            assert.deepEqual(effect, { state: final.effect, ...(final.receipt ? { receipt: final.receipt } : {}) });
        }
        finally {
            j.close();
            p.close();
        }
    }));
}
test('different provider store cannot replay a dispatched action', () => fixture(dir => {
    let j = open(dir), p = provider(dir);
    const v = j.create('c1', 'k', body());
    approve(j, j.advance(v.id, p));
    j.close();
    p.close();
    crash(dir, v.id, 'after_provider_commit');
    j = open(dir);
    const wrong = new FakeNoteProvider(join(dir, 'different.sqlite'));
    p = provider(dir);
    try {
        assert.throws(() => j.advance(v.id, wrong), code('wrong_provider'));
        assert.equal(wrong.countNotes(), 0);
        assert.equal(j.advance(v.id, p).state, 'succeeded');
        assert.equal(p.countNotes(), 1);
    }
    finally {
        j.close();
        wrong.close();
        p.close();
    }
}));
test('rejects foreign or newer database without migrating or deleting it', () => fixture(dir => {
    const f = join(dir, 'journal.sqlite');
    writeFileSync(f, '', { mode: 0o600 });
    const db = new DatabaseSync(f);
    db.exec('CREATE TABLE unrelated(v); INSERT INTO unrelated VALUES(14)');
    db.close();
    assert.throws(() => open(dir), code('incompatible_database'));
    const check = new DatabaseSync(f);
    assert.equal(check.prepare('SELECT v FROM unrelated').get()!.v, 14);
    check.close();
    const p = join(dir, 'future.sqlite');
    writeFileSync(p, '', { mode: 0o600 });
    const newer = new DatabaseSync(p);
    newer.exec('PRAGMA application_id=1313688113; PRAGMA user_version=2');
    newer.close();
    assert.throws(() => new LocalJournal(p, 'w1', 'owner'), code('incompatible_database'));
    if (process.platform !== 'win32') {
        chmodSync(p, 0o644);
        assert.throws(() => new LocalJournal(p, 'w1', 'owner'), code('private_database_required'));
    }
}));
test('interrupted acceptance rolls back run and event; original key remains safe', () => fixture(dir => {
    let j = open(dir);
    j.close();
    crash(dir, 'unused', 'before_accept_commit');
    j = open(dir);
    try {
        assert.deepEqual(j.events(), []);
        const a = j.create('c1', 'create', body());
        assert.equal(j.create('c1', 'create', body()).id, a.id);
        assert.equal(j.events().length, 1);
    }
    finally {
        j.close();
    }
}));
for (const point of ['before_decision_commit', 'after_decision_commit']) {
    test('process loss ' + point + ' keeps the consent decision and command receipt atomic', () => fixture(dir => {
        let j = open(dir), p = provider(dir);
        const v = j.create('c1', 'create', body());
        const w = j.advance(v.id, p);
        j.close();
        p.close();
        crash(dir, v.id, point);
        j = open(dir);
        p = provider(dir);
        try {
            const before = j.get(v.id);
            assert.equal(before.state, point === 'before_decision_commit' ? 'waiting' : 'queued');
            assert.equal(p.countNotes(), 0);
            approve(j, w, true, 'crash-decision');
            const results = j.resumePending(p);
            assert.equal(results.length, 1);
            assert.equal(results[0].state, 'succeeded');
            assert.deepEqual(j.resumePending(p), []);
            assert.equal(p.countNotes(), 1);
        }
        finally {
            j.close();
            p.close();
        }
    }));
}
test('bounded restart scan skips blocked sessions rather than approving implicitly', () => fixture(dir => {
    let j = open(dir);
    const p = provider(dir);
    try {
        const first = j.create('c1', 'first', body()), next = j.create('c1', 'next', body('m2')), other = j.create('c2', 'other', body('m3'));
        j.advance(first.id, p);
        j.close();
        j = open(dir);
        assert.deepEqual(j.resumePending(p, 1).map(v => v.id), [other.id]);
        assert.equal(j.get(next.id).state, 'queued');
        assert.deepEqual(j.resumePending(p, 1), []);
        assert.equal(p.countNotes(), 0);
    }
    finally {
        j.close();
        p.close();
    }
}));

test('restart expires a pending same-session head and resumes its waiting follower', () => fixture(dir => {
    let now = Date.parse('2026-12-20T00:00:00.000Z');
    let journal = open(dir, () => now);
    const fake = provider(dir);
    try {
        const head = journal.create('same-room', 'head', body());
        const next = journal.create('same-room', 'next', body('m2'));
        const waiting = journal.advance(head.id, fake);
        assert.equal(waiting.state, 'waiting');
        assert.equal(journal.advance(next.id, fake).state, 'queued');
        journal.close();
        now = Date.parse(waiting.approval!.expiresAt);
        journal = open(dir, () => now);
        const recovered = journal.resumePending(fake);
        assert.deepEqual(recovered.map(v => [v.id, v.state]), [[head.id, 'failed'], [next.id, 'waiting']]);
        assert.equal(journal.get(head.id).approval?.status, 'revoked');
        assert.throws(() => approve(journal, waiting), code('version_conflict'));
        assert.equal(fake.countNotes(), 0);
        assert.deepEqual(journal.resumePending(fake), []);
        assert.equal(journal.events().filter(e => e.type === 'run.failed' && e.data.reason === 'approval_expired').length, 1);
    }
    finally {
        journal.close();
        fake.close();
    }
}));

test('direct follower advance releases a lapsed head without bypassing an unexpired wait', () => fixture(dir => {
    let now = Date.parse('2026-12-20T00:00:00.000Z');
    const journal = open(dir, () => now);
    const fake = provider(dir);
    try {
        const head = journal.create('same-room', 'head', body());
        const next = journal.create('same-room', 'next', body('m2'));
        const waiting = journal.advance(head.id, fake);
        now = Date.parse(waiting.approval!.expiresAt) - 1;
        assert.equal(journal.advance(next.id, fake).state, 'queued');
        now++;
        assert.equal(journal.advance(next.id, fake).state, 'waiting');
        assert.equal(journal.get(head.id).state, 'failed');
        assert.equal(fake.countNotes(), 0);
    }
    finally {
        journal.close();
        fake.close();
    }
}));

test('foreign sqliteMetadata rows and original application/version markers are untouched', () => fixture(dir => {
    const file = join(dir, 'journal.sqlite');
    writeFileSync(file, '', { mode: 0o600 });
    const setup = new DatabaseSync(file);
    try {
        setup.exec("CREATE TABLE sqliteMetadata(v INTEGER); INSERT INTO sqliteMetadata VALUES(17);");
        setup.exec("PRAGMA application_id=0; PRAGMA user_version=0; PRAGMA journal_mode=DELETE;");
    }
    finally { setup.close(); }
    assert.throws(() => open(dir).close(), code('incompatible_database'));
    const db = new DatabaseSync(file);
    try {
        assert.equal(db.prepare('SELECT v FROM sqliteMetadata').get()?.v, 17);
        assert.equal(db.prepare('PRAGMA application_id').get()?.application_id, 0);
        assert.equal(db.prepare('PRAGMA user_version').get()?.user_version, 0);
        assert.equal(db.prepare('PRAGMA journal_mode').get()?.journal_mode, 'delete');
        assert.deepEqual(db.prepare('SELECT name FROM sqlite_schema').all().map(r => r.name), ['sqliteMetadata']);
    }
    finally { db.close(); }
}));
