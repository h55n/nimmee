import assert from 'node:assert/strict';
import { test } from 'node:test';
import { normalizeTelegramWebhook, normalizeTelegramHistoryIngress } from './normalize.ts';

const name = 'X-Telegram-Bot-Api-Secret-Token';
const synthetic = 'fixture-only';
const scope = {workspaceId: 'fixture-workspace', installationId: 'fixture-install', routeId: 'fixture-route', revision: 'fixture-revision'};
const privateMessage = () => ({message_id: 9, date: 1700000000, from: {id: 42, is_bot: false, first_name: 'Fixture'},
  chat: {id: 42, type: 'private', first_name: 'Fixture'}, text: 'Synthetic hello 作業🙂'});
const update = (message: unknown = privateMessage()) => ({update_id: 8, message});
const body = (v: unknown) => Buffer.from(JSON.stringify(v));
const normalize = (v: unknown = update(), header: unknown = [[name, synthetic]], route: unknown = scope) =>
  normalizeTelegramWebhook(route, synthetic, header, body(v));
const parseRaw = (v: string | Uint8Array) => normalizeTelegramWebhook(scope, synthetic, [[name, synthetic]], typeof v === 'string' ? Buffer.from(v) : v);
const expectedPrivate = {kind: 'normalized', event: {scope, externalEventId: '8', chatId: '42', senderId: '42', messageId: '9',
  chatKind: 'private', topicId: null, text: 'Synthetic hello 作業🙂'}};

test('exact case-insensitive single raw header, bounded canonical secret and aggregate header input', () => {
  assert.deepEqual(normalize(update(), [['accept', 'application/json'], [name.toLowerCase(), synthetic]]), expectedPrivate);
  for (const headers of [[], [[name, 'wrong']], [[name, synthetic+' ']], [[name, synthetic+','+synthetic]],
    [[name, synthetic], [name.toLowerCase(), synthetic]], [[name+' ', synthetic]], [[name, 'a'.repeat(257)]],
    [[name, synthetic], ['Other', 'a'.repeat(8192)], ['Another', 'a'.repeat(8192)]], [[name, synthetic], ['Other', '\r\n']], [[name, synthetic], ['Other', '🙂'.repeat(2049)]]]) {
    assert.deepEqual(normalize(update(), headers), {kind: 'denied'});
  }
  for (const secret of ['', 'invalid secret', 'x'.repeat(257)]) assert.deepEqual(normalizeTelegramWebhook(scope, secret, [[name, secret]], body(update())), {kind: 'denied'});
  const max = 'A_-9'.repeat(64);
  assert.deepEqual(normalizeTelegramWebhook(scope, max, [[name, max]], body(update())), expectedPrivate);
});

test('scope from detached own data, projected observation immutable and no secret/profile echo', () => {
  const mutable = {...scope};
  const r = normalize(update(), [[name, synthetic]], mutable);
  assert.deepEqual(r, expectedPrivate);
  mutable.workspaceId = 'other';
  assert.equal(r.kind === 'normalized' && r.event.scope.workspaceId, scope.workspaceId);
  assert.ok(r.kind === 'normalized' && Object.isFrozen(r.event) && Object.isFrozen(r.event.scope));
  assert.equal(JSON.stringify(r).includes(synthetic), false);
  let read = 0;
  const malformed = {...scope, get workspaceId() {read++; return scope.workspaceId;}};
  assert.deepEqual(normalize(update(), [[name, synthetic]], malformed), {kind: 'denied'});
  const header = [name, synthetic]; Object.defineProperty(header, '1', {get() {read++; return synthetic;}});
  assert.deepEqual(normalize(update(), [header]), {kind: 'denied'});
  assert.equal(read, 0);
  assert.notEqual(normalize({...update(), workspaceId: 'other-workspace'}).kind, 'normalized');
});

test('lexical identity numbers exact, safe 52-bit endpoints and private sender binding', () => {
  const valid = JSON.stringify(update());
  for (const n of ['0', '-0', '-1', '08', '8.0', '8e0', '8.0000000000000001', '4503599627370496', '9007199254740993']) {
    assert.notEqual(parseRaw(valid.replace('"update_id":8', '"update_id":'+n)).kind, 'normalized', n);
  }
  for (const n of ['42.0', '42e0', '42.0000000000000001', '"42"']) assert.notEqual(parseRaw(valid.replace('"id":42', '"id":'+n)).kind, 'normalized');
  assert.notEqual(parseRaw(valid.replace('"message_id":9','"message_id":0')).kind, 'normalized');
  const max = parseRaw(valid.replace('"update_id":8','"update_id":4503599627370495').replaceAll('"id":42','"id":4503599627370495'));
  assert.equal(max.kind === 'normalized' && max.event.senderId, '4503599627370495');
  assert.equal(max.kind === 'normalized' && max.event.externalEventId, '4503599627370495');
  assert.notEqual(normalize(update({...privateMessage(), chat: {id: 43, type: 'private'}})).kind, 'normalized');
});

