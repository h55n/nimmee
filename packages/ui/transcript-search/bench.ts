import { performance } from "node:perf_hooks";
import { createTranscriptSearch } from "./model.ts";
import type { ThreadScope } from "./model.ts";

const scope: ThreadScope = { viewer: "bench-viewer", workspace: "bench-workspace", thread: "bench-room", authorizationRevision: "1" };
const pages = 8;
const perPage = 100;
const iterations = 1000;
const alphabet = "A synthetic conversation string without real records. ";
const messages = Array.from({ length: pages * perPage }, (_, i) => ({
  id: String(i), text: alphabet.repeat(7) + " café " + (i % 2 ? "final marker" : "initial marker"),
}));
const start = performance.now();
const search = createTranscriptSearch(async (_, older) => {
  const page = Number(older ?? "0");
  const next = page + 1;
  return { scope, older: next < pages ? String(next) : null, messages: messages.slice(page * perPage, next * perPage) };
});
await search.connect(scope);
for (let i = 1; i < pages; i++) await search.loadOlder();
if (!search.view().completeHistory) throw new Error("Benchmark history did not load.");
const indexed = performance.now() - start;
const timings = [];
for (let i = 0; i < iterations; i++) {
  const start = performance.now();
  const query = i % 2 ? "café" : "final marker";
  if (!search.setQuery(query) || !search.view().matches.length) throw new Error("Search benchmark hit missing.");
  timings.push(performance.now() - start);
}
timings.sort((a, b) => a - b);
process.stdout.write(JSON.stringify({
  node: process.version, platform: process.platform, messages: messages.length,
  characters: messages.reduce((sum, item) => sum + item.text.length, 0),
  indexedMs: Number(indexed.toFixed(3)), iterations,
  queryMedianMs: Number(timings[Math.ceil(iterations * .5) - 1].toFixed(3)),
  queryP95Ms: Number(timings[Math.ceil(iterations * .95) - 1].toFixed(3)),
  source: "synthetic in-process pages; excludes rendering and network",
}) + "\n");
