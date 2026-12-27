import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { StreamTickets } from "./service.ts";

const root = mkdtempSync(join(tmpdir(), "nimmee-stream-ticket-bench-"));
const path = join(root, "store.sqlite");
const db = new DatabaseSync(path);
const samples = 24;
const durations: number[] = [];
const initialRss = process.memoryUsage.rss();
let observedRss = initialRss;
let device = "device-a";
const session = {};
try {
  const service = new StreamTickets(db, handle => handle === session ? {
    workspaceId: "bench-workspace", subjectId: "bench-subject", deviceId: device,
    workspaceEpoch: "1", authorizationRevision: "r1", expiresAt: 100_000, canStream: true,
  } : null, () => 1000);
  for (let n = 0; n < samples; n++) {
    device = "device-" + n;
    const start = performance.now();
    const ticket = service.issue(session);
    if (service.consume(session, ticket.token).deviceId !== device) {
      throw new Error("Unexpected benchmark result");
    }
    durations.push(performance.now() - start);
    observedRss = Math.max(observedRss, process.memoryUsage.rss());
  }
  durations.sort((a, b) => a - b);
  const percentile = (p: number) => +durations[Math.ceil(p * samples) - 1].toFixed(3);
  db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  process.stdout.write(JSON.stringify({
    node: process.version, platform: process.platform, architecture: process.arch, samples,
    p50Ms: percentile(0.5), p95Ms: percentile(0.95), databaseBytes: statSync(path).size,
    observedRssDeltaBytes: observedRss - initialRss,
  }) + "\n");
} finally {
  db.close();
  rmSync(root, { recursive: true, force: true });
}
