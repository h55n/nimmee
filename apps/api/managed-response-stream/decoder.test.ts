import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createResponseStream } from './decoder.ts';

const model = 'fixture-selected-model', responseId = 'fixture-response', messageId = 'fixture-message';
const output = 'A🙂\n作業';
const part = (text: string) => ({type: 'output_text', text, annotations: [], logprobs: []});
const item = (status: string, content: unknown[]) => ({type: 'message', role: 'assistant', id: messageId, status, content});
const usage = {input_tokens: 4, output_tokens: 3, total_tokens: 7, input_tokens_details: {cached_tokens: 2}, output_tokens_details: {reasoning_tokens: 0}};
const response = (status: string, items: unknown[], counters: unknown = null) => ({object: 'response', id: responseId, model, status,
  output: items, usage: counters, error: null, incomplete_details: null, tools: [], reasoning: {effort: null, summary: null}, text: {format: {type: 'text'}}});
const location = {item_id: messageId, output_index: 0, content_index: 0};
function fixture(): Record<string, unknown>[] {
  return [
    {type: 'response.created', response: response('in_progress', [])},
    {type: 'response.in_progress', response: response('in_progress', [])},
    {type: 'response.output_item.added', output_index: 0, item: item('in_progress', [])},
    {type: 'response.content_part.added', ...location, part: part('')},
    {type: 'response.output_text.delta', ...location, delta: 'A🙂', logprobs: []},
    {type: 'response.output_text.delta', ...location, delta: '\n作業', logprobs: []},
    {type: 'response.output_text.done', ...location, text: output, logprobs: []},
    {type: 'response.content_part.done', ...location, part: part(output)},
    {type: 'response.output_item.done', output_index: 0, item: item('completed', [part(output)])},
    {type: 'response.completed', response: response('completed', [item('completed', [part(output)])], usage)},
  ].map((event, sequence_number) => ({...event, sequence_number}));
}
const sse = (events: Record<string, unknown>[], newline = '\n', multi = false) => Buffer.from(events.map(e =>
  `event: ${e.type}${newline}${JSON.stringify(e, null, multi ? 2 : undefined).split('\n').map(line => `data: ${line}`).join(newline)}${newline}${newline}`).join(''));
const created = () => fixture()[0];
const decoder = () => createResponseStream(model, responseId);
function run(events: Record<string, unknown>[]) { const d = decoder(); d.push(sse(events)); return d.finish(); }
const success = {kind: 'completed', text: output, usage: {inputTokens: 4, outputTokens: 3, totalTokens: 7, cachedInputTokens: 2, cacheWriteTokens: null}};

test('every split of byte fixture including multibyte UTF8 and CRLF plus one byte at a time', () => {
  const bytes = sse(fixture(), '\r\n');
  for (let n = 0; n <= bytes.length; n++) {
    const d = decoder(); assert.ok(d.push(bytes.subarray(0, n))); assert.ok(d.push(bytes.subarray(n)));
    assert.deepEqual(d.finish(), success);
  }
  const d = decoder(); for (const byte of bytes) assert.ok(d.push(Uint8Array.of(byte)));
  assert.deepEqual(d.finish(), success);
  assert.ok(Object.isFrozen(d.finish()));
  assert.equal(d.push(Buffer.from('late')), false);
  const one = decoder(); one.push(Buffer.concat([Buffer.from(': hello\r\n\r\n'), sse(fixture().map(e => ({...e, sequence_number: Number(e.sequence_number) + 1})), '\r\n', true)]));
  assert.deepEqual(one.finish(), success);
});

test('model, response ID, item/index, sequence, ordering and final text must match', () => {
  const variants: Array<[number, Record<string, unknown>]> = [
    [0, {response: {...response('in_progress', []), model: 'different-model'}}],
    [1, {response: {...response('in_progress', []), id: 'different-id'}}],
    [4, {item_id: 'other-item'}], [4, {sequence_number: 3}], [4, {sequence_number: 6}],
    [4, {output_index: 1}], [4, {content_index: 1}], [6, {text: 'other'}],
    [7, {part: part('other')}], [8, {item: item('completed', [part('other')])}],
    [9, {response: response('completed', [item('completed', [part('other')])], usage)}],
    [9, {response: {...response('completed', [item('completed', [part(output)])], usage), id: 'other-response'}}],
  ];
  for (const [i, patch] of variants) { const f = fixture(); f[i] = {...f[i], ...patch}; assert.notEqual(run(f).kind, 'completed'); }
  const f = fixture(); f.push({...f.at(-1), sequence_number: 10}); assert.equal(run(f).kind, 'invalid');
});

