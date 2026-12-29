import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { AT, binding, open, sign } from './fixture.ts'

const dir = mkdtempSync(join(tmpdir(), 'routine-ingress-benchmark-'))
let clock = AT
const { db, ingress } = open(join(dir, 'bench.sqlite'), () => clock)
try {
  assert.equal(ingress.replaceBinding(binding, null).status, 'updated')
  const samples: number[] = []
  for (let i = 0; i < 240; i++) {
    if (i > 0 && i % 50 === 0) clock += 60_000
    const request = sign('bench-' + i, { sentAtMs: clock })
    const start = performance.now()
    const result = ingress.admit(request)
    samples.push(performance.now() - start)
    assert.equal(result.status, 'accepted')
  }
  samples.sort((a, b) => a - b)
  const percentile = (fraction: number) => Number(samples[Math.ceil(samples.length * fraction) - 1].toFixed(3))
  process.stdout.write(JSON.stringify({ node: process.versions.node, platform: process.platform,
    arch: process.arch, samples: samples.length, mode: 'on-disk SQLite, WAL, full synchronous',
    p50Ms: percentile(0.50), p95Ms: percentile(0.95), maxMs: percentile(1) }) + '\n')
} finally {
  db.close()
  rmSync(dir, { recursive: true, force: true })
}
