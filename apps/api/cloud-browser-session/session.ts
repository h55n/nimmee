import { types } from 'node:util';
import { id } from '../../../packages/contracts/v1/codec.ts';

export type Scope = Readonly<{
  workspaceId: string;
  agentId: string;
  profileId: string;
  sessionId: string;
}>;

type Holder = Readonly<{ principalId: string; connectionId: string }>;
type Actor = Holder & Readonly<{ role: 'human' | 'agent' | 'broker' }>;
type Phase = 'agent' | 'draining' | 'human' | 'locked' | 'unknown' | 'revoked';
type State = Readonly<{ phase: Phase; generation: bigint; owner: Holder | null }>;
type Observation = State & Readonly<{
  scope: Scope;
  sampledAtMs: number;
  validUntilMs: number;
  expiresAtMs: number;
}>;

type Action = 'agent_input' | 'agent_observe' | 'human_input';
type Mutation = 'take' | 'confirm_take' | 'disconnect' | 'release' | 'mark_unknown' | 'revoke';
type Operation = Action | Mutation;
type Command = Readonly<{ scope: Scope; generation: bigint }> &
  (Readonly<{ operation: Action; key: null }> | Readonly<{ operation: Mutation; key: string }>);
type MutationReceipt = Readonly<{
  scope: Scope;
  principalId: string;
  role: Actor['role'];
  key: string;
  operation: Mutation;
  expectedGeneration: bigint;
  generation: bigint;
  phase: Phase;
}>;
type Evidence = Readonly<{
  kind: 'quiesced' | 'disconnected';
  scope: Scope;
  generation: bigint;
  owner: Holder;
  ownerAuthorization: Readonly<{ revision: string; expiresAtMs: number }> | null;
}> | null;
type Authority = Readonly<{
  nowMs: number;
  scope: Scope;
  actor: Actor;
  operation: Operation;
  generation: bigint;
  revision: string;
  expiresAtMs: number;
  evidence: Evidence;
}>;

export type Decision =
  | Readonly<{ kind: 'denied'; reason: 'invalid' | 'unavailable' | 'stale' | 'key_reused' | 'exhausted' }>
  | Readonly<{ kind: 'eligible'; scope: Scope; operation: Action; generation: bigint; authorizationRevision: string; validUntilMs: number }>
  | Readonly<{ kind: 'replay'; phase: Phase; generation: bigint }>
  | Readonly<{
    kind: 'proposed'; expected: Observation; authorizationRevision: string; ownerAuthorizationRevision: string | null; validUntilMs: number;
    next: State; receipt: MutationReceipt;
  }>;

const MAX_GENERATION = 999999999999999999n;
const MAX_INSTANT_MS = 253402300799999;
const OBSERVATION_MS = 30_000;
const outcome = {take: 'draining', confirm_take: 'human', disconnect: 'locked', release: 'agent',
  mark_unknown: 'unknown', revoke: 'revoked'} as const satisfies Record<Mutation, Phase>;
const denied = (reason: Extract<Decision, {kind: 'denied'}>['reason']): Decision => Object.freeze({kind: 'denied', reason});

function record<K extends string>(raw: unknown, ...keys: K[]): Record<K, unknown> {
  if (typeof raw !== 'object' || raw === null || types.isProxy(raw)) throw new TypeError();
  const proto: unknown = Object.getPrototypeOf(raw);
  if (proto !== null && proto !== Object.prototype) throw new TypeError();
  if (Reflect.ownKeys(raw).length !== keys.length) throw new TypeError();
  const values = Object.create(null) as Record<K, unknown>;
  for (const key of keys) {
    const property = Object.getOwnPropertyDescriptor(raw, key);
    if (!property || !Object.hasOwn(property, 'value')) throw new TypeError();
    values[key] = property.value;
  }
  return values;
}

function choice<const T extends string>(value: unknown, ...choices: T[]): T {
  for (const item of choices) if (item === value) return item;
  throw new TypeError();
}

function operation(value: unknown): Operation {
  return choice(value, 'agent_input', 'agent_observe', 'human_input', 'take', 'confirm_take',
    'disconnect', 'release', 'mark_unknown', 'revoke');
}

function phase(value: unknown): Phase {
  return choice(value, 'agent', 'draining', 'human', 'locked', 'unknown', 'revoked');
}

function generation(value: unknown): bigint {
  if (typeof value !== 'bigint' || value < 0n || value > MAX_GENERATION) throw new TypeError();
  return value;
}

function instant(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || value > MAX_INSTANT_MS) throw new TypeError();
  return value;
}

