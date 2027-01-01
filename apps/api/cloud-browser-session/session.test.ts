import assert from 'node:assert/strict';
import { test } from 'node:test';
import { evaluateBrowserSession, type Decision, type Scope } from './session.ts';

const scope: Scope = {workspaceId: 'fixture-workspace', agentId: 'fixture-agent', profileId: 'fixture-profile', sessionId: 'fixture-browser'};
const human = {role: 'human', principalId: 'fixture-user', connectionId: 'fixture-user-connection'} as const;
const agent = {role: 'agent', principalId: scope.agentId, connectionId: 'fixture-agent-connection'} as const;
const broker = {role: 'broker', principalId: 'fixture-broker', connectionId: 'fixture-broker-connection'} as const;
const owner = {principalId: human.principalId, connectionId: human.connectionId};
const initial = {scope, phase: 'agent', generation: 12n, owner: null, sampledAtMs: 2_000, validUntilMs: 3_000, expiresAtMs: 4_000} as const;
const auth = (operation: string, actor: typeof human | typeof agent | typeof broker = human, generation = 12n) =>
  ({scope, nowMs: 2_500, actor, operation, generation, revision: 'fixture-auth-revision', expiresAtMs: 3_500, evidence: null});
const cmd = (operation: string, generation = 12n, key: string | null = 'fixture-key') => ({scope, operation, generation, key});
const evidence = (kind: 'quiesced' | 'disconnected', generation = 13n) => ({kind, scope, generation, owner,
  ownerAuthorization: kind === 'quiesced' ? {revision: 'fixture-owner-auth', expiresAtMs: 2_800} : null});

function expectDenied(decision: Decision, reason = 'unavailable') {
  assert.deepEqual(decision, {kind: 'denied', reason});
}

function propose(decision: Decision): Extract<Decision, {kind: 'proposed'}> {
  if (decision.kind !== 'proposed') assert.fail(`Expected proposal, got ${decision.kind}`);
  return decision;
}

function takeover() {
  return propose(evaluateBrowserSession(initial, auth('take'), cmd('take'), null));
}

function confirmed() {
  const pending = {...initial, ...takeover().next};
  const correct = {...auth('confirm_take', broker, 13n), evidence: evidence('quiesced')};
  return {...pending, ...propose(evaluateBrowserSession(pending, correct, cmd('confirm_take', 13n), null)).next};
}

test('accepts only exact authorized opaque identity for every scope dimension', () => {
  const action = cmd('agent_input', 12n, null);
  const authorization = auth('agent_input', agent);
  assert.deepEqual(evaluateBrowserSession(initial, authorization, action, null), {kind: 'eligible', scope, operation: 'agent_input', generation: 12n, authorizationRevision: 'fixture-auth-revision', validUntilMs: 3_000});
  for (const field of Object.keys(scope) as Array<keyof Scope>) {
    const changed = {...scope, [field]: 'other-value'};
    expectDenied(evaluateBrowserSession(initial, authorization, {...action, scope: changed}, null));
    expectDenied(evaluateBrowserSession(initial, {...authorization, scope: changed}, action, null));
  }
  const exact = {...scope, profileId: '作業🦊'.repeat(64), sessionId: 'e\u0301'};
  const snapshot = {...initial, scope: exact};
  const verified = {...authorization, scope: exact};
  assert.equal(evaluateBrowserSession(snapshot, verified, {...action, scope: exact}, null).kind, 'eligible');
  expectDenied(evaluateBrowserSession(snapshot, verified, {...action, scope: {...exact, sessionId: 'é'}}, null));
  for (const profileId of ['a'.repeat(257), '\u0000', '\u007f', '\ud800']) {
    expectDenied(evaluateBrowserSession(initial, authorization, {...action, scope: {...scope, profileId}}, null), 'invalid');
  }
  expectDenied(evaluateBrowserSession(initial, auth('agent_observe', agent), action, null));
  expectDenied(evaluateBrowserSession(initial, auth('agent_input', human), action, null));
  expectDenied(evaluateBrowserSession(initial, auth('take', agent), cmd('take'), null));
  expectDenied(evaluateBrowserSession(initial, {...authorization, actor: {...agent, principalId: 'other-agent'}}, action, null));
});