test('explicitly reject tool, refusal, reasoning, annotation, multimodal and unknown events', () => {
  for (const kind of ['response.function_call_arguments.delta', 'response.refusal.delta', 'response.reasoning_text.delta', 'response.audio.delta', 'new.event']) {
    const f = fixture(); f[4] = {...f[4], type: kind}; assert.deepEqual(run(f), {kind: 'unsupported'});
  }
  const f = fixture(); f[3] = {...f[3], part: {...part(''), annotations: [{bad: true}]}}; assert.deepEqual(run(f), {kind: 'unsupported'});
  const g = fixture(); g[2] = {...g[2], item: {type: 'function_call', id: messageId}}; assert.deepEqual(run(g), {kind: 'unsupported'});
  const h = fixture(); h[9] = {...h[9], response: response('completed', [item('completed', [part(output)]), {type: 'reasoning'}], usage)};
  assert.deepEqual(run(h), {kind: 'unsupported'});
});

test('safe synthetic counters checked, never used as a receipt', () => {
  for (const data of [{...usage, input_tokens: -1}, {...usage, total_tokens: 8}, {...usage, output_tokens: 1.5},
    {...usage, input_tokens_details: {cached_tokens: 9}}, {...usage, output_tokens_details: {reasoning_tokens: 1}},
    {...usage, input_tokens: Number.MAX_SAFE_INTEGER}, {...usage, input_tokens_details: {cached_tokens: 2, cache_write_tokens: 6}}]) {
    const f = fixture(); f[9] = {...f[9], response: response('completed', [item('completed', [part(output)])], data)};
    assert.notEqual(run(f).kind, 'completed');
  }
});

test('sanitized errors, failed/incomplete, interruption and cancellation cannot expose provisional content', () => {
  const f = fixture().slice(0, 5);
  assert.deepEqual(run(f), {kind: 'interrupted'});
  for (const status of ['failed', 'incomplete']) {
    const terminal = {...response(status, []), error: status === 'failed' ? {code: 'server_error', message: 'synthetic private error'} : null,
      incomplete_details: status === 'incomplete' ? {reason: 'max_output_tokens'} : null};
    assert.deepEqual(run([...f, {type: `response.${status}`, sequence_number: 5, response: terminal}]), {kind: status});
    assert.notEqual(run([...f, {type: `response.${status}`, sequence_number: 5, response: {...terminal, error: 7}}]).kind, status);
    assert.deepEqual(run([...f, {type: `response.${status}`, sequence_number: 5, response: {...response(status, []), model: 'wrong'}}]), {kind: 'invalid'});
  }
  assert.deepEqual(run([{type: 'error', sequence_number: 0, message: 'synthetic error', code: null, param: null}]), {kind: 'failed'});
  const d = decoder(); assert.ok(d.push(sse(fixture()))); assert.deepEqual(d.cancel(), {kind: 'cancelled'});
  assert.deepEqual(d.finish(), {kind: 'cancelled'}); assert.equal(d.push(sse(fixture())), false);
  const partial = decoder(); partial.push(sse(fixture()).subarray(0, -1)); assert.deepEqual(partial.finish(), {kind: 'interrupted'});
});

test('UTF8 and framing errors fail closed without invoking source accessors', () => {
  for (const raw of [Buffer.from([0xc0, 0x80]), Buffer.from([0xf0, 0x9f]), Buffer.from('event: mismatch\ndata: '+JSON.stringify(created())+'\n\n'),
    Buffer.from('event: response.created\nevent: response.created\ndata: '+JSON.stringify(created())+'\n\n'), Buffer.from('id: bad\n\n'),
    Buffer.from('data: [DONE]\n\n')]) {
    const d = decoder(); d.push(raw); assert.notEqual(d.finish().kind, 'completed');
  }
  const f = fixture(); f[4] = {...f[4], delta: '\ud800'}; assert.deepEqual(run(f), {kind: 'invalid'});
  let called = false;
  const input = sse(fixture()); Object.defineProperty(input, 'buffer', {get() {called = true; throw Error();}});
  const d = decoder(); assert.ok(d.push(input)); assert.deepEqual(d.finish(), success); assert.equal(called, false);
  const shared = decoder(); assert.equal(shared.push(new Uint8Array(new SharedArrayBuffer(8))), false);
});

test('bounded event, frame, aggregate bytes and output text', () => {
  const oversized = decoder(); assert.equal(oversized.push(new Uint8Array(1024 * 1024 + 1)), false); assert.deepEqual(oversized.finish(), {kind: 'overflow'});
  const frame = decoder(); assert.equal(frame.push(Buffer.from('data: ' + 'x'.repeat(128 * 1024))), false); assert.deepEqual(frame.finish(), {kind: 'overflow'});
  const f = fixture().slice(0, 4);
  for (let i = 4; i < 4100; i++) f.push({type: 'response.output_text.delta', ...location, sequence_number: i, delta: '', logprobs: []});
  assert.deepEqual(run(f), {kind: 'overflow'});
  const g = fixture().slice(0, 4);
  for (let i = 4; i < 7; i++) g.push({type: 'response.output_text.delta', ...location, sequence_number: i, delta: '🙂'.repeat(6000), logprobs: []});
  assert.deepEqual(run(g), {kind: 'overflow'});
});