function readScope(raw: unknown): Scope {
  const {workspaceId, agentId, profileId, sessionId} = record(raw, 'workspaceId', 'agentId', 'profileId', 'sessionId');
  return Object.freeze({workspaceId: id.read(workspaceId), agentId: id.read(agentId),
    profileId: id.read(profileId), sessionId: id.read(sessionId)});
}

function sameScope(a: Scope, b: Scope): boolean {
  return a.workspaceId === b.workspaceId && a.agentId === b.agentId && a.profileId === b.profileId && a.sessionId === b.sessionId;
}

function readHolder(raw: unknown): Holder {
  const {principalId, connectionId} = record(raw, 'principalId', 'connectionId');
  return Object.freeze({principalId: id.read(principalId), connectionId: id.read(connectionId)});
}

function sameHolder(a: Holder, b: Holder): boolean {
  return a.principalId === b.principalId && a.connectionId === b.connectionId;
}

function readObservation(raw: unknown): Observation {
  const f = record(raw, 'scope', 'phase', 'generation', 'owner', 'sampledAtMs', 'validUntilMs', 'expiresAtMs');
  const observed = phase(f.phase);
  const owns = observed === 'draining' || observed === 'human' || observed === 'locked';
  if (owns === (f.owner === null)) throw new TypeError();
  return Object.freeze({scope: readScope(f.scope), phase: observed, generation: generation(f.generation),
    owner: owns ? readHolder(f.owner) : null, sampledAtMs: instant(f.sampledAtMs),
    validUntilMs: instant(f.validUntilMs), expiresAtMs: instant(f.expiresAtMs)});
}

function readAuthority(raw: unknown): Authority {
  const f = record(raw, 'nowMs', 'scope', 'actor', 'operation', 'generation', 'revision', 'expiresAtMs', 'evidence');
  const actor = record(f.actor, 'role', 'principalId', 'connectionId');
  let evidence: Evidence = null;
  if (f.evidence !== null) {
    const e = record(f.evidence, 'kind', 'scope', 'generation', 'owner', 'ownerAuthorization');
    const kind = choice(e.kind, 'quiesced', 'disconnected');
    if (kind === 'disconnected' && e.ownerAuthorization !== null) throw new TypeError();
    const grant = e.ownerAuthorization === null ? null : record(e.ownerAuthorization, 'revision', 'expiresAtMs');
    evidence = Object.freeze({kind, scope: readScope(e.scope), generation: generation(e.generation), owner: readHolder(e.owner),
      ownerAuthorization: grant === null ? null : Object.freeze({revision: id.read(grant.revision), expiresAtMs: instant(grant.expiresAtMs)})});
  }
  return Object.freeze({nowMs: instant(f.nowMs), scope: readScope(f.scope), operation: operation(f.operation),
    generation: generation(f.generation), revision: id.read(f.revision), expiresAtMs: instant(f.expiresAtMs), evidence,
    actor: Object.freeze({role: choice(actor.role, 'human', 'agent', 'broker'),
      principalId: id.read(actor.principalId), connectionId: id.read(actor.connectionId)})});
}

function readCommand(raw: unknown): Command {
  const f = record(raw, 'scope', 'generation', 'operation', 'key');
  const op = operation(f.operation);
  const common = {scope: readScope(f.scope), generation: generation(f.generation)};
  if (op === 'agent_input' || op === 'agent_observe' || op === 'human_input') {
    if (f.key !== null) throw new TypeError();
    return {...common, operation: op, key: null};
  }
  return {...common, operation: op, key: id.read(f.key)};
}

function readReceipt(raw: unknown): MutationReceipt | null {
  if (raw === null) return null;
  const f = record(raw, 'scope', 'principalId', 'role', 'key', 'operation', 'expectedGeneration', 'generation', 'phase');
  const op = choice(f.operation, 'take', 'confirm_take', 'disconnect', 'release', 'mark_unknown', 'revoke');
  const expected = generation(f.expectedGeneration);
  const result = generation(f.generation);
  if (phase(f.phase) !== outcome[op] || result !== expected + (op === 'confirm_take' ? 0n : 1n)) throw new TypeError();
  return {scope: readScope(f.scope), principalId: id.read(f.principalId), role: choice(f.role, 'human', 'agent', 'broker'), key: id.read(f.key), operation: op,
    expectedGeneration: expected, generation: result, phase: outcome[op]};
}

function roleAllows(op: Operation, actor: Actor, scope: Scope): boolean {
  if (op === 'agent_input' || op === 'agent_observe') return actor.role === 'agent' && actor.principalId === scope.agentId;
  if (op === 'take' || op === 'release' || op === 'human_input') return actor.role === 'human';
  return actor.role === 'broker';
}

