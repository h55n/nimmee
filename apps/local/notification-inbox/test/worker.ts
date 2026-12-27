import { createInterface } from "node:readline";
import { openNotificationInbox, NotificationError, type Authority, type MemberScope, type Notice, type Preferences } from "../service.ts";

const [path, operation, variation] = process.argv.slice(2);
const scope: MemberScope = { workspaceId: "workspace", memberId: "member", authorizationRevision: "rev1" };
const source = { hostId: "host-a", agentId: "agent-a", eventId: "race-event" };
let checks = 0;
const authority: Authority = { member: candidate => {
  if (operation.startsWith("crash-") && ++checks === 2) process.exit(17);
  return candidate.authorizationRevision === "rev1";
}, source: () => true };
const clock = () => "2026-12-27T12:30:00.000Z";
const db = openNotificationInbox(path, "open-existing", authority, clock);
const input = createInterface({ input: process.stdin });
process.stdout.write("ready\n");
await new Promise<void>(resolve => input.once("line", () => resolve()));
input.close();
try {
  if (operation === "ingest" || operation === "crash-ingest") {
    const entry: Notice = { source, occurredAt: "2026-12-27T12:00:00.000Z", category: variation === "different" ? "idea" : "reply", pinned: false, urgent: false };
    process.stdout.write(JSON.stringify({ ok: db.ingest(scope, entry) }) + "\n");
  } else if (operation === "preferences" || operation === "crash-pref") {
    const settings: Preferences = { categories: variation === "different" ? ["idea"] : ["reply"], preview: "generic", quietHours: null, attentionLimit: 3, sound: false };
    const requestId = variation === "other-key" ? "race-key-2" : "race-key-1";
    process.stdout.write(JSON.stringify({ ok: db.setPreferences(scope, 0, requestId, settings) }) + "\n");
  } else if (operation === "ack") {
    process.stdout.write(JSON.stringify({ ok: db.acknowledge(scope, source) }) + "\n");
  } else process.exitCode = 2;
} catch (error) {
  if (!(error instanceof NotificationError)) throw error;
  process.stdout.write(JSON.stringify({ code: error.code }) + "\n");
} finally { db.close(); }
