import { types } from 'node:util';
import { id } from '../../../packages/contracts/v1/codec.ts';

export type UsageObservation = Readonly<{ inputTokens: number; cachedInputTokens: number; cacheWriteTokens: number | null; outputTokens: number; totalTokens: number }>;
export type StreamResult = Readonly<{ kind: 'completed'; text: string; usage: UsageObservation }> |
  Readonly<{ kind: 'incomplete' | 'failed' | 'interrupted' | 'cancelled' | 'invalid' | 'overflow' | 'unsupported' }>;
type Failure = Exclude<StreamResult['kind'], 'completed' | 'incomplete' | 'failed' | 'interrupted' | 'cancelled'>;
type RecordValue = Record<string, unknown>;
const MAX_BYTES = 1024 * 1024;
const MAX_FRAME = 128 * 1024;
const MAX_TEXT = 64 * 1024;
const MAX_EVENTS = 4096;
const MAX_TOKENS = 100_000_000;
class InvalidStream extends Error {
  readonly kind: Failure;
  constructor(kind: Failure) { super(kind); this.kind = kind; }
}
const fail = (kind: Failure = 'invalid'): never => { throw new InvalidStream(kind); };
type JsonPath = readonly (string | number)[];
function integerField(path: JsonPath): boolean {
  const [first, second, third, fourth] = path;
  if (path.length === 1) return first === 'sequence_number' || first === 'output_index' || first === 'content_index';
  if (first !== 'response' || second !== 'usage') return false;
  if (path.length === 3) return third === 'input_tokens' || third === 'output_tokens' || third === 'total_tokens';
  return path.length === 4 &&
    (third === 'input_tokens_details' && (fourth === 'cached_tokens' || fourth === 'cache_write_tokens') ||
      third === 'output_tokens_details' && fourth === 'reasoning_tokens');
}
function strictJson(source: string): unknown {
  let pos = 0;
  const space = () => { while (pos < source.length && ' \t\r\n'.includes(source[pos])) pos++; };
  function quoted(): string {
    const start = pos++;
    while (pos < source.length) {
      const ch = source[pos++];
      if (ch === '\\') { pos++; continue; }
      if (ch === '"') return JSON.parse(source.slice(start, pos)) as string;
    }
    return fail();
  }
  function value(depth: number, path: JsonPath): void {
    if (depth > 64) fail('overflow');
    space();
    const start = source[pos];
    if (start === '"') { quoted(); return; }
    if (start === '{' || start === '[') {
      const isObject = start === '{';
      const end = isObject ? '}' : ']';
      const keys = new Set<string>();
      pos++; space();
      if (source[pos] === end) { pos++; return; }
      let index = 0;
      for (;;) {
        let member: string | number = index++;
        if (isObject) {
          if (source[pos] !== '"') fail();
          const key = quoted();
          member = key;
          if (keys.has(key)) fail();
          keys.add(key); space();
          if (source[pos++] !== ':') fail();
        }
        value(depth + 1, [...path, member]); space();
        if (source[pos] === end) { pos++; return; }
        if (source[pos++] !== ',') fail();
        space();
      }
    }
    const from = pos;
    while (pos < source.length && !' \t\r\n,]}'.includes(source[pos])) pos++;
    if (from === pos) fail();
    const lexeme = source.slice(from, pos);
    if (integerField(path) && /^[-0-9]/.test(lexeme) && !/^(0|[1-9][0-9]*)$/.test(lexeme)) fail();
    JSON.parse(lexeme);
  }
  value(0, []); space();
  if (pos !== source.length) fail();
  return JSON.parse(source);
}
function object(raw: unknown): RecordValue {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return fail();
  return raw as RecordValue;
}
function array(raw: unknown): unknown[] { if (!Array.isArray(raw)) return fail(); return raw; }
function empty(raw: unknown) { if (array(raw).length) fail('unsupported'); }
function text(raw: unknown): string {
  if (typeof raw !== 'string' || /[\uD800-\uDFFF]/u.test(raw)) return fail();
  if (Buffer.byteLength(raw, 'utf8') > MAX_TEXT) return fail('overflow');
  return raw;
}
function shortText(raw: unknown, limit: number): void {
  if (typeof raw !== 'string' || /[\uD800-\uDFFF]/u.test(raw) || Buffer.byteLength(raw, 'utf8') > limit) fail();
}
function count(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isSafeInteger(raw) || raw < 0 || raw > MAX_TOKENS) return fail();
  return raw;
}
function observeUsage(raw: unknown): UsageObservation {
  const usage = object(raw);
  const inputTokens = count(usage.input_tokens), outputTokens = count(usage.output_tokens), totalTokens = count(usage.total_tokens);
  const details = object(usage.input_tokens_details);
  const cachedInputTokens = count(details.cached_tokens);
  const cacheWriteTokens = details.cache_write_tokens === undefined ? null : count(details.cache_write_tokens);
  if (Object.keys(details).some(k => !['cached_tokens', 'cache_write_tokens'].includes(k))) fail('unsupported');
  const output = object(usage.output_tokens_details);
  if (Object.keys(output).some(k => k !== 'reasoning_tokens') || count(output.reasoning_tokens) !== 0) fail('unsupported');
  if (cachedInputTokens > inputTokens || (cacheWriteTokens !== null && cacheWriteTokens > inputTokens) || inputTokens + outputTokens !== totalTokens) fail();
  return Object.freeze({inputTokens, cachedInputTokens, cacheWriteTokens, outputTokens, totalTokens});
}
function part(raw: unknown): string {
  const p = object(raw);
  if (p.type !== 'output_text') return fail('unsupported');
  if (Object.keys(p).some(k => !['type', 'text', 'annotations', 'logprobs'].includes(k))) return fail('unsupported');
  empty(p.annotations); empty(p.logprobs);
  return text(p.text);
}
function message(raw: unknown): RecordValue {
  const m = object(raw);
  if (m.type !== 'message' || m.role !== 'assistant') return fail('unsupported');
  if (Object.keys(m).some(k => !['id', 'status', 'type', 'role', 'content'].includes(k))) return fail('unsupported');
  return m;
}
const simple = <K extends Exclude<StreamResult['kind'], 'completed'>>(kind: K) => Object.freeze({kind});