export function evaluateBrowserSession(rawObservation: unknown, rawAuthority: unknown, rawCommand: unknown, rawPrior: unknown): Decision {
  try {
    const current = readObservation(rawObservation);
    const authority = readAuthority(rawAuthority);
    const command = readCommand(rawCommand);
    const {actor, nowMs, evidence} = authority;
    const validUntilMs = Math.min(authority.expiresAtMs, current.expiresAtMs, current.validUntilMs);
    if (!sameScope(current.scope, authority.scope) || !sameScope(current.scope, command.scope) ||
        command.operation !== authority.operation || authority.generation !== current.generation || !roleAllows(command.operation, actor, current.scope) ||
        nowMs >= validUntilMs ||
        nowMs < current.sampledAtMs || current.validUntilMs - current.sampledAtMs > OBSERVATION_MS) return denied('unavailable');

    const prior = readReceipt(rawPrior);
    if (prior !== null) {
      if (command.key !== prior.key || actor.role !== prior.role || actor.principalId !== prior.principalId ||
          !sameScope(current.scope, prior.scope) || prior.generation > current.generation) return denied('unavailable');
      if (command.operation !== prior.operation || command.generation !== prior.expectedGeneration) return denied('key_reused');
      return Object.freeze({kind: 'replay', phase: prior.phase, generation: prior.generation});
    }
    if (command.generation !== current.generation) return denied('stale');
    if (current.generation === MAX_GENERATION) return denied('exhausted');
    if (current.phase === 'revoked' || (current.phase === 'unknown' && command.operation !== 'revoke')) return denied('unavailable');

    const exactOwner = current.owner !== null && sameHolder(actor, current.owner);
    const matchedEvidence = evidence !== null && current.owner !== null && sameScope(evidence.scope, current.scope) &&
      evidence.generation === current.generation && sameHolder(evidence.owner, current.owner);
    const acknowledged = matchedEvidence && evidence.kind === 'quiesced';
    if (command.key === null) {
      if (command.operation === 'human_input' ? current.phase !== 'human' || !exactOwner : current.phase !== 'agent') {
        return denied('unavailable');
      }
      return Object.freeze({kind: 'eligible', scope: current.scope, operation: command.operation, generation: current.generation,
        authorizationRevision: authority.revision, validUntilMs});
    }

    let owner: Holder | null = current.owner;
    let ownerAuthorizationRevision: string | null = null;
    let commitUntilMs = validUntilMs;
    const nextPhase = outcome[command.operation];
    const increment = command.operation !== 'confirm_take';
    switch (command.operation) {
      case 'take':
        if (current.phase !== 'agent') return denied('unavailable');
        owner = Object.freeze({principalId: actor.principalId, connectionId: actor.connectionId});
        break;
      case 'confirm_take': {
        if (current.phase !== 'draining' || !acknowledged) return denied('unavailable');
        const grant = evidence.ownerAuthorization;
        if (grant === null || nowMs >= grant.expiresAtMs) return denied('unavailable');
        ownerAuthorizationRevision = grant.revision;
        commitUntilMs = Math.min(validUntilMs, grant.expiresAtMs);
        break;
      }
      case 'disconnect':
        if ((current.phase !== 'draining' && current.phase !== 'human') || !matchedEvidence || evidence.kind !== 'disconnected') return denied('unavailable');
        break;
      case 'release':
        if (((current.phase !== 'human' || !exactOwner) &&
             (current.phase !== 'locked' || owner?.principalId !== actor.principalId)) || !acknowledged) return denied('unavailable');
        owner = null;
        break;
      case 'mark_unknown':
        owner = null;
        break;
      case 'revoke':
        owner = null;
        break;
    }
    const nextGeneration = current.generation + (increment ? 1n : 0n);
    if (nextGeneration === MAX_GENERATION && (nextPhase === 'agent' || nextPhase === 'draining' || nextPhase === 'human')) {
      return denied('exhausted');
    }
    const next = Object.freeze({phase: nextPhase, owner, generation: nextGeneration});
    const receipt = Object.freeze({scope: current.scope, principalId: actor.principalId, role: actor.role,
      key: command.key, operation: command.operation, expectedGeneration: current.generation,
      generation: next.generation, phase: next.phase});
    return Object.freeze({kind: 'proposed', expected: current, authorizationRevision: authority.revision, ownerAuthorizationRevision, validUntilMs: commitUntilMs, next, receipt});
  } catch {
    return denied('invalid');
  }
}
