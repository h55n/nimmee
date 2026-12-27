import test from 'node:test'
import assert from 'node:assert/strict'
import { selectContext, type Candidate } from '../../../packages/core/src/context.ts'
import { CheckedSelector, MAX_RESPONSE, type NativeTransport } from '../selector.ts'
import { linuxSandboxedTransport } from '../launcher.ts'

const fixture = [
  { id: 'b', score: 9, tokens: 3 },
  { id: 'a', score: 9, tokens: 5 },
  { id: 'c', score: 8, tokens: 1 },
]
const response = (ids: string[], v = 1, ok = true) => ({
  ok: true as const, output: Buffer.from(JSON.stringify({ v, ok, ids }))
})

test('disabled by default; uses the actual core reference', () => {
  assert.deepEqual(new CheckedSelector().select(fixture, 4), {
    ids: ['b', 'c'], engine: 'typescript', reason: 'disabled'
  })
})

test('only numeric metadata and IDs cross the transport, not extra fields', () => {
  const transport: NativeTransport = (input) => {
    assert.deepEqual(JSON.parse(Buffer.from(input).toString()), { v: 1, capacity: 4, items: fixture })
    return response(['b', 'c'])
  }
  const extra = fixture.map(item => ({ ...item, body: 'synthetic fixture not permitted across boundary' }))
  assert.deepEqual(new CheckedSelector(transport).select(extra, 4), { ids: ['b', 'c'], engine: 'blood' })
})

test('negative and malformed inputs are rejected before transport', () => {
  const selector = new CheckedSelector(() => assert.fail('invalid request dispatched'))
  const bad: [Candidate[], number][] = [
    [fixture, -1], [fixture, 2 ** 31], [fixture, NaN], [fixture, 1.1],
    [[fixture[0], fixture[0]], 4], [[{ ...fixture[0], id: 'é' }], 4],
    [[{ ...fixture[0], score: 2 ** 31 }], 4], [[{ ...fixture[0], tokens: 0 }], 4],
    [Array(4097).fill(fixture[0]), 4]
  ]
  for (const [items, capacity] of bad) assert.throws(() => selector.select(items, capacity))
})

test('wrong, omitted, additional, repeated or reordered IDs trip the breaker', () => {
  for (const ids of [['c', 'b'], ['b'], ['b', 'b'], ['b', 'c', 'a'], ['b', 'other']]) {
    let calls = 0
    const selector = new CheckedSelector(() => { calls++; return response(ids) })
    assert.deepEqual(selector.select(fixture, 4), { ids: ['b', 'c'], engine: 'typescript', reason: 'mismatch' })
    assert.deepEqual(selector.select(fixture, 4), { ids: ['b', 'c'], engine: 'typescript', reason: 'circuit-open' })
    assert.equal(calls, 1)
  }
})

test('oversize, bad JSON, invalid UTF-8, unknown version and failure responses fall back', () => {
  const bad = [
    { output: Buffer.alloc(MAX_RESPONSE + 1), reason: 'output-limit' },
    { output: Buffer.from('{'), reason: 'response' },
    { output: new Uint8Array([0xff]), reason: 'response' },
    { output: response(['b', 'c'], 2).output, reason: 'response' },
    { output: response([], 1, false).output, reason: 'response' },
    { output: Buffer.from('{"v":1,"ok":true,"ids":["b","c"],"extra":0}'), reason: 'response' }
  ]
  for (const { output, reason } of bad) {
    assert.deepEqual(new CheckedSelector(() => ({ ok: true, output })).select(fixture, 4),
      { ids: ['b', 'c'], engine: 'typescript', reason })
  }
})

test('crash, explicit timeout and unsupported platform fall back and remain open', () => {
  const transports: [NativeTransport, string][] = [
    [() => { throw new Error('synthetic failure') }, 'exit'],
    [() => ({ ok: false, reason: 'timeout' }), 'timeout'],
    [() => ({ ok: false, reason: 'unsupported' }), 'unsupported']
  ]
  for (const [transport, reason] of transports) {
    const selector = new CheckedSelector(transport)
    assert.deepEqual(selector.select(fixture, 4), { ids: ['b', 'c'], engine: 'typescript', reason })
    assert.equal(selector.select(fixture, 4).reason, 'circuit-open')
  }
})

test('max bounds, bytewise order and permutations match the reference on fixture transport', () => {
  const transport: NativeTransport = bytes => {
    const q = JSON.parse(Buffer.from(bytes).toString()) as { items: Candidate[], capacity: number }
    return response(selectContext(q.items, q.capacity))
  }
  const ids = ['A', 'a', '-', '_', '0', 'Aa', 'A-']
  const items = ids.map(id => ({ id, tokens: 1, score: 2147483647 }))
  for (const x of [items, [...items].reverse(), [], Array.from({ length: 4096 }, (_, i) =>
    ({ id: 'x' + String(i).padStart(4, '0'), tokens: i % 2 ? 1 : 2, score: i % 4 }))]) {
    for (const cap of [0, 4, 2147483647]) {
      assert.deepEqual(new CheckedSelector(transport).select(x, cap),
        { ids: selectContext(x, cap), engine: 'blood' })
    }
  }
})

test('launcher refuses a relative executable or an invalid digest before spawning', () => {
  const relative = new CheckedSelector(linuxSandboxedTransport('selector', '0'.repeat(64))).select(fixture, 4)
  const invalid = new CheckedSelector(linuxSandboxedTransport('/not-a-binary', 'x')).select(fixture, 4)
  for (const result of [relative, invalid]) {
    assert.equal(result.engine, 'typescript')
    assert.ok(result.reason === 'integrity' || result.reason === 'unsupported')
  }
})