test('frame byte limit counts CRLF, blank delimiter and fragmented multiline data or comments', () => {
  const limit = 128 * 1024;
  const prefix = Buffer.from(':a\r\n'.repeat(20_000));
  const suffix = Buffer.from(':' + 'x'.repeat(limit - prefix.length - 5) + '\r\n\r\n');
  const exact = Buffer.concat([prefix, suffix]);
  assert.equal(exact.length, limit);
  for (const plus of [false, true]) {
    const d = decoder(); const input = plus ? Buffer.concat([prefix, Buffer.from(':x'), suffix.subarray(1)]) : exact;
    for (let n = 0; n < input.length; n += 13) d.push(input.subarray(n, n + 13));
    assert.deepEqual(d.finish(), {kind: plus ? 'overflow' : 'interrupted'});
    const base = Buffer.from('data: '+JSON.stringify(created())+'\r\n');
    const data = Buffer.concat([base, Buffer.from('data: '+ ' '.repeat(limit - base.length - 10 + Number(plus))+'\r\n\r\n')]);
    assert.equal(data.length, limit + Number(plus));
    const a = decoder(); for (let n=0; n<data.length; n+=31) a.push(data.subarray(n,n+31));
    assert.deepEqual(a.finish(), {kind: plus ? 'overflow' : 'interrupted'});
  }
});


test('reject duplicate JSON members at every level including escaped equivalent names and bound nesting', () => {
  const source = JSON.stringify(created());
  for (const raw of [source.replace('"type":', '"type":"response.refusal.delta","type":'),
    source.replace('"model":', '"mo\\u0064el":"other-model","model":'),
    source.replace('"tools":[]', '"tools":[],"tools":[]')]) {
    const d = decoder(); d.push(Buffer.from(`data: ${raw}\n\n`)); assert.deepEqual(d.finish(), {kind: 'invalid'});
  }
  const deep = decoder(); deep.push(Buffer.from('data: {"extra":'+ '['.repeat(70)+'0'+']'.repeat(70)+'}\n\n'));
  assert.deepEqual(deep.finish(), {kind: 'overflow'});
});


test('leading UTF8 BOM is explicitly outside subset including split prefix at raw frame cap', () => {
  const bom = Buffer.from([0xef, 0xbb, 0xbf]);
  const limit = 128 * 1024;
  const exact = Buffer.from(':'+'x'.repeat(limit-5)+'\r\n\r\n');
  assert.equal(exact.length, limit);
  for (const payload of [sse(fixture()), exact]) {
    const d = decoder(); for (const b of bom) d.push(Uint8Array.of(b)); d.push(payload);
    assert.deepEqual(d.finish(), {kind: 'unsupported'});
  }
});

function rawFixture(): string {
  const f = fixture();
  f[9] = {...f[9], response: response('completed', [item('completed', [part(output)])],
    {...usage, input_tokens_details: {...usage.input_tokens_details, cache_write_tokens: 1}})};
  return sse(f).toString('utf8');
}
function runRaw(source: string) { const d = decoder(); d.push(Buffer.from(source)); return d.finish(); }

for (const [key, original, lexeme] of [
  ['sequence_number', '0', '1e-400'],
  ['output_index', '0', '0.00000000000000000000000000000000000001e-400'],
  ['content_index', '0', '1e-400'],
  ['input_tokens', '4', '4.0000000000000001'],
  ['output_tokens', '3', '3.0000000000000001'],
  ['total_tokens', '7', '7.0000000000000001'],
  ['cached_tokens', '2', '2.0000000000000001'],
  ['cache_write_tokens', '1', '1.00000000000000001'],
  ['reasoning_tokens', '0', '1e-400'],
  ['sequence_number', '0', '-0'],
  ['input_tokens', '4', '4e0'],
  ['input_tokens', '4', '4.0'],
]) {
  test(`reject noncanonical integer lexeme ${key}=${lexeme} before rounding`, () => {
    const source = rawFixture(), pattern = `"${key}":${original}`;
    assert.ok(source.includes(pattern));
    assert.deepEqual(runRaw(source.replace(pattern, `"${key}":${lexeme}`)), {kind: 'invalid'});
  });
}

test('canonical counters and index literals remain valid; unrelated metadata may contain fractional numbers', () => {
  const expected = {...success, usage: {...success.usage, cacheWriteTokens: 1}};
  assert.deepEqual(runRaw(rawFixture()), expected);
  const source = rawFixture().replace('"sequence_number":0', '"sequence_number":0,"metadata":{"sequence_number":0.125,"response":{"usage":{"input_tokens":4.5}},"values":[{"content_index":0.5}]}')
    .replace('"object":"response"', '"object":"response","temperature":0.5,"top_p":9e-1,"metadata":{"input_tokens":1.25},"usage.input_tokens":1.5');
  assert.deepEqual(runRaw(source), expected);
});

test('escaped member names use the same numeric validation', () => {
  const source = rawFixture().replace('"sequence_number":0', '"sequence_\\u006eumber":1e-400');
  assert.deepEqual(runRaw(source), {kind: 'invalid'});
});
