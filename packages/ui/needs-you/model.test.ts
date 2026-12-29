import test from 'node:test';
import assert from 'node:assert/strict';
import { DISPLAY_FRESHNESS_MS, MAX_PENDING, NeedsYouModel, type Scope } from './model.ts';

const base = '2026-03-01T10:00:00.000Z';
const later = '2026-03-01T10:00:01.000Z';
const start = '2026-03-01T09:59:00.000Z';
const future = '2026-03-01T11:00:00.000Z';
const identity = {
  viewerId: 'viewer-a', workspaceId: 'workspace-a', authorizationRevision: 1,
  viewerLabel: 'Test owner', workspaceLabel: 'Sample workspace'
};
function item(overrides: Record<string, unknown> = {}) {
  return {
    threadId: 'thread-a', threadLabel: 'Launch notes', itemId: 'request-a', itemVersion: 1,
    kind: 'approval', agentLabel: 'Research helper', location: 'cloud', requestedAt: start, expiresAt: future,
    ...overrides
  };
}
function snapshot(scope: Scope, revision = 1, items: unknown[] = [item()], observedAt = base) {
  return { scope, revision, complete: true, observedAt, items };
}
function fixture() {
  let now = 0;
  const model = new NeedsYouModel(() => now);
  const scope = model.begin(identity);
  assert.ok(scope);
  return { model, scope, time: (n: number) => { now = n; } };
}
function current(model: NeedsYouModel) {
  const view = model.view();
  assert.equal(view.status, 'current');
  if (view.status !== 'current') throw Error('Expected current projection.');
  return view;
}

test('bounded authoritative list groups by thread, orders by expiry and request, and omits only host-observed expiry', () => {
  const { model, scope } = fixture();
  assert.equal(model.view().status, 'loading');
  const items = [
    item({ itemId: 'second-in-a', expiresAt: null }),
    item({ itemId: 'already-expired', expiresAt: base }),
    item({ threadId: 'thread-b', threadLabel: 'Team room', itemId: 'b', expiresAt: later, kind: 'question', location: 'device' }),
    item()
  ];
  assert.equal(model.receive(snapshot(scope, 1, items)), true);
  const view = current(model);
  assert.equal(view.count, 3);
  assert.deepEqual(view.groups.map(g => [g.label, g.rows.length]), [['Team room', 1], ['Launch notes', 2]]);
  assert.deepEqual(view.groups.flatMap(g => g.rows.map(r => r.selection.itemId)), ['b', 'request-a', 'second-in-a']);
  assert.equal(view.observedAt, base);
  assert.equal(view.viewerLabel, 'Test owner');
  assert.ok(Object.isFrozen(view.groups) && Object.isFrozen(view.groups[0].rows) && Object.isFrozen(view.groups[0].rows[0].selection));
  assert.equal(model.receive(snapshot(scope, 2, [], later)), true);
  assert.equal(current(model).count, 0);
});

test('exact current selection is a typed read-only navigation, not an arbitrary supplied or old target', () => {
  const { model, scope } = fixture();
  model.receive(snapshot(scope));
  const row = current(model).groups[0].rows[0];
  assert.deepEqual(model.select(row.selection), {
    viewerId: scope.viewerId, workspaceId: scope.workspaceId, authorizationRevision: scope.authorizationRevision,
    challenge: scope.challenge, snapshotRevision: 1, threadId: 'thread-a', itemId: 'request-a', itemVersion: 1
  });
  assert.equal(model.select({ ...row.selection }), null);
  assert.equal(model.receive(snapshot(scope, 2, [item({ itemVersion: 2 })], later)), true);
  assert.equal(model.select(row.selection), null);
  assert.equal(model.select(current(model).groups[0].rows[0].selection)?.itemVersion, 2);
});

test('wrong challenge, viewer, workspace, authorization revision and lower revision never replace current data', () => {
  const { model, scope } = fixture();
  model.receive(snapshot(scope, 3));
  const selected = current(model).groups[0].rows[0].selection;
  const previous = model.view();
  for (const wrong of [
    { ...scope, challenge: 'stale-challenge' }, { ...scope, viewerId: 'viewer-b' },
    { ...scope, workspaceId: 'workspace-b' }, { ...scope, authorizationRevision: 2 }
  ]) {
    assert.equal(model.receive({ ...snapshot(wrong, 4, []), unexpectedPayload: 'synthetic' }), false);
    assert.equal(model.view(), previous);
    assert.equal(model.select(selected), selected);
  }
  assert.equal(model.receive({ ...snapshot(scope, 2, []), complete: false }), false);
  assert.equal(model.view(), previous);
});

