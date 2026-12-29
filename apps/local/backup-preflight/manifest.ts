import { createHash } from 'node:crypto';
import { TextDecoder } from 'node:util';

export const limits = Object.freeze({
  manifestBytes: 64 * 1024, entries: 128, objectBytes: 16 * 1024 * 1024, totalBytes: 64 * 1024 * 1024,
  chunkBytes: 256 * 1024, chunksPerObject: 16_384, totalChunks: 131_072,
});

const kinds = { profile: 'profiles', note: 'notes', conversation: 'conversations', artifact: 'artifacts' } as const;
export type Kind = keyof typeof kinds;
export type Metadata = Readonly<{ id: string; kind: Kind; name: string; version: 1; bytes: number; sha256: string }>;
export type Manifest = Readonly<{
  version: 1;
  sourceWorkspaceId: string;
  objects: readonly Metadata[];
}>;
const idPattern = /^[^\u0000-\u001f\u007f\uD800-\uDFFF]+(?![\s\S])/u;
const segment = /^(?:[a-zA-Z0-9]|[a-zA-Z0-9][a-zA-Z0-9._-]{0,94}[a-zA-Z0-9_-])(?![\s\S])/;
const deviceName = /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i;

export function object(raw: unknown, fields: readonly string[]): Record<string, unknown> {
  if (typeof raw !== 'object' || raw === null || (Object.getPrototypeOf(raw) !== Object.prototype &&
      Object.getPrototypeOf(raw) !== null)) throw new TypeError('invalid_metadata');
  if (Reflect.ownKeys(raw).length !== fields.length || !fields.every(k => Object.hasOwn(raw,k)))
    throw new TypeError('invalid_metadata');
  return raw as Record<string, unknown>;
}

export function id(raw: unknown): string {
  if (typeof raw !== 'string' || raw.length > 512 || !idPattern.test(raw) || Array.from(raw).length > 256)
    throw new TypeError('invalid_identity');
  return raw;
}

export function hash(raw: unknown): string {
  if (typeof raw !== 'string' || !/^[0-9a-f]{64}(?![\s\S])/.test(raw)) throw new TypeError('invalid_digest');
  return raw;
}

export function ordinal(raw: unknown): string {
  if (typeof raw !== 'string' || !/^(?:0|[1-9][0-9]{0,17})(?![\s\S])/.test(raw)) throw new TypeError('invalid_revision');
  return raw;
}

export function sha(data: string | Uint8Array): string {
  return createHash('sha256').update(data).digest('hex');
}

function portableName(raw: unknown, kind: Kind): string {
  if (typeof raw !== 'string' || raw.length > 240) throw new TypeError('invalid_relative_name');
  const parts = raw.split('/');
  if (parts.length < 2 || parts.length > 8 || parts[0] !== kinds[kind] ||
    parts.some(p => !segment.test(p) || deviceName.test(p))) throw new TypeError('invalid_relative_name');
  return raw;
}

export function metadata(input: unknown, max: number): Metadata {
  const row = object(input,['id','kind','name','version','bytes','sha256']);
  if (typeof row.kind !== 'string' || !Object.hasOwn(kinds,row.kind)) throw new TypeError('unsupported_category');
  const kind = row.kind as Kind;
  if (row.version !== 1) throw new TypeError('unsupported_object_version');
  if (typeof row.bytes !== 'number' || !Number.isSafeInteger(row.bytes) || row.bytes < 0 || row.bytes > max)
    throw new TypeError('object_capacity');
  return Object.freeze({ id: id(row.id), kind, name: portableName(row.name,kind), version: 1, bytes: row.bytes, sha256: hash(row.sha256) });
}

export function validatedObjects(raw: unknown, maxCount: number, maxBytes: number): readonly Metadata[] {
  if (!Array.isArray(raw) || raw.length > maxCount) throw new TypeError('entry_count');
  const rows = Array.from(raw,value => metadata(value,maxBytes));
  const ids = new Set<string>(), names = new Set<string>();
  for (const r of rows) {
    const name = r.name.toLowerCase();
    if (ids.has(r.id) || names.has(name)) throw new TypeError('duplicate_entry');
    ids.add(r.id); names.add(name);
  }
  for (const name of names) {
    for (let split = name.indexOf('/'); split !== -1; split = name.indexOf('/',split+1)) {
      if (names.has(name.slice(0,split))) throw new TypeError('overlapping_entry');
    }
  }
  return Object.freeze(rows);
}

export function readManifest(bytes: Uint8Array, expectedHash: string): Manifest {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength > limits.manifestBytes || !bytes.byteLength)
    throw new TypeError('manifest_capacity');
  const stable = Buffer.from(bytes);
  if (sha(stable) !== expectedHash) throw new Error('manifest_changed');
  let decoded: unknown;
  try {
    decoded = JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(stable));
  } catch {
    throw new TypeError('invalid_manifest');
  }
  const raw = object(decoded,['version','sourceWorkspaceId','objects']);
  if (raw.version !== 1) throw new TypeError('unsupported_manifest_version');
  const sourceWorkspaceId = id(raw.sourceWorkspaceId);
  const objects = validatedObjects(raw.objects,limits.entries,limits.objectBytes);
  const manifest = Object.freeze({ version: 1 as const, sourceWorkspaceId, objects });
  if (objects.reduce((sum,item)=>sum+item.bytes,0) > limits.totalBytes) throw new Error('backup_capacity');
  if (!Buffer.from(JSON.stringify(manifest)).equals(stable)) throw new Error('noncanonical_manifest');
  return manifest;
}
