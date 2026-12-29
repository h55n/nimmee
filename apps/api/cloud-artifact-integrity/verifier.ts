import {createHash, type Hash} from 'node:crypto';
import {types} from 'node:util';
import {id, hash} from '../../../packages/contracts/v1/codec.ts';

const MAX_BYTES = 1_048_576;
const MAX_CHUNK = 65_536;
const MAX_CHUNKS = 4096;
const MAX_TIME = 253402300799999;
const MAX_AGE = 30_000;
export type Scope = Readonly<{workspaceId: string; ownerId: string; agentId: string; runId: string; artifactId: string;
  revision: string; objectVersion: string}>;
type Declaration = Readonly<{scope: Scope; length: number; digest: string}>;
type Observation = Readonly<{scope: Scope; length: number; digest: string; authorizationRevision: string;
  operation: 'verify_start' | 'verify_chunk' | 'verify_final'; sampledAtMs: number; nowMs: number; expiresAtMs: number}>;
type Failure = 'invalid' | 'unavailable' | 'overflow' | 'mismatch' | 'interrupted' | 'cancelled' | 'closed';
export type IntegrityResult = Readonly<{kind: Failure}> | Readonly<{kind: 'integrity'; scope: Scope; length: number;
  digest: string; authorizationRevision: string; expiresAtMs: number; observedAtMs: number}>;
const failed = (kind: Failure) => Object.freeze({kind});
const bad = (): never => { throw Error('invalid'); };

function record<K extends string>(raw: unknown, ...keys: K[]): Record<K, unknown> {
  if (raw === null || typeof raw !== 'object' || types.isProxy(raw) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(raw)) || Reflect.ownKeys(raw).length !== keys.length) return bad();
  const result = Object.create(null) as Record<K, unknown>;
  for (const key of keys) {
    const descriptor = Object.getOwnPropertyDescriptor(raw, key);
    if (!descriptor || !Object.hasOwn(descriptor, 'value')) return bad();
    result[key] = descriptor.value;
  }
  return result;
}
const scopeKeys = ['workspaceId', 'ownerId', 'agentId', 'runId', 'artifactId', 'revision', 'objectVersion'] as const;
function readScope(raw: unknown): Scope {
  const fields = record(raw, ...scopeKeys);
  return Object.freeze({workspaceId: id.read(fields.workspaceId), ownerId: id.read(fields.ownerId), agentId: id.read(fields.agentId),
    runId: id.read(fields.runId), artifactId: id.read(fields.artifactId), revision: id.read(fields.revision),
    objectVersion: id.read(fields.objectVersion)});
}
const sameScope = (a: Scope, b: Scope) => scopeKeys.every(key => a[key] === b[key]);
function integer(value: unknown, max: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || value > max || Object.is(value, -0)) return bad();
  return value;
}
function declaration(raw: unknown): Declaration {
  const f = record(raw, 'scope', 'length', 'digest');
  return Object.freeze({scope: readScope(f.scope), length: integer(f.length, MAX_BYTES), digest: hash.read(f.digest)});
}
function observation(raw: unknown): Observation {
  const f = record(raw, 'scope', 'length', 'digest', 'authorizationRevision', 'operation', 'sampledAtMs', 'nowMs', 'expiresAtMs');
  if (f.operation !== 'verify_start' && f.operation !== 'verify_chunk' && f.operation !== 'verify_final') return bad();
  return Object.freeze({scope: readScope(f.scope), length: integer(f.length, MAX_BYTES), digest: hash.read(f.digest),
    authorizationRevision: id.read(f.authorizationRevision), operation: f.operation, sampledAtMs: integer(f.sampledAtMs, MAX_TIME),
    nowMs: integer(f.nowMs, MAX_TIME), expiresAtMs: integer(f.expiresAtMs, MAX_TIME)});
}
const sameDeclaration = (a: Declaration, b: Observation) => sameScope(a.scope, b.scope) && a.length === b.length && a.digest === b.digest;
const fresh = (a: Observation) => a.sampledAtMs <= a.nowMs && a.nowMs - a.sampledAtMs < MAX_AGE && a.nowMs < a.expiresAtMs;
const proto = Object.getPrototypeOf(Uint8Array.prototype) as object;
const bufferOf = Object.getOwnPropertyDescriptor(proto, 'buffer')!.get!;
const offsetOf = Object.getOwnPropertyDescriptor(proto, 'byteOffset')!.get!;
const lengthOf = Object.getOwnPropertyDescriptor(proto, 'byteLength')!.get!;