export function createResponseStream(expectedModel: string, expectedResponseId: string) {
  const model = id.read(expectedModel), responseId = id.read(expectedResponseId);
  const typedArrayPrototype = Object.getPrototypeOf(Uint8Array.prototype) as object;
  const bufferOf = Object.getOwnPropertyDescriptor(typedArrayPrototype, 'buffer')!.get!;
  const lengthOf = Object.getOwnPropertyDescriptor(typedArrayPrototype, 'byteLength')!.get!;
  const offsetOf = Object.getOwnPropertyDescriptor(typedArrayPrototype, 'byteOffset')!.get!;
  const utf8 = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true});
  let line = '', lineBytes = 0, eventName: string | null = null, data: string[] = [], frameSize = 0;
  let seenDecoded = false;
  let bytes = 0, events = 0, priorSequence: number | null = null;
  let state: 'initial' | 'created' | 'progress' | 'item' | 'part' | 'text_done' | 'part_done' | 'item_done' = 'initial';
  let itemId = '', provisional = '', textBytes = 0;
  let pending: StreamResult | null = null, result: StreamResult | null = null;

  function response(raw: unknown, status: string): RecordValue {
    const r = object(raw);
    if (r.object !== 'response' || r.id !== responseId || r.model !== model || r.status !== status) return fail();
    empty(r.tools);
    if (r.reasoning !== undefined && r.reasoning !== null) {
      const reason = object(r.reasoning);
      if (reason.effort != null && reason.effort !== 'none' || reason.summary != null) fail('unsupported');
    }
    if (r.text !== undefined && object(object(r.text).format).type !== 'text') fail('unsupported');
    return r;
  }
  function checkedItem(raw: unknown, status: string, content: string | null) {
    const m = message(raw);
    if (m.id !== itemId || m.status !== status) fail();
    const parts = array(m.content);
    if (content === null ? parts.length !== 0 : parts.length !== 1 || part(parts[0]) !== content) fail();
  }
  function itemEvent(e: RecordValue) {
    if (e.output_index !== 0) fail('unsupported');
  }
  function textEvent(e: RecordValue) {
    itemEvent(e);
    if (e.content_index !== 0) fail('unsupported');
    if (e.item_id !== itemId) fail();
  }
  function processEvent(raw: unknown) {
    if (pending) fail();
    if (++events > MAX_EVENTS) fail('overflow');
    const e = object(raw);
    if (typeof e.type !== 'string' || eventName !== null && eventName !== e.type) fail();
    const seq = count(e.sequence_number);
    if (priorSequence === null ? seq !== 0 && seq !== 1 : seq !== priorSequence + 1) fail();
    priorSequence = seq;
    switch (e.type) {
      case 'response.created':
      case 'response.in_progress': {
        const created = e.type === 'response.created';
        if (created ? state !== 'initial' : state !== 'created') fail();
        const r = response(e.response, 'in_progress');
        empty(r.output);
        if (r.usage !== null || r.error !== null || r.incomplete_details !== null) fail();
        state = created ? 'created' : 'progress';
        break;
      }
      case 'response.output_item.added': {
        if (state !== 'created' && state !== 'progress') fail();
        itemEvent(e);
        const m = message(e.item);
        itemId = id.read(m.id);
        checkedItem(m, 'in_progress', null);
        state = 'item'; break;
      }
      case 'response.content_part.added':
        if (state !== 'item') fail();
        textEvent(e); if (part(e.part) !== '') fail();
        state = 'part'; break;
      case 'response.output_text.delta': {
        if (state !== 'part') fail();
        textEvent(e); empty(e.logprobs);
        const delta = text(e.delta);
        textBytes += Buffer.byteLength(delta, 'utf8');
        if (textBytes > MAX_TEXT) fail('overflow');
        provisional += delta; break;
      }
      case 'response.output_text.done':
        if (state !== 'part') fail();
        textEvent(e); empty(e.logprobs); if (text(e.text) !== provisional) fail();
        state = 'text_done'; break;
      case 'response.content_part.done':
        if (state !== 'text_done') fail();
        textEvent(e); if (part(e.part) !== provisional) fail();
        state = 'part_done'; break;
      case 'response.output_item.done':
        if (state !== 'part_done') fail();
        itemEvent(e); checkedItem(e.item, 'completed', provisional);
        state = 'item_done'; break;
      case 'response.completed': {
        if (state !== 'item_done') fail();
        const r = response(e.response, 'completed');
        if (r.error !== null || r.incomplete_details !== null) fail();
        const items = array(r.output);
        if (items.length !== 1) fail('unsupported');
        checkedItem(items[0], 'completed', provisional);
        pending = Object.freeze({kind: 'completed', text: provisional, usage: observeUsage(r.usage)});
        break;
      }
      case 'response.incomplete':
      case 'response.failed': {
        if (state === 'initial') fail();
        const status = e.type === 'response.failed' ? 'failed' : 'incomplete';
        const r = response(e.response, status);
        if (status === 'failed') {
          if (r.incomplete_details !== null) fail();
          const error = object(r.error);
          shortText(error.code, 256); shortText(error.message, 4096);
        } else {
          if (r.error !== null) fail();
          const reason = object(r.incomplete_details).reason;
          if (reason !== 'max_output_tokens' && reason !== 'content_filter') fail('unsupported');
        }
        const items = array(r.output);
        if (items.length > 1) fail('unsupported');
        for (const raw of items) {
          const m = message(raw);
          if (m.id !== itemId || m.status !== 'in_progress' && m.status !== 'completed' && m.status !== 'incomplete') fail();
          const parts = array(m.content);
          if (parts.length > 1) fail('unsupported');
          for (const p of parts) part(p);
        }
        pending = simple(status); break;
      }
      case 'error':
        shortText(e.message, 4096);
        if (e.code !== null) shortText(e.code, 256);
        if (e.param !== null) shortText(e.param, 256);
        pending = simple('failed'); break;
      default: fail('unsupported');
    }
  }
  function consumeLine(value: string) {
    frameSize += lineBytes + 1;
    if (frameSize > MAX_FRAME) fail('overflow');
    const clean = value.endsWith('\r') ? value.slice(0, -1) : value;
    if (clean.includes('\r')) fail();
    if (clean === '') {
      if (data.length) processEvent(strictJson(data.join('\n')));
      else if (eventName !== null) fail();
      eventName = null; data = []; frameSize = 0; return;
    }
    if (clean.startsWith(':')) return;
    const colon = clean.indexOf(':');
    const field = colon < 0 ? clean : clean.slice(0, colon);
    let content = colon < 0 ? '' : clean.slice(colon + 1);
    if (content.startsWith(' ')) content = content.slice(1);
    if (field === 'data') data.push(content);
    else if (field === 'event' && eventName === null && content !== '') eventName = content;
    else fail('unsupported');
  }
  function feed(decoded: string) {
    if (!seenDecoded && decoded.length !== 0) {
      seenDecoded = true;
      if (decoded.startsWith('\uFEFF')) fail('unsupported');
    }
    const lines = decoded.split('\n');
    for (let i = 0; i < lines.length; i++) {
      lineBytes += Buffer.byteLength(lines[i], 'utf8');
      if (lineBytes > MAX_FRAME || frameSize + lineBytes + (i < lines.length - 1 ? 1 : 0) > MAX_FRAME) fail('overflow');
      line += lines[i];
      if (i < lines.length - 1) { consumeLine(line); line = ''; lineBytes = 0; }
    }
  }
  function seal(value: StreamResult): StreamResult {
    result = value; pending = null; line = ''; data = []; provisional = ''; itemId = ''; eventName = null;
    return value;
  }
  function rejected(error: unknown) { return seal(simple(error instanceof InvalidStream ? error.kind : 'invalid')); }
  return Object.freeze({
    push(chunk: Uint8Array): boolean {
      if (result !== null) return false;
      try {
        if (!types.isUint8Array(chunk)) fail();
        const buffer: ArrayBuffer = bufferOf.call(chunk);
        if (types.isSharedArrayBuffer(buffer)) fail();
        const length: number = lengthOf.call(chunk);
        if (length > MAX_BYTES - bytes) fail('overflow');
        bytes += length;
        feed(utf8.decode(new Uint8Array(buffer, offsetOf.call(chunk), length), {stream: true}));
        return true;
      } catch (error) { rejected(error); return false; }
    },
    finish(): StreamResult {
      if (result !== null) return result;
      try {
        feed(utf8.decode());
        if (line !== '' || data.length || eventName !== null || pending === null) return seal(simple('interrupted'));
        return seal(pending);
      } catch (error) { return rejected(error); }
    },
    cancel(): StreamResult { return result ?? seal(simple('cancelled')); },
  });
}
