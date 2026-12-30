import { timingSafeEqual } from 'node:crypto';
import { types } from 'node:util';
import { id } from '../../../packages/contracts/v1/codec.ts';

const HEADER = 'x-telegram-bot-api-secret-token';
const SECRET_PATTERN = /^[A-Za-z0-9_-]{1,256}(?![\s\S])/;
const MAX_BODY = 65_536;
const MAX_ID = (1n << 52n) - 1n;
const MAX_DATE = 253402300799n;
const invalid = (): never => { throw Error('invalid'); };
class Unsupported extends Error {}
const unsupported = (): never => { throw new Unsupported(); };
class NumberLexeme {
  readonly raw: string;
  constructor(raw: string) { this.raw = raw; }
}
type Json = null | boolean | string | NumberLexeme | Json[] | JsonRecord;
interface JsonRecord { [key: string]: Json }
export type InstallationScope = Readonly<{workspaceId: string; installationId: string; routeId: string; revision: string}>;
export type NormalizedEvent = Readonly<{
  scope: InstallationScope; externalEventId: string; chatId: string; senderId: string; messageId: string;
  chatKind: 'private' | 'group' | 'supergroup'; topicId: string | null; text: string;
}>;
export type Result = Readonly<{kind: 'normalized'; event: NormalizedEvent}> | Readonly<{kind: 'denied' | 'invalid' | 'unsupported'}>;
export type HistoryNormalizedEvent = NormalizedEvent & Readonly<{sentAtMs: number}>;
type HistoryResult = Readonly<{kind: 'normalized'; event: HistoryNormalizedEvent}> | Exclude<Result, {kind: 'normalized'}>;
const result = <K extends 'denied' | 'invalid' | 'unsupported'>(kind: K) => Object.freeze({kind});