export function createArtifactVerifier(rawDeclaration: unknown, rawInitial: unknown) {
  let declared: Declaration | null = null;
  let initial: Observation | null = null;
  let hasher: Hash | null = null;
  let failure: Readonly<{kind: Failure}> | null = null;
  let completed = false;
  let bytes = 0, chunks = 0, lastNow = 0, lastSample = 0, expiry = 0;
  function abort(kind: Failure) {
    failure = failed(kind);
    hasher = null;
    return failure;
  }
  try {
    declared = declaration(rawDeclaration); initial = observation(rawInitial);
    if (initial.operation !== 'verify_start' || !sameDeclaration(declared, initial) || !fresh(initial)) abort('unavailable');
    else {
      hasher = createHash('sha256');
      lastNow = initial.nowMs; lastSample = initial.sampledAtMs; expiry = initial.expiresAtMs;
    }
  } catch { abort('invalid'); }
  function check(raw: unknown, final: boolean): Observation | null {
    const a = observation(raw);
    if (a.operation !== (final ? 'verify_final' : 'verify_chunk') || !declared || !initial || !sameDeclaration(declared, a) || a.authorizationRevision !== initial.authorizationRevision ||
        !fresh(a) || a.nowMs < lastNow || a.sampledAtMs < lastSample || final && a.sampledAtMs < lastNow ||
        a.nowMs >= Math.min(expiry, a.expiresAtMs)) {
      abort('unavailable'); return null;
    }
    lastNow = a.nowMs; lastSample = a.sampledAtMs; expiry = Math.min(expiry, a.expiresAtMs);
    return a;
  }
  function terminal(): Readonly<{kind: Failure}> | null { return completed ? failed('closed') : failure; }
  return Object.freeze({
    push(rawChunk: unknown, rawAuthority: unknown): boolean {
      if (terminal()) return false;
      let detached: Uint8Array | null = null;
      try {
        if (!check(rawAuthority, false)) return false;
        if (!declared || !hasher || !types.isUint8Array(rawChunk)) { abort('invalid'); return false; }
        const buffer: ArrayBuffer = bufferOf.call(rawChunk);
        const length: number = lengthOf.call(rawChunk);
        if (types.isSharedArrayBuffer(buffer) || length === 0) { abort('invalid'); return false; }
        if (length > MAX_CHUNK || length > declared.length - bytes || chunks >= MAX_CHUNKS) { abort('overflow'); return false; }
        detached = new Uint8Array(new Uint8Array(buffer, offsetOf.call(rawChunk), length));
        hasher.update(detached); bytes += length; chunks++;
        return true;
      } catch { abort('invalid'); return false; }
      finally { detached?.fill(0); }
    },
    finish(cleanEof: unknown, rawFinal: unknown): IntegrityResult {
      const prior = terminal(); if (prior) return prior;
      if (cleanEof !== true) return abort(cleanEof === false ? 'interrupted' : 'invalid');
      try {
        const a = check(rawFinal, true);
        if (!a || !declared || !hasher) return failure ?? abort('invalid');
        if (bytes !== declared.length || hasher.digest('hex') !== declared.digest) return abort('mismatch');
        hasher = null; completed = true;
        return Object.freeze({kind: 'integrity', scope: declared.scope, length: bytes, digest: declared.digest,
          authorizationRevision: a.authorizationRevision, expiresAtMs: Math.min(expiry, a.sampledAtMs + MAX_AGE), observedAtMs: a.sampledAtMs});
      } catch { return abort('invalid'); }
    },
    cancel(): IntegrityResult { return terminal() ?? abort('cancelled'); },
    interrupt(): IntegrityResult { return terminal() ?? abort('interrupted'); },
  });
}