test('take fences both streams while broker must prove exact quiescence before human control', () => {
  const first = takeover();
  assert.deepEqual(first.next, {phase: 'draining', owner, generation: 13n});
  assert.equal(first.authorizationRevision, 'fixture-auth-revision');
  assert.equal(first.validUntilMs, 3_000);
  const pending = {...initial, ...first.next};
  expectDenied(evaluateBrowserSession(pending, auth('agent_input', agent, 13n), cmd('agent_input', 12n, null), null), 'stale');
  for (const op of ['agent_input', 'agent_observe']) {
    expectDenied(evaluateBrowserSession(pending, auth(op, agent, 13n), cmd(op, 13n, null), null));
  }
  expectDenied(evaluateBrowserSession(pending, auth('human_input', human, 13n), cmd('human_input', 13n, null), null));
  expectDenied(evaluateBrowserSession(pending, auth('take', human, 13n), cmd('take', 13n, 'second-take'), null));
  const ack = auth('confirm_take', broker, 13n);
  for (const proof of [null, evidence('quiesced', 12n), evidence('disconnected'),
    {...evidence('quiesced'), owner: {...owner, connectionId: 'other-connection'}},
    {...evidence('quiesced'), scope: {...scope, profileId: 'other-profile'}},
    {...evidence('quiesced'), ownerAuthorization: null},
    {...evidence('quiesced'), ownerAuthorization: {revision: 'expired-owner-auth', expiresAtMs: ack.nowMs}}]) {
    expectDenied(evaluateBrowserSession(pending, {...ack, evidence: proof}, cmd('confirm_take', 13n), null));
  }
  expectDenied(evaluateBrowserSession(pending, {...ack, actor: human, evidence: evidence('quiesced')}, cmd('confirm_take', 13n), null));
  const next = propose(evaluateBrowserSession(pending, {...ack, evidence: evidence('quiesced')}, cmd('confirm_take', 13n), null));
  assert.equal(next.ownerAuthorizationRevision, 'fixture-owner-auth');
  assert.equal(next.validUntilMs, 2_800);
  const controlled = confirmed();
  assert.deepEqual(evaluateBrowserSession(controlled, auth('human_input', human, 13n), cmd('human_input', 13n, null), null),
    {kind: 'eligible', scope, operation: 'human_input', generation: 13n, authorizationRevision: 'fixture-auth-revision', validUntilMs: 3_000});
  expectDenied(evaluateBrowserSession(controlled, auth('agent_observe', agent, 13n), cmd('agent_observe', 13n, null), null));
  expectDenied(evaluateBrowserSession(controlled, {...auth('human_input', human, 13n), actor: {...human, connectionId: 'second-connection'}},
    cmd('human_input', 13n, null), null));
});

test('disconnect invalidates an outstanding takeover, and only the owner can deliberately release a locked session', () => {
  const pending = {...initial, ...takeover().next};
  const dc = {...auth('disconnect', broker, 13n), evidence: evidence('disconnected')};
  const oldConnection = {...dc.evidence, owner: {...owner, connectionId: 'unrelated-connection'}};
  expectDenied(evaluateBrowserSession(pending, {...dc, evidence: oldConnection}, cmd('disconnect', 13n), null));
  for (const start of [pending, confirmed()]) {
    const locked = {...start, ...propose(evaluateBrowserSession(start, dc, cmd('disconnect', 13n), null)).next};
    assert.deepEqual({phase: locked.phase, generation: locked.generation, owner: locked.owner},
      {phase: 'locked', generation: 14n, owner});
    expectDenied(evaluateBrowserSession(locked, {...auth('confirm_take', broker, 14n), evidence: evidence('quiesced')},
      cmd('confirm_take', 13n), null), 'stale');
    expectDenied(evaluateBrowserSession(locked, auth('agent_input', agent, 14n), cmd('agent_input', 14n, null), null));
    expectDenied(evaluateBrowserSession(locked, auth('human_input', human, 14n), cmd('human_input', 14n, null), null));
    expectDenied(evaluateBrowserSession(locked, auth('release', human, 14n), cmd('release', 14n), null));
    const releasedBy = {...human, connectionId: 'fresh-human-connection'};
    const release = {...auth('release', human, 14n), actor: releasedBy, evidence: evidence('quiesced', 14n)};
    expectDenied(evaluateBrowserSession(locked, {...release, actor: {...releasedBy, principalId: 'different-human'}}, cmd('release', 14n), null));
    const next = propose(evaluateBrowserSession(locked, release, cmd('release', 14n), null)).next;
    assert.deepEqual(next, {phase: 'agent', owner: null, generation: 15n});
    assert.equal(evaluateBrowserSession({...locked, ...next}, auth('agent_input', agent, 15n), cmd('agent_input', 15n, null), null).kind,
      'eligible');
  }
});

