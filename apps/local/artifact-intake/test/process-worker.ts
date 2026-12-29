import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { ArtifactIntake } from "../service.ts";

const [, , path, operation, artifactId] = process.argv;
const db = new DatabaseSync(path);
const fixture = { workspaceId: "workspace-a", subjectId: "subject-a", revision: "r1",
  expiresAt: 10_000, read: true, write: true };
const service = new ArtifactIntake(db, session => session === "fixture-session" ? fixture : null, () => 1);
const bytes = Buffer.from("private synthetic artifact\n");
const request = { requestKey: "process-race", contentType: "text/plain", length: bytes.byteLength,
  digest: createHash("sha256").update(bytes).digest("hex") };
let result;
try {
  if (operation === "reserve") {
    result = service.reserve("fixture-session", request);
  } else if (operation === "stage" || operation === "interrupt") {
    let step = 0;
    const input = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (step++ === 0) {
          controller.enqueue(bytes.subarray(0, 5));
        } else if (operation === "interrupt") {
          process.exit(74);
        } else {
          controller.enqueue(bytes.subarray(5));
          controller.close();
        }
      },
    }, { highWaterMark: 0 });
    result = await service.stage("fixture-session", artifactId, input);
  } else if (operation === "complete") {
    result = service.complete("fixture-session", artifactId);
  } else {
    throw new Error("Unknown fixture operation");
  }
  process.stdout.write(JSON.stringify(result));
} finally {
  db.close();
}
