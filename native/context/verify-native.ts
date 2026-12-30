import assert from 'node:assert/strict'
import { performance } from 'node:perf_hooks'
import { selectContext, type Candidate } from '../../packages/core/src/context.ts'
import { CheckedSelector } from './selector.ts'
import { linuxSandboxedTransport } from './launcher.ts'

const [binary, digest, mode] = process.argv.slice(2)
assert.ok(binary && digest && /^[0-9a-f]{64}$/.test(digest), 'Usage: node verify-native.ts /absolute/selector sha256 [--bench]')
assert.ok(mode === undefined || mode === '--bench', 'Unsupported option')
const transport = linuxSandboxedTransport(binary, digest)
const selector = new CheckedSelector(transport)
const contract = [
  { id: 'b', score: 9, tokens: 3 },
  { id: 'a', score: 9, tokens: 5 },
  { id: 'c', score: 8, tokens: 1 },
]
const tie = ['a', 'A', 'A-', 'Aa', '-', '_', '0'].map(id => ({ id, score: 2147483647, tokens: 1 }))
const max = Array.from({ length: 4096 }, (_, i) => ({
  id: 'x' + String(i).padStart(4, '0'), score: (i * 17) % 137, tokens: 1 + (i % 13)
}))
const fixtures: [Candidate[], number][] = [
  [contract, 4], [[...contract].reverse(), 4], [tie, 4], [tie, 0],
  [[], 2147483647], [max, 7143], [max, 2147483647]
]
for (const [items, capacity] of fixtures) {
  const result = selector.select(items, capacity)
  // Never allow the reference fallback to masquerade as native parity.
  assert.equal(result.engine, 'blood', 'Native execution is blocked: ' + (result.reason ?? 'unknown'))
  assert.deepEqual(result.ids, selectContext(items, capacity))
}
let rejected = 0
for (const input of [
  { v: 2, capacity: 4, items: contract },
  { v: 1, capacity: 2147483648, items: [] },
  { v: 1, capacity: 4, items: [contract[0], contract[0]] },
  { v: 1, capacity: 4, items: [{ ...contract[0], id: 'é' }] },
  { v: 1, capacity: 4, items: [{ ...contract[0], tokens: 0 }] },
  { v: 1, capacity: 4, items: [{ ...contract[0], score: 2147483648 }] },
  { v: 1, capacity: 4, items: Array(4097).fill(contract[0]) }
]) {
  const result = transport(Buffer.from(JSON.stringify(input)))
  // All these inputs are well-formed JSON and must explicitly return an invalid V1 result.
  assert.ok(result.ok, 'Invalid request was not tested successfully')
  assert.deepEqual(JSON.parse(Buffer.from(result.output).toString('utf8')), { v: 1, ok: false, ids: [] })
  rejected++
}
console.log(JSON.stringify({ nativeValidVectors: fixtures.length, nativeInvalidVectors: rejected, digest }))
if (mode === '--bench') {
  // Each native invocation is a cold subprocess; no synthetic warm run.
  const samples = []
  for (let i = 0; i < 5; i++) {
    let t = performance.now()
    for (let j = 0; j < 25; j++) selectContext(max, 7143)
    const referenceMs = (performance.now() - t) / 25
    t = performance.now()
    const result = selector.select(max, 7143)
    assert.equal(result.engine, 'blood')
    samples.push({ referenceMs, checkedNativeColdMs: performance.now() - t })
  }
  console.log(JSON.stringify({ candidates: max.length, samples, quality: 'exact V1 shadow comparison', digest }))
}
