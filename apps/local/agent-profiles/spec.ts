import { createHash } from 'node:crypto';
import { types } from 'node:util';

export type Profile = Readonly<{
  name: string;
  job: string;
  instructions: string;
  avatar: 'initials' | 'spark' | 'leaf' | 'sun' | 'moon' | 'stone';
  color: string;
  backdrop: 'plain' | 'dawn' | 'graphite' | 'linen';
  notifications: 'all' | 'mentions' | 'off';
}>;

export type Request =
  | Readonly<{ kind: 'create'; profile: Profile }>
  | Readonly<{ kind: 'edit'; id: string; expected: number; profile: Profile }>
  | Readonly<{ kind: 'duplicate'; sourceId: string; expected: number; name: string; copyInstructions: boolean }>;

const identifier = /^[^\u0000-\u001f\u007f\uD800-\uDFFF]+(?![\s\S])/u;
const multiline = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\uD800-\uDFFF]/u;
const oneline = /[\u0000-\u001f\u007f\uD800-\uDFFF]/u;

export function object(input: unknown): Record<string, unknown> {
  if (typeof input !== 'object' || input === null || (Object.getPrototypeOf(input) !== Object.prototype &&
      Object.getPrototypeOf(input) !== null)) throw new TypeError('invalid_object');
  return input as Record<string, unknown>;
}

function exact(value: Record<string, unknown>, fields: readonly string[]): void {
  if (Reflect.ownKeys(value).length !== fields.length || !fields.every(k => Object.hasOwn(value, k)))
    throw new TypeError('invalid_fields');
}

function bounded(value: unknown, max: number, allowEmpty: boolean, multiLine: boolean): string {
  if (typeof value !== 'string' || value.length > 2 * max || (multiLine ? multiline : oneline).test(value) ||
      Array.from(value).length > max || (!allowEmpty && !value.trim())) throw new TypeError('invalid_text');
  return value;
}

export function id(value: unknown): string {
  if (typeof value !== 'string' || value.length > 512 || !identifier.test(value) || Array.from(value).length > 256)
    throw new TypeError('invalid_id');
  return value;
}

export function integer(value: unknown, min: number, max = Number.MAX_SAFE_INTEGER): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max)
    throw new TypeError('invalid_integer');
  return value;
}

function member<T extends string>(value: unknown, allowed: readonly T[]): T {
  const found = allowed.find(v => v === value);
  if (found === undefined) throw new TypeError('invalid_option');
  return found;
}

export function profile(raw: unknown): Profile {
  if (types.isProxy(raw)) throw new TypeError('invalid_object');
  const source = object(raw);
  const fields = ['name','job','instructions','avatar','color','backdrop','notifications'] as const;
  exact(source,fields);
  const p: Record<string, unknown> = Object.fromEntries(fields.map(key => {
    const entry = Object.getOwnPropertyDescriptor(source,key);
    if (!entry || !entry.enumerable || !Object.hasOwn(entry,'value')) throw new TypeError('invalid_fields');
    return [key,entry.value] as const;
  }));
  if (typeof p.color !== 'string' || !/^#[0-9a-fA-F]{6}(?![\s\S])/.test(p.color)) throw new TypeError('invalid_color');
  return Object.freeze({
    name: bounded(p.name,80,false,false), job: bounded(p.job,160,false,false),
    instructions: bounded(p.instructions,16_384,true,true),
    avatar: member(p.avatar,['initials','spark','leaf','sun','moon','stone']),
    color: p.color.toLowerCase(),
    backdrop: member(p.backdrop,['plain','dawn','graphite','linen']),
    notifications: member(p.notifications,['all','mentions','off']),
  });
}

export function request(raw: unknown): Request {
  const s = object(raw);
  if (s.kind === 'create') {
    exact(s,['kind','profile']);
    return { kind: 'create', profile: profile(s.profile) };
  }
  if (s.kind === 'edit') {
    exact(s,['kind','id','expected','profile']);
    return { kind: 'edit', id: id(s.id), expected: integer(s.expected,1), profile: profile(s.profile) };
  }
  if (s.kind === 'duplicate') {
    exact(s,['kind','sourceId','expected','name','copyInstructions']);
    if (typeof s.copyInstructions !== 'boolean') throw new TypeError('invalid_copy_choice');
    return { kind: 'duplicate', sourceId: id(s.sourceId), expected: integer(s.expected,1),
      name: bounded(s.name,80,false,false), copyInstructions: s.copyInstructions };
  }
  throw new TypeError('invalid_action');
}

export function receipt(raw: unknown): { key: string; digest: string; reviewId: string } {
  const r = object(raw);
  exact(r,['key','digest','reviewId']);
  if (typeof r.digest !== 'string' || !/^[0-9a-f]{64}(?![\s\S])/.test(r.digest)) throw new TypeError('invalid_digest');
  return { key: id(r.key), reviewId: id(r.reviewId), digest: r.digest };
}

export function digest(data: unknown): string {
  return createHash('sha256').update(JSON.stringify(data)).digest('hex');
}
