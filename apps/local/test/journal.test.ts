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
            j.cancel(v.id, 'stop', r.version);
            const final = j.advance(v.id, p);
            assert.equal(final.state, 'cancelled');
            assert.equal(p.countNotes(), point === 'after_provider_commit' ? 1 : 0);
            assert.equal(Boolean(final.receipt), point === 'after_provider_commit');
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
