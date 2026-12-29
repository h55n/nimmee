import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { ArtifactIntake, MAX_ARTIFACT_BYTES } from "./service.ts";

const dir = mkdtempSync(join(tmpdir(), "nimmee-artifact-bench-"));
const path = join(dir, "private.sqlite");
const db = new DatabaseSync(path);
const samples = 10;
const content = Buffer.alloc(MAX_ARTIFACT_BYTES, 97);
const digest = createHash("sha256").update(content).digest("hex");
const latencies: number[] = [];
const initialRss = process.memoryUsage.rss();
let observedRss = initialRss;
try {
  const service = new ArtifactIntake(db, session => session === "benchmark-fixture" ? {
    workspaceId: "bench-workspace", subjectId: "bench-subject", revision: "r1",
    expiresAt: 10_000, read: true, write: true,
  } : null, () => 1);
  for (let i = 0; i < samples; i++) {
    const start = performance.now();
    const { id } = service.reserve("benchmark-fixture", {
      requestKey: "bench-" + i, length: content.byteLength, digest, contentType: "text/plain",
    });
    const source = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let offset = 0; offset < content.byteLength; offset += 65_536) {
          controller.enqueue(content.subarray(offset, offset + 65_536));
        }
        controller.close();
      },
    });
    await service.stage("benchmark-fixture", id, source);
    service.complete("benchmark-fixture", id);
    const result = service.read("benchmark-fixture", id);
    if (result.bytes.byteLength !== content.byteLength) throw new Error("Unexpected benchmark result");
    latencies.push(performance.now() - start);
    observedRss = Math.max(observedRss, process.memoryUsage.rss());
  }
  latencies.sort((a, b) => a - b);
  const percentile = (p: number) => +latencies[Math.ceil(p * samples) - 1].toFixed(3);
  db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  process.stdout.write(JSON.stringify({
    node: process.version,
    platform: process.platform,
    architecture: process.arch,
    samples,
    bytesPerSample: content.byteLength,
    p50Ms: percentile(0.5),
    p95Ms: percentile(0.95),
    observedRssDeltaBytes: observedRss - initialRss,
    databaseBytes: statSync(path).size,
  }) + "\n");
} finally {
  db.close();
  rmSync(dir, { recursive: true, force: true });
}