test('distinct ordinary group and supergroup topic identity; no unsupported direct or inferred routing', () => {
  const g = normalize(update({...privateMessage(), chat: {id: -4503599627370495, type: 'group', title: 'Synthetic group'}}));
  assert.deepEqual(g, {kind: 'normalized', event: {...expectedPrivate.event, chatId: '-4503599627370495', chatKind: 'group'}});
  const forum = {...privateMessage(), chat: {id: -123, type: 'supergroup', is_forum: true}, message_thread_id: 3, is_topic_message: true};
  const f = normalize(update(forum));
  assert.deepEqual(f, {kind: 'normalized', event: {...expectedPrivate.event, chatId: '-123', chatKind: 'supergroup', topicId: '3'}});
  assert.notDeepEqual(f, normalize(update({...forum, message_thread_id: 4})));
  for (const candidate of [{...forum, message_thread_id: 0}, {...forum, message_thread_id: 1}, {...forum, is_topic_message: false}, {...forum, message_thread_id: undefined},
    {...forum, message_thread_id: undefined, is_topic_message: undefined}, {...forum, chat: {id: -123, type: 'supergroup'}},
    {...forum, chat: {id: -123, type: 'group'}}, {...privateMessage(), message_thread_id: 3, is_topic_message: true},
    {...privateMessage(), chat: {id: 123, type: 'group'}}, {...privateMessage(), chat: {id: -123, type: 'group', is_direct_messages: true}}]) {
    assert.notEqual(normalize(update(candidate)).kind, 'normalized');
  }
});

test('reject all unsupported bot, anonymous, channel, role, forward, command and media contexts', () => {
  const m = privateMessage();
  const cases = [{...m, from: {...m.from, is_bot: true}}, {...m, from: {...m.from, first_name: ''}}, {...m, sender_chat: {id: -123, type: 'group'}},
    {...m, chat: {id: -123, type: 'channel'}}, {...m, from: {...m.from, can_manage_chat: true}}, {...m, canManageChat: true},
    {...m, forward_origin: {}}, {...m, is_automatic_forward: true}, {...m, via_bot: {}}, {...m, reply_to_message: {}},
    {...m, caption: 'fixture'}, {...m, photo: []}, {...m, forum_topic_created: {}}, {...m, business_connection_id: 'fixture'},
    {...m, edit_date: 1}, {...m, text: '/start'}, {...m, text: ' \t/start'}, {...m, entities: [{type: 'bot_command', offset: 0, length: 3}]}];
  for (const c of cases) assert.notEqual(normalize(update(c)).kind, 'normalized');
  assert.notEqual(normalize({update_id: 8, edited_message: m}).kind, 'normalized');
  assert.notEqual(normalize({...update(), callback_query: {}}).kind, 'normalized');
  assert.notEqual(normalize({update_id: 8, channel_post: m}).kind, 'normalized');
});

test('strict detached UTF8 bytes, lexical duplicate fields, bounds, Unicode and no accessors', () => {
  const valid = JSON.stringify(update());
  for (const raw of [Buffer.from([0xc0,0x80]), Buffer.from([0xf0,0x9f]), Buffer.concat([Buffer.from([0xef,0xbb,0xbf]), body(update())]),
    new Uint8Array(65_537), new Uint8Array(new SharedArrayBuffer(12)), valid.replace('"update_id":8','"update_id":7,"update_id":8'),
    valid.replace('"id":42','"i\\u0064":41,"id":42'), valid.replace('"first_name":"Fixture"','"first_name":"\\ud800"'),
    valid.replace('"text":','"many":['+'0,'.repeat(2050)+'0],"text":'),
    valid.replace('"text":','"array":'+ '['.repeat(34)+'0'+']'.repeat(34)+',"text":')]) {
    assert.notEqual(parseRaw(raw).kind, 'normalized');
  }
  for (const text of ['', '\u0000', '\u007f', '\u2028'+ '🙂'.repeat(4096), 'x'.repeat(4097)]) {
    assert.notEqual(normalize(update({...privateMessage(), text})).kind, 'normalized');
  }
  assert.equal(normalize(update({...privateMessage(), text: '🙂'.repeat(4096)})).kind, 'normalized');
  let called = false;
  const bytes = body(update()); Object.defineProperty(bytes, 'byteLength', {get() {called = true; return 0;}});
  assert.deepEqual(parseRaw(bytes), expectedPrivate); assert.equal(called, false);
});

test('private history projection preserves exact original date while public observation stays unchanged', () => {
  const headers = [[name, synthetic]];
  const parse = (v: string) => normalizeTelegramHistoryIngress(scope, synthetic, headers, Buffer.from(v));
  const original = JSON.stringify(update());
  for (const [date, ms] of [['1', 1000], ['1700000000', 1700000000000], ['253402300799', 253402300799000]] as const) {
    const raw = original.replace('"date":1700000000', '"date":' + date);
    const projected = parse(raw);
    assert.deepEqual(projected, {kind: 'normalized', event: {...expectedPrivate.event, sentAtMs: ms}});
    const ordinary = parseRaw(raw);
    assert.deepEqual(ordinary, expectedPrivate);
    assert.ok(ordinary.kind === 'normalized' && !Object.hasOwn(ordinary.event, 'sentAtMs'));
    assert.ok(projected.kind === 'normalized' && Object.isFrozen(projected.event));
  }
  for (const date of ['0', '-1', '1.0', '1e0', '"1"', '253402300800', '9007199254740993', '1,"date":2']) {
    const raw = original.replace('"date":1700000000', '"date":' + date);
    assert.notEqual(parse(raw).kind, 'normalized');
    assert.notEqual(parseRaw(raw).kind, 'normalized');
  }
});