function own(raw: object, key: string): unknown {
  const d = Object.getOwnPropertyDescriptor(raw, key);
  if (!d || !Object.hasOwn(d, 'value')) return invalid();
  return d.value;
}
function denseArray(raw: unknown, cap: number, exact?: number): unknown[] {
  if (!Array.isArray(raw) || types.isProxy(raw) || Object.getPrototypeOf(raw) !== Array.prototype) return invalid();
  const length = own(raw, 'length');
  if (typeof length !== 'number' || length > cap || exact !== undefined && length !== exact ||
      Reflect.ownKeys(raw).length !== length + 1) return invalid();
  const out: unknown[] = [];
  for (let n = 0; n < length; n++) out.push(own(raw, String(n)));
  return out;
}
function selectedScope(raw: unknown): InstallationScope {
  if (raw === null || typeof raw !== 'object' || types.isProxy(raw) || Reflect.ownKeys(raw).length !== 4 ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(raw))) return invalid();
  return Object.freeze({workspaceId: id.read(own(raw, 'workspaceId')), installationId: id.read(own(raw, 'installationId')),
    routeId: id.read(own(raw, 'routeId')), revision: id.read(own(raw, 'revision'))});
}
function canonicalSecret(raw: unknown): raw is string {
  return typeof raw === 'string' && raw.length <= 256 && SECRET_PATTERN.test(raw);
}
function compareSecrets(actual: string, expected: string): boolean {
  const a = Buffer.alloc(258), b = Buffer.alloc(258);
  try {
    a.writeUInt16BE(actual.length); b.writeUInt16BE(expected.length);
    a.write(actual, 2, 'ascii'); b.write(expected, 2, 'ascii');
    return timingSafeEqual(a, b);
  } finally { a.fill(0); b.fill(0); }
}
function authorized(rawHeaders: unknown, expectedSecret: unknown): boolean {
  if (!canonicalSecret(expectedSecret)) return false;
  const headers = denseArray(rawHeaders, 64);
  let found: string | null = null, headerBytes = 0;
  for (const raw of headers) {
    const [name, value] = denseArray(raw, 2, 2);
    if (typeof name !== 'string' || name.length > 128 || !/^[!#$%&'*+.^_`|~0-9A-Za-z-]+(?![\s\S])/.test(name)) return false;
    if (typeof value !== 'string' || value.length > 8192 || /[\u0000-\u0008\u000A-\u001F\u007F]/u.test(value)) return false;
    const valueBytes = Buffer.byteLength(value, 'utf8');
    if (valueBytes > 8192) return false;
    headerBytes += name.length + valueBytes + 4;
    if (headerBytes > 16_384) return false;
    if (name.toLowerCase() !== HEADER) continue;
    if (found !== null || !canonicalSecret(value)) return false;
    found = value;
  }
  return found !== null && compareSecrets(found, expectedSecret);
}

function parseJson(source: string): Json {
  let offset = 0, nodes = 0;
  const whitespace = () => { while (offset < source.length && ' \n\r\t'.includes(source[offset])) offset++; };
  function string(): string {
    const start = offset++;
    while (offset < source.length) {
      const ch = source[offset++];
      if (ch === '\\') { offset++; continue; }
      if (ch === '"') {
        const decoded: unknown = JSON.parse(source.slice(start, offset));
        if (typeof decoded !== 'string' || /[\uD800-\uDFFF]/u.test(decoded)) return invalid();
        return decoded;
      }
    }
    return invalid();
  }
  function value(depth: number): Json {
    if (depth > 32 || ++nodes > 2048) return invalid();
    whitespace();
    const ch = source[offset];
    if (ch === '"') return string();
    if (ch === '{' || ch === '[') {
      offset++; whitespace();
      const isObject = ch === '{', end = isObject ? '}' : ']';
      const obj: JsonRecord = Object.create(null), list: Json[] = [];
      if (source[offset] === end) { offset++; return isObject ? obj : list; }
      for (;;) {
        if (isObject) {
          if (source[offset] !== '"') return invalid();
          const key = string();
          if (Object.hasOwn(obj, key)) return invalid();
          whitespace(); if (source[offset++] !== ':') return invalid();
          obj[key] = value(depth + 1);
        } else list.push(value(depth + 1));
        whitespace();
        if (source[offset] === end) { offset++; return isObject ? obj : list; }
        if (source[offset++] !== ',') return invalid();
        whitespace();
      }
    }
    const start = offset;
    while (offset < source.length && !' \t\r\n,]}'.includes(source[offset])) offset++;
    const token = source.slice(start, offset);
    if (token === 'null') return null;
    if (token === 'true') return true;
    if (token === 'false') return false;
    if (!/^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?(?![\s\S])/.test(token)) return invalid();
    return new NumberLexeme(token);
  }
  const parsed = value(0);
  whitespace(); if (offset !== source.length) return invalid();
  return parsed;
}
function record(value: Json | undefined, required: readonly string[], optional: readonly string[] = []): JsonRecord {
  if (value === null || typeof value !== 'object' || Array.isArray(value) || value instanceof NumberLexeme) return invalid();
  for (const key of Object.keys(value)) if (!required.includes(key) && !optional.includes(key)) return unsupported();
  for (const key of required) if (!Object.hasOwn(value, key)) return invalid();
  return value;
}
function whole(value: Json | undefined, negative = false, cap = MAX_ID): string {
  if (!(value instanceof NumberLexeme) || value.raw.length > 18 ||
      !(negative ? /^-[1-9][0-9]*(?![\s\S])/ : /^[1-9][0-9]*(?![\s\S])/).test(value.raw)) return invalid();
  const n = BigInt(value.raw);
  if ((negative ? -n : n) > cap) return invalid();
  return value.raw;
}
function metadata(v: JsonRecord, keys: readonly string[]) {
  for (const key of keys) if (Object.hasOwn(v, key) &&
      (typeof v[key] !== 'string' || (v[key] as string).length > 512 || /[\u0000-\u001F\u007F]/u.test(v[key] as string))) invalid();
}
const bufferPrototype = Object.getPrototypeOf(Uint8Array.prototype) as object;
const bufferOf = Object.getOwnPropertyDescriptor(bufferPrototype, 'buffer')!.get!;
const offsetOf = Object.getOwnPropertyDescriptor(bufferPrototype, 'byteOffset')!.get!;
const lengthOf = Object.getOwnPropertyDescriptor(bufferPrototype, 'byteLength')!.get!;
function bodyText(raw: unknown): string {
  if (!types.isUint8Array(raw)) return invalid();
  const buffer: ArrayBuffer = bufferOf.call(raw);
  const length: number = lengthOf.call(raw);
  if (types.isSharedArrayBuffer(buffer) || length < 1 || length > MAX_BODY) return invalid();
  const source = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(new Uint8Array(new Uint8Array(buffer, offsetOf.call(raw), length)));
  if (source.startsWith('\uFEFF')) return invalid();
  return source;
}
function normalizeWithTime(rawScope: unknown, expectedSecret: unknown, rawHeaders: unknown, rawBody: unknown): HistoryResult {
  let scope: InstallationScope;
  try {
    scope = selectedScope(rawScope);
    if (!authorized(rawHeaders, expectedSecret)) return result('denied');
  } catch { return result('denied'); }
  try {
    const update = record(parseJson(bodyText(rawBody)), ['update_id', 'message']);
    const externalEventId = whole(update.update_id);
    const message = record(update.message, ['message_id', 'date', 'chat', 'from', 'text'], ['message_thread_id', 'is_topic_message', 'entities']);
    const messageId = whole(message.message_id);
    const sentAtMs = Number(BigInt(whole(message.date, false, MAX_DATE)) * 1000n);
    if (Object.hasOwn(message, 'entities') && (!Array.isArray(message.entities) || message.entities.length !== 0)) return unsupported();
    const sender = record(message.from, ['id', 'is_bot', 'first_name'], ['last_name', 'username', 'language_code', 'is_premium', 'added_to_attachment_menu']);
    if (sender.is_bot !== false) return unsupported();
    if (typeof sender.first_name !== 'string' || sender.first_name.length === 0) return invalid();
    metadata(sender, ['first_name', 'last_name', 'username', 'language_code']);
    for (const flag of ['is_premium', 'added_to_attachment_menu']) if (Object.hasOwn(sender, flag) && sender[flag] !== true) return invalid();
    const senderId = whole(sender.id);
    const chat = record(message.chat, ['id', 'type'], ['title', 'username', 'first_name', 'last_name', 'is_forum']);
    metadata(chat, ['title', 'username', 'first_name', 'last_name']);
    const chatKind = chat.type;
    if (chatKind !== 'private' && chatKind !== 'group' && chatKind !== 'supergroup') return unsupported();
    const chatId = whole(chat.id, chatKind !== 'private');
    if (chatKind === 'private' && chatId !== senderId) return invalid();
    if (Object.hasOwn(chat, 'is_forum') && (chatKind !== 'supergroup' || chat.is_forum !== true)) return unsupported();
    let topicId: string | null = null;
    if (Object.hasOwn(message, 'message_thread_id') || Object.hasOwn(message, 'is_topic_message')) {
      if (chatKind !== 'supergroup' || chat.is_forum !== true || message.is_topic_message !== true) return unsupported();
      topicId = whole(message.message_thread_id);
      if (topicId === '1') return unsupported();
    } else if (chat.is_forum === true) return unsupported();
    const text = message.text;
    if (typeof text !== 'string' || text.length === 0 || text.length > 8192 || [...text].length > 4096 ||
        /[\u0000-\u0008\u000B-\u001F\u007F]/u.test(text)) return invalid();
    if (text.trimStart().startsWith('/')) return unsupported();
    const event = Object.freeze({scope, externalEventId, chatId, senderId, messageId, chatKind, topicId, text, sentAtMs});
    return Object.freeze({kind: 'normalized', event});
  } catch (error) { return result(error instanceof Unsupported ? 'unsupported' : 'invalid'); }
}

export function normalizeTelegramHistoryIngress(rawScope: unknown, expectedSecret: unknown, rawHeaders: unknown, rawBody: unknown): HistoryResult {
  return normalizeWithTime(rawScope, expectedSecret, rawHeaders, rawBody);
}

export function normalizeTelegramWebhook(rawScope: unknown, expectedSecret: unknown, rawHeaders: unknown, rawBody: unknown): Result {
  const observation = normalizeWithTime(rawScope, expectedSecret, rawHeaders, rawBody);
  if (observation.kind !== 'normalized') return observation;
  const {sentAtMs: _sentAtMs, ...event} = observation.event;
  return Object.freeze({kind: 'normalized', event: Object.freeze(event)});
}
