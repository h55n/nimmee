import { performance } from "node:perf_hooks";
import { MailSearch, fingerprint } from "./index.ts";

const scope = Object.freeze({
  workspace: "fixture",
  host: "local",
  installation: "fixture",
  actor: "fixture",
  provider: "fixture",
  account: "bench",
  accountRevision: "1",
  authorityRevision: "1",
  visibilityRevision: "1",
  snapshotRevision: "1",
});
const rows = Array.from({ length: 128 }, (_, i) => {
  const mail = {
    subject: "Sample " + i,
    preview: "Synthetic bounded plain preview",
    previewTruncated: true,
    from: { name: "Example", address: "sender@example.test" },
    to: [],
    cc: [],
  };
  const descriptor = {
    folder: "inbox",
    thread: "t" + i,
    message: "m" + String(i).padStart(3, "0"),
    revision: "1",
    sentUtc: "2026-01-01T00:00:00.000Z",
    fingerprint: fingerprint(mail),
  };
  return { mail, descriptor };
});
const byId = new Map(rows.map((x) => [x.descriptor.message, x.mail]));
let reads = 0,
  pages = 0;
const broker = {
  current: () => scope,
  authorize: (s, routes) => ({ scope: s, granted: routes }),
  async page(s, token, limit) {
    pages++;
    const start = token === null ? 0 : Number(token);
    return {
      scope: s,
      token,
      next: start + limit < rows.length ? String(start + limit) : null,
      routes: rows.slice(start, start + limit).map((x) => x.descriptor),
    };
  },
  async read(s, route) {
    reads++;
    return byId.get(route.message);
  },
};
const svc = new MailSearch(broker, { timeoutMs: 10000 });
const samples = [];
for (let i = 0; i < 12; i++) {
  const t = performance.now();
  const result = await svc.search({
    account: "bench",
    limit: 50,
    text: "no such literal",
  });
  const elapsed = performance.now() - t;
  if (result.items.length !== 0 || result.truncated || result.cursor !== null)
    throw new Error("Unexpected benchmark result");
  if (i >= 2) samples.push(elapsed);
}
if (reads !== 12 * 128 || pages !== 12 * 4)
  throw new Error("Incorrect benchmark workload");
samples.sort((a, b) => a - b);
console.log(
  JSON.stringify({
    engine: process.version,
    workload: "128 authorized nonmatches in 4 in-memory pages; no I/O",
    warmup: 2,
    samples: samples.length,
    medianMs: +((samples[4] + samples[5]) / 2).toFixed(2),
    p95Ms: +samples[9].toFixed(2),
  }),
);
