import { DatabaseSync } from "node:sqlite";
import { StreamTicketError, StreamTickets } from "../service.ts";

const path = process.argv[2];
let token = "";
process.stdin.setEncoding("utf8");
for await (const chunk of process.stdin) {
  token += chunk;
  if (token.length > 43) throw new Error("Invalid fixture input");
}
const session = {};
const db = new DatabaseSync(path);
try {
  const service = new StreamTickets(db, input => input === session ? {
    workspaceId: "fixture-workspace",
    subjectId: "fixture-subject",
    deviceId: "fixture-device",
    workspaceEpoch: "1",
    authorizationRevision: "r1",
    expiresAt: 100_000,
    canStream: true,
  } : null, () => 1_001);
  try {
    service.consume(session, token);
    process.stdout.write("admitted");
  } catch (error) {
    if (error instanceof StreamTicketError && error.code === "ticket_unavailable") {
      process.stdout.write("denied");
    } else {
      throw new Error("Unexpected fixture failure");
    }
  }
} finally {
  db.close();
}
