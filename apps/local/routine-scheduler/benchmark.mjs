import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { RoutineScheduler } from './index.ts';

const dir = mkdtempSync(join(tmpdir(), 'nimmee-routine-bench-'));
const anchorUtc = '2000-01-01T00:00:00.125Z';
const jumped = Date.parse('2050-01-01T00:00:00.250Z');
const begin = Date.parse(anchorUtc);
const timings = [];
const size = 20;
try {
  for (let n = 0; n < size; n++) {
    const workspaceId = 'fixture-workspace', subjectId = 'fixture-main';
    const owner = { workspaceId, subjectId, revision: 1, role: 'owner' };
    const host = { workspaceId, subjectId, revision: 1, role: 'scheduler' };
    let now = begin;
    const s = new RoutineScheduler(join(dir,`${n}.sqlite`), {
      clock: () => now,
      authorize: scope => scope.workspaceId === workspaceId && scope.subjectId === subjectId && scope.revision === 1,
    });
    try {
      const schedule = { rule: { kind: 'interval', anchorUtc, everySeconds: 1 }, timeZone: 'UTC',
        missed: { kind: 'catch-up', graceSeconds: 604_800, limit: 16 } };
      s.save(owner, 'routine', null, schedule, true);
      now = jumped;
      const start = performance.now();
      const advanced = s.tick(host, 'routine');
      const outbox = s.offerOutbox(host, 'routine');
      const elapsed = performance.now() - start;
      assert.equal(advanced.kind, 'advanced');
      assert.equal(advanced.queued.length, 16);
      assert.ok(advanced.skipped);
      assert.equal(outbox.length, 16);
      timings.push(elapsed);
    } finally { s.close(); }
  }
} finally { rmSync(dir, { recursive: true, force: true }); }
timings.sort((a,b) => a - b);
process.stdout.write(JSON.stringify({ engine: process.version, samples: size, slots: 16, offlineYears: 50,
  p50Ms: +timings[Math.ceil(size * 0.50) - 1].toFixed(3), p95Ms: +timings[Math.ceil(size * 0.95) - 1].toFixed(3) }) + '\n');