test('revoked and unknown observations cannot resume control or accept a pending confirmation', () => {
  const pending = {...initial, ...takeover().next};
  for (const op of ['revoke', 'mark_unknown']) {
    const transition = propose(evaluateBrowserSession(pending, auth(op, broker, 13n), cmd(op, 13n), null));
    const fenced = {...pending, ...transition.next};
    assert.equal(fenced.generation, 14n);
    assert.equal(fenced.phase, op === 'revoke' ? 'revoked' : 'unknown');
    expectDenied(evaluateBrowserSession(fenced, auth('agent_observe', agent, 14n), cmd('agent_observe', 14n, null), null));
    expectDenied(evaluateBrowserSession(fenced, {...auth('confirm_take', broker, 14n), evidence: evidence('quiesced')},
      cmd('confirm_take', 13n), null), 'stale');
    expectDenied(evaluateBrowserSession(fenced, {...auth('release', human, 14n), evidence: evidence('quiesced', 14n)},
      cmd('release', 14n), null));
  }
  expectDenied(evaluateBrowserSession(initial, auth('revoke', human), cmd('revoke'), null));
});

test('exact historical replay needs fresh authorization and cannot grant or propose a new transition', () => {
  const {next, receipt} = takeover();
  const controlled = confirmed();
  const access = auth('take', human, 13n);
  const request = cmd('take');
  assert.deepEqual(evaluateBrowserSession(controlled, access, request, receipt), {kind: 'replay', phase: next.phase, generation: 13n});
  expectDenied(evaluateBrowserSession(controlled, access, cmd('take', 13n), receipt), 'key_reused');
  expectDenied(evaluateBrowserSession(controlled, auth('release', human, 13n), cmd('release'), receipt), 'key_reused');
  expectDenied(evaluateBrowserSession(controlled, access, request, {...receipt, generation: 14n, expectedGeneration: 13n}));
  expectDenied(evaluateBrowserSession(controlled, access, request, {...receipt, phase: 'human'}), 'invalid');
  expectDenied(evaluateBrowserSession(controlled, {...access, expiresAtMs: access.nowMs}, request, receipt));
  const reconnected = {...access, actor: {...human, connectionId: 'other-connection'}};
  assert.deepEqual(evaluateBrowserSession(controlled, reconnected, request, receipt), {kind: 'replay', phase: next.phase, generation: 13n});
  expectDenied(evaluateBrowserSession(controlled, reconnected, cmd('take', 13n), receipt), 'key_reused');
  expectDenied(evaluateBrowserSession(controlled, {...reconnected, operation: 'human_input'}, cmd('human_input', 13n, null), null));
  expectDenied(evaluateBrowserSession(controlled, {...access, actor: {...human, principalId: 'other-actor'}}, request, receipt));
  expectDenied(evaluateBrowserSession(controlled, access, {...request, scope: {...scope, workspaceId: 'other-tenant'}}, receipt));
  expectDenied(evaluateBrowserSession(initial, auth('take'), request, undefined), 'invalid');
});

