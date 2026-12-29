import { closeSync, constants, fstatSync, lstatSync, openSync, statfsSync, statSync } from 'node:fs';

export const MAX_ROOTS = 8;
const MAX_PATH_BYTES = 1024;
const MAX_DEPTH = 16;
const PROC_SUPER_MAGIC = 0x9fa0;

export type FileState = 'candidate' | 'missing' | 'not-executable' | 'unsafe-file' | 'inaccessible';
export interface ApprovedDirectory {
  inspect(name: string): FileState;
  close(): void;
}

export function validBasename(name: unknown): name is string {
  return typeof name === 'string' && name !== '' && name !== '.' && name !== '..' &&
    name.length <= 255 && Buffer.byteLength(name) <= 255 && Buffer.from(name, 'utf8').toString('utf8') === name && !/[\/\\\x00-\x1f\x7f]/u.test(name);
}

export function absoluteSegments(value: unknown): string[] | undefined {
  if (typeof value !== 'string' || !value.startsWith('/') || value.length > MAX_PATH_BYTES || Buffer.byteLength(value) > MAX_PATH_BYTES) return;
  const parts = value.slice(1).split('/');
  if (parts.length > MAX_DEPTH || !parts.every(validBasename)) return;
  return parts;
}

export function descriptorHostAvailable(): boolean {
  if (process.platform !== 'linux') return false;
  try { return statfsSync('/proc/self/fd').type === PROC_SUPER_MAGIC; }
  catch { return false; }
}

const directoryFlags = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;
function descriptorPath(fd: number): string {
  return '/proc/self/fd/' + String(fd);
}
function sameDirectory(fd: number): boolean {
  const held = fstatSync(fd, { bigint: true });
  const exposed = statSync(descriptorPath(fd), { bigint: true });
  return held.isDirectory() && exposed.isDirectory() && held.dev === exposed.dev && held.ino === exposed.ino;
}

export function openApprovedRoot(path: string): ApprovedDirectory | undefined {
  const parts = absoluteSegments(path);
  if (!parts || !descriptorHostAvailable()) return;
  let fd: number | undefined;
  try {
    fd = openSync('/', directoryFlags);
    for (const part of parts) {
      if (!sameDirectory(fd)) throw new Error('descriptor unavailable');
      const next = openSync(descriptorPath(fd) + '/' + part, directoryFlags);
      const previous = fd;
      fd = next;
      closeSync(previous);
    }
    if (!sameDirectory(fd)) throw new Error('descriptor unavailable');
  } catch {
    if (fd !== undefined) closeSync(fd);
    return;
  }
  let directory: number | undefined = fd;
  return {
    inspect(name: string): FileState {
      if (!validBasename(name)) return 'unsafe-file';
      if (directory === undefined) return 'inaccessible';
      try {
        if (!sameDirectory(directory)) return 'inaccessible';
        const item = lstatSync(descriptorPath(directory) + '/' + name, { throwIfNoEntry: false });
        if (!item) return 'missing';
        if (!item.isFile()) return 'unsafe-file';
        return (item.mode & 0o111) !== 0 ? 'candidate' : 'not-executable';
      } catch { return 'inaccessible'; }
    },
    close(): void {
      if (directory === undefined) return;
      const held = directory;
      directory = undefined;
      closeSync(held);
    },
  };
}
