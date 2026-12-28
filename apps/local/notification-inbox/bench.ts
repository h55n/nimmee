import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { MEMBER_LIMIT, openNotificationInbox, type MemberScope, type Notice } from "./service.ts";

const folder = mkdtempSync(join(tmpdir(), "nimmee-notification-bench-"));
const scope: MemberScope = { workspaceId: "workspace", memberId: "member", authorizationRevision: "revision" };
const now = () => "2026-12-27T12:30:00.000Z";
const db = openNotificationInbox(join(folder, "bench.sqlite"), "create-new", { member: () => true, source: () => true }, now);
function summary(samples: number[]) {
  const ordered = samples.sort((a, b) => a - b);
  return Object.freeze({ count: ordered.length, medianMs: +ordered[Math.floor(ordered.length / 2)].toFixed(3),
    p95Ms: +ordered[Math.ceil(ordered.length * 0.95) - 1].toFixed(3) });
}
function measure(fn: () => void, n: number) {
  const samples: number[] = [];
  for (let i = 0; i < n; i++) { const start = performance.now(); fn(); samples.push(performance.now() - start); }
  return summary(samples);
}
function notice(i: number): Notice {
  return { source: { hostId: "host-" + (i % 4), agentId: "agent", eventId: "event-" + i },
    category: i % 2 ? "reply" : "deadline", occurredAt: "2026-12-27T11:00:00.000Z", urgent: i % 9 === 0, pinned: i % 17 === 0 };
}
try {
  db.setPreferences(scope, 0, "initial", { categories: ["reply", "deadline"], preview: "category", sound: false, attentionLimit: 3, quietHours: null });
  let count = 0;
  const ingest = measure(() => { db.ingest(scope, notice(count++)); }, MEMBER_LIMIT);
  for (let i = 0; i < 5; i++) db.today(scope);
  let readIndex = 0;
  const today = measure(() => { if (db.today(scope).items.length !== 3) throw Error("Invalid ranking"); }, 30);
  const inbox = measure(() => { if (db.inbox(scope).length !== MEMBER_LIMIT) throw Error("Invalid count"); }, 30);
  const replay = measure(() => { db.ingest(scope, notice(readIndex++)); }, 30);
  const ack = measure(() => { db.acknowledge(scope, notice(readIndex++).source); }, 30);
  process.stdout.write(JSON.stringify({ rows: MEMBER_LIMIT, ingest, today, inbox, replay, ack }) + "\n");
} finally { db.close(); rmSync(folder, { recursive: true, force: true }); }