test('same revision is canonical regardless row order; changed data or changed host time at same revision retires challenge', () => {
  const { model, scope } = fixture();
  const items = [item(), item({ itemId: 'b' })];
  model.receive(snapshot(scope, 1, items));
  const prior = model.view();
  assert.equal(model.receive(snapshot(scope, 1, [...items].reverse())), false);
  assert.equal(model.view(), prior);
  assert.equal(model.receive(snapshot(scope, 1, items, later)), false);
  assert.equal(model.view().status, 'error');
  assert.equal(model.view().count, null);
  assert.equal(model.receive(snapshot(scope, 2, items, later)), false);
  const newScope = model.begin(identity);
  assert.ok(newScope);
  model.receive(snapshot(newScope, 1, items));
  assert.equal(model.receive(snapshot(newScope, 1, [item()])), false);
  assert.equal(model.view().status, 'error');
});

test('host observed time never moves backwards and a fresh revision at the same time does not extend freshness', () => {
  const { model, scope, time } = fixture();
  model.receive(snapshot(scope, 1, [item()], later));
  time(29_500);
  assert.equal(model.receive(snapshot(scope, 2, [], later)), true);
  assert.equal(current(model).count, 0);
  time(DISPLAY_FRESHNESS_MS);
  assert.equal(model.view().count, null);
  assert.equal(model.view().status, 'unknown');
  assert.equal(model.receive(snapshot(scope, 3, [], base)), false);
  assert.equal(model.view().status, 'error');
});

test('local elapsed expiry and stale display discard count rather than asserting expiry or a resolution', () => {
  const { model, scope, time } = fixture();
  model.receive(snapshot(scope, 1, [item({ expiresAt: later })]));
  const chosen = current(model).groups[0].rows[0].selection;
  time(999);
  assert.equal(model.select(chosen), chosen);
  time(1000);
  assert.equal(model.select(chosen), null);
  assert.equal(model.view().status, 'unknown');
  assert.equal(model.view().count, null);
  assert.equal(model.receive(snapshot(scope, 1, [item({ expiresAt: later })])), false);
  assert.equal(model.view().status, 'unknown');
  model.receive(snapshot(scope, 2, [item({ expiresAt: later })], later));
  assert.equal(current(model).count, 0);
  time(1000 + DISPLAY_FRESHNESS_MS);
  assert.equal(model.view().status, 'unknown');
});

test('duplicates do not renew freshness and removal at the same host instant cannot extend an old earliest expiry', () => {
  const { model, scope, time } = fixture();
  const items = [item({ expiresAt: later }), item({ itemId: 'longer' })];
  model.receive(snapshot(scope, 1, items));
  time(999);
  assert.equal(model.receive(snapshot(scope, 1, items)), false);
  assert.equal(model.receive(snapshot(scope, 2, [item({ itemId: 'longer' })])), true);
  time(1000);
  assert.equal(model.view().status, 'unknown');
  assert.equal(model.view().count, null);
});

test('disconnect retires challenge, clears former names/items, and cannot be undone by delayed events; reconnect requires new challenge', () => {
  const { model, scope } = fixture();
  model.receive(snapshot(scope));
  const prior = current(model).groups[0].rows[0].selection;
  model.unavailable(scope, 'offline');
  assert.equal(model.view().status, 'offline');
  assert.equal(model.view().count, null);
  assert.equal('groups' in model.view(), false);
  assert.equal('workspaceLabel' in model.view(), false);
  assert.equal(model.receive(snapshot(scope, 2, [], later)), false);
  assert.equal(model.select(prior), null);
  const fresh = model.begin(identity);
  assert.ok(fresh);
  assert.notEqual(fresh.challenge, scope.challenge);
  assert.equal(model.receive(snapshot(scope, 3, [], later)), false);
  assert.equal(model.view().status, 'loading');
  assert.equal(model.receive(snapshot(fresh, 1, [], later)), true);
  assert.equal(current(model).count, 0);
});

test('failed begin invalidates existing scope; workspace switches and separate mounts mint distinct view challenges', () => {
  const { model, scope } = fixture();
  model.receive(snapshot(scope));
  assert.equal(model.begin({ ...identity, viewerLabel: 'Unexpected\u202enote' }), null);
  assert.equal(model.view().status, 'error');
  assert.equal(model.receive(snapshot(scope)), false);
  const other = model.begin({ ...identity, workspaceId: 'workspace-b', authorizationRevision: 2 });
  assert.ok(other);
  assert.equal(model.view().status, 'loading');
  assert.equal(model.receive(snapshot(scope, 2)), false);
  const anotherMount = new NeedsYouModel(() => 0).begin(identity);
  assert.ok(anotherMount);
  assert.notEqual(anotherMount.challenge, scope.challenge);
  assert.notEqual(anotherMount.challenge, other.challenge);
});

