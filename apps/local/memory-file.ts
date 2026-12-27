import { createHash } from 'node:crypto';
import type { BigIntStats } from 'node:fs';
import type { FileHandle } from 'node:fs/promises';

export const MAX_NOTE_BYTES = 1_048_576;

export type MemoryPreviewFailure =
  | 'invalid-limit' | 'too-large' | 'not-regular' | 'changed'
  | 'invalid-utf8' | 'invalid-revision' | 'invalid-text' | 'read-failed';

export class MemoryPreviewError extends Error {
  readonly code: MemoryPreviewFailure;
  constructor(code: MemoryPreviewFailure) {
    super('Memory note preview failed: ' + code);
    this.name = 'MemoryPreviewError';
    this.code = code;
  }
}

export interface MemoryRevision {
  readonly contentSha256: string;
  readonly bytes: number;
  readonly text: string;
}

export interface MemoryEditPreview {
  readonly kind: 'unchanged' | 'ready' | 'conflict';
  readonly current: MemoryRevision;
  readonly proposed: MemoryRevision;
}

// This limit is independent of the caller's lower product/host limit.
function assertLimit(maxBytes: number): void {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > MAX_NOTE_BYTES) {
    throw new MemoryPreviewError('invalid-limit');
  }
}

function revision(buf: Buffer): MemoryRevision {
  let text: string;
  try {
    // Preserve BOM and line endings; the digest identifies the exact bytes.
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buf);
  } catch {
    throw new MemoryPreviewError('invalid-utf8');
  }
  return Object.freeze({
    bytes: buf.length,
    contentSha256: createHash('sha256').update(buf).digest('hex'),
    text,
  });
}

function sameSnapshot(a: BigIntStats, b: BigIntStats): boolean {
  return b.isFile() && b.nlink > 0n && a.dev === b.dev && a.ino === b.ino &&
    a.nlink === b.nlink && a.mode === b.mode && a.size === b.size &&
    a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;
}

async function readSnapshot(handle: FileHandle, size: number): Promise<Buffer> {
  const bytes = Buffer.alloc(size);
  let offset = 0;
  // Short reads are possible. Bound attempts as well as bytes.
  for (let attempts = 0; offset < size; attempts++) {
    if (attempts === 128) throw new MemoryPreviewError('read-failed');
    const { bytesRead } = await handle.read(bytes, offset, size - offset, offset);
    if (bytesRead === 0) throw new MemoryPreviewError('changed');
    offset += bytesRead;
  }
  const probe = Buffer.alloc(1);
  if ((await handle.read(probe, 0, 1, size)).bytesRead !== 0) {
    throw new MemoryPreviewError('changed');
  }
  return bytes;
}

/**
 * Inspect one regular file already opened and authorized by the broker.
 * Never open a path, grant access, close the caller's handle or change its offset.
 * A content digest is an exact-byte revision, not a file identity or grant.
 * Three bounded reads and stable stat checks detect observed concurrent changes.
 * The result is a preview of an observed snapshot, not a lock against future or
 * adversarial concurrent writes. The authority must revalidate before apply.
 */
export async function inspectMemoryFile(handle: FileHandle, maxBytes: number): Promise<MemoryRevision> {
  assertLimit(maxBytes);
  try {
    const before = await handle.stat({ bigint: true });
    if (!before.isFile()) throw new MemoryPreviewError('not-regular');
    if (before.nlink < 1n) throw new MemoryPreviewError('changed');
    if (before.size > BigInt(maxBytes) || before.size < 0n) throw new MemoryPreviewError('too-large');

    // Do not allocate from unchecked file metadata or consume the current offset.
    const size = Number(before.size);
    const first = await readSnapshot(handle, size);
    const middle = await handle.stat({ bigint: true });
    if (!sameSnapshot(before, middle)) throw new MemoryPreviewError('changed');
    const second = await readSnapshot(handle, size);
    const afterSecond = await handle.stat({ bigint: true });
    if (!sameSnapshot(before, afterSecond) || !first.equals(second)) throw new MemoryPreviewError('changed');
    // A same-size write after the second data read may not advance exposed
    // timestamps while a reader is open. Independently compare the bytes again.
    const final = await readSnapshot(handle, size);
    const after = await handle.stat({ bigint: true });
    if (!sameSnapshot(before, after) || !first.equals(final)) throw new MemoryPreviewError('changed');
    return revision(first);
  } catch (error) {
    // Native error details can contain local paths. Never leak them or note text.
    if (error instanceof MemoryPreviewError) throw error;
    throw new MemoryPreviewError('read-failed');
  }
}

/**
 * Compare proposed UTF-8 text with the current file and the expected exact-byte
 * digest. Retain both versions on conflict. This performs no write, merge,
 * history persistence or undo. The broker must bind expectedContentSha256 to
 * the authorized note identity separately; identical content across notes
 * cannot prove that identity.
 */
export async function previewMemoryEdit(
  handle: FileHandle,
  expectedContentSha256: string,
  proposedText: string,
  maxBytes: number,
): Promise<MemoryEditPreview> {
  assertLimit(maxBytes);
  if (typeof expectedContentSha256 !== 'string' || expectedContentSha256.length !== 64 ||
      !/^[0-9a-f]{64}$/.test(expectedContentSha256)) throw new MemoryPreviewError('invalid-revision');
  if (typeof proposedText !== 'string') throw new MemoryPreviewError('invalid-text');
  if (proposedText.length > maxBytes || Buffer.byteLength(proposedText, 'utf8') > maxBytes) {
    throw new MemoryPreviewError('too-large');
  }
  const proposed = revision(Buffer.from(proposedText, 'utf8'));
  // Buffer.from replaces lone UTF-16 surrogates. Reject accidental replacement.
  if (proposed.text !== proposedText) throw new MemoryPreviewError('invalid-text');

  const current = await inspectMemoryFile(handle, maxBytes);
  return Object.freeze({
    kind: current.contentSha256 !== expectedContentSha256 ? 'conflict' :
      current.contentSha256 === proposed.contentSha256 ? 'unchanged' : 'ready',
    current, proposed,
  });
}