test('freshness and expiration intervals are exclusive; opaque state cannot wrap a generation', () => {
  const input = cmd('agent_input', 12n, null);
  const access = auth('agent_input', agent);
  for (const sample of [{sampledAtMs: 2_501}, {validUntilMs: 2_500}, {expiresAtMs: 2_500}, {validUntilMs: 32_001}]) {
    expectDenied(evaluateBrowserSession({...initial, ...sample}, access, input, null));
  }
  assert.equal(evaluateBrowserSession({...initial, validUntilMs: 32_000}, access, input, null).kind, 'eligible');
  const sessionFirst = evaluateBrowserSession({...initial, expiresAtMs: 2_700}, access, input, null);
  const authorizationFirst = evaluateBrowserSession(initial, {...access, expiresAtMs: 2_600, revision: 'new-auth-revision'}, input, null);
  assert.equal(sessionFirst.kind === 'eligible' && sessionFirst.validUntilMs, 2_700);
  assert.equal(authorizationFirst.kind === 'eligible' && authorizationFirst.validUntilMs, 2_600);
  assert.equal(authorizationFirst.kind === 'eligible' && authorizationFirst.authorizationRevision, 'new-auth-revision');
  expectDenied(evaluateBrowserSession(initial, {...access, nowMs: 2_600, expiresAtMs: 2_600}, input, null));
  expectDenied(evaluateBrowserSession(initial, {...access, generation: 11n}, input, null));
  for (const nowMs of [NaN, Infinity, 2_500.25, -1, Number.MAX_SAFE_INTEGER + 1]) {
    expectDenied(evaluateBrowserSession(initial, {...access, nowMs}, input, null), 'invalid');
  }
  const max = 999999999999999999n;
  expectDenied(evaluateBrowserSession({...initial, generation: max}, auth('agent_input', agent, max), cmd('agent_input', max, null), null), 'exhausted');
  expectDenied(evaluateBrowserSession({...initial, generation: max - 1n}, auth('take', human, max - 1n), cmd('take', max - 1n), null), 'exhausted');
  const revoke = propose(evaluateBrowserSession({...initial, generation: max - 1n}, auth('revoke', broker, max - 1n), cmd('revoke', max - 1n), null));
  assert.deepEqual(revoke.next, {phase: 'revoked', owner: null, generation: max});
  expectDenied(evaluateBrowserSession({...initial, generation: max + 1n}, access, input, null), 'invalid');
});

test('accepts one detached own-data observation without reading getters or mutating source data', () => {
  let calls = 0;
  const command = {...cmd('take'), get key() { calls++; return 'fixture-key'; }};
  expectDenied(evaluateBrowserSession(initial, auth('take'), command, null), 'invalid');
  expectDenied(evaluateBrowserSession(new Proxy(initial, { ownKeys() { calls++; return []; }}), auth('take'), cmd('take'), null), 'invalid');
  expectDenied(evaluateBrowserSession(initial, auth('take'), {...cmd('take'), payload: 'not-supported'}, null), 'invalid');
  expectDenied(evaluateBrowserSession({...initial, owner}, auth('take'), cmd('take'), null), 'invalid');
  expectDenied(evaluateBrowserSession({...initial, phase: 'human'}, auth('take'), cmd('take'), null), 'invalid');
  assert.equal(calls, 0);
  const mutable = {...initial, scope: {...scope}};
  const proposed = propose(evaluateBrowserSession(mutable, auth('take'), cmd('take'), null));
  mutable.scope.workspaceId = 'mutated-after-observation';
  assert.equal(proposed.expected.scope.workspaceId, scope.workspaceId);
  assert.equal(proposed.receipt.scope.workspaceId, scope.workspaceId);
  assert.ok(Object.isFrozen(proposed.next.owner));
  assert.ok(Object.isFrozen(proposed.receipt.scope));
});

test('only the current controlling actor can use a stream in each phase',()=>{
  const replacement={...human,connectionId:'fixture-replacement'};
  for(const phase of ['agent','draining','human','locked','unknown','revoked']){
    const observation={...initial,phase,owner:['draining','human','locked'].includes(phase)?owner:null};
    for(const actor of [human,replacement,agent,broker]){
      for(const operation of ['agent_input','agent_observe','human_input']){
        const authority={...auth(operation),actor};
        const allowed=operation==='human_input'?phase==='human'&&actor===human:phase==='agent'&&actor===agent;
        for(const generation of [11n,12n,13n]){
          const result=evaluateBrowserSession(observation,authority,cmd(operation,generation,null),null);
          assert.equal(result.kind,allowed&&generation===12n?'eligible':'denied',
            [phase,actor.connectionId,operation,generation].join(' '));
        }
      }
    }
  }
});
