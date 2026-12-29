import assert from 'node:assert/strict'
import { performance } from 'node:perf_hooks'
import { loadIndexedCatalog } from '../index.ts'

const start = performance.now()
const index = loadIndexedCatalog()
const loadMs = performance.now() - start
const cases = ['', 'google drive', 'table', 'zendesk', 'unlikelymatch']
const samples: number[] = []
for (let i = 0; i < 2400; i++) {
  const sampleStart = performance.now()
  const result = index.search(cases[i % cases.length], 20)
  samples.push(performance.now() - sampleStart)
  assert.equal(result.source, 'indexed-only')
  assert.ok(result.matches.length <= 20)
}
samples.sort((a, b) => a - b)
const p95Ms = samples[Math.ceil(samples.length * 0.95) - 1]
process.stdout.write(JSON.stringify({ node: process.versions.node, platform: process.platform,
  samples: samples.length, loadMs: Number(loadMs.toFixed(3)), p95SearchMs: Number(p95Ms.toFixed(3)) }) + '\n')