test('length cap accepts exactly the bound, never presents truncated or incomplete total', () => {
  const { model, scope } = fixture();
  const items = Array.from({ length: MAX_PENDING }, (_, n) => item({ itemId: 'request-' + n }));
  assert.equal(model.receive(snapshot(scope, 1, items)), true);
  assert.equal(current(model).count, MAX_PENDING);
  assert.equal(model.receive(snapshot(scope, 2, [...items, item({ itemId: 'extra' })], later)), false);
  assert.equal(model.view().status, 'error');
  assert.equal(model.view().count, null);
  const fresh = model.begin(identity);
  assert.ok(fresh);
  assert.equal(model.receive({ ...snapshot(fresh), complete: false }), false);
  assert.equal(model.view().count, null);
});

test('ambiguous identities, inconsistent names, unexpected keys and invalid labels fail closed', () => {
  const badItems = [
    [item(), item()],
    [item(), item({ itemId: 'other', threadLabel: 'Different thread name' })],
    [item({ agentLabel: 'Name\nwith newline' })],
    [item({ threadLabel: '<script>' })],
    [item({ agentLabel: 'hidden\u202ename' })],
    [item({ agentLabel: 'bad\u2028line' })],
    [item({ agentLabel: 'a'.repeat(81) })],
    [item({ title: 'raw action title' })],
    [item({ rawPayload: 'synthetic body' })],
    [item({ itemVersion: 0 })],
    [item({ kind: 'extension' })],
    [item({ location: 'invented' })],
    [item({ requestedAt: '2026-02-30T12:00:00.000Z' })],
    [item({ requestedAt: later })],
    [item({ expiresAt: start })],
    Array(1)
  ];
  for (const items of badItems) {
    const { model, scope } = fixture();
    model.receive(snapshot(scope));
    assert.equal(model.receive(snapshot(scope, 2, items)), false);
    assert.equal(model.view().status, 'error');
    assert.equal(model.view().count, null);
    assert.equal(model.receive(snapshot(scope, 3, [])), false);
  }
});

test('projection accepts bounded international host-safe names and exact unicode opaque identity without exposing IDs as labels', () => {
  const { model, scope } = fixture();
  const items = [item({ threadId: '会話-1', itemId: 'طلب', threadLabel: 'Sales & Support · مشروع اختباري', agentLabel: '测试助手', kind: 'secret', location: 'unknown' })];
  assert.equal(model.receive(snapshot(scope, 1, items)), true);
  const row = current(model).groups[0].rows[0];
  assert.equal(row.agentLabel, '测试助手');
  assert.equal(row.kind, 'secret');
  assert.equal(row.selection.itemId, 'طلب');
  assert.deepEqual(current(model).groups.map(g => g.label), ['Sales & Support · مشروع اختباري']);
});

test('accessor and malformed envelope data fail closed without invoking normal property getter', () => {
  const { model, scope } = fixture();
  let calls = 0;
  const bad = item();
  Object.defineProperty(bad, 'agentLabel', { enumerable: true, get() { calls++; return 'Unexpected'; } });
  assert.equal(model.receive(snapshot(scope, 1, [bad])), false);
  assert.equal(calls, 0);
  assert.equal(model.view().status, 'error');
  const fresh = model.begin(identity);
  assert.ok(fresh);
  assert.equal(model.receive({ ...snapshot(fresh), secretValue: 'synthetic never-render' }), false);
  assert.equal(model.view().status, 'error');
});

test('invalid monotonic observation invalidates a current selection conservatively', () => {
  const { model, scope, time } = fixture();
  time(100);
  model.receive(snapshot(scope));
  const selected = current(model).groups[0].rows[0].selection;
  time(50);
  assert.equal(model.select(selected), null);
  assert.equal(model.view().status, 'error');
  assert.equal(model.view().count, null);
});


test('capture the envelope scope, revision and bounded array length once as data observations', () => {
  const { model, scope } = fixture();
  let scopeReads = 0, revisionReads = 0, lengthGets = 0, lengthDescriptors = 0;
  const items = new Proxy([item()], {
    get(target, key, receiver) {
      if (key === 'length') ++lengthGets;
      return Reflect.get(target, key, receiver);
    },
    getOwnPropertyDescriptor(target, key) {
      if (key === 'length') ++lengthDescriptors;
      return Reflect.getOwnPropertyDescriptor(target, key);
    }
  });
  const wrapped = new Proxy(snapshot(scope, 1, items), {
    getOwnPropertyDescriptor(target, key) {
      if (key === 'scope') ++scopeReads;
      if (key === 'revision') ++revisionReads;
      return Reflect.getOwnPropertyDescriptor(target, key);
    }
  });
  assert.equal(model.receive(wrapped), true);
  assert.deepEqual({ scopeReads, revisionReads, lengthGets, lengthDescriptors }, {
    scopeReads: 1, revisionReads: 1, lengthGets: 0, lengthDescriptors: 1
  });
  assert.equal(model.select(current(model).groups[0].rows[0].selection)?.snapshotRevision, 1);
});
