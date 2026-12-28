import { performance } from "node:perf_hooks";
import { createCommandPalette } from "./model.ts";
const commands = Array.from({ length: 128 }, (_, index) => ({
  id: "cmd" + index, label: "Open command " + index, description: "Authorized synthetic navigation " + "review ".repeat(20),
  available: index % 4 !== 0, reason: index % 4 === 0 ? "Context blocked" : "",
}));
const snapshot = { scope: { viewer: "v", workspace: "w", revision: "r", context: "home" }, commands, shortcuts: true };
const model = createCommandPalette({ current: () => snapshot, async dispatch() {} });
model.refresh(); model.open();
const samples: number[] = [];
for (let i = 0; i < 1200; i++) {
  const before = performance.now();
  model.setQuery("review command " + i % 128);
  model.view();
  if (i >= 200) samples.push(performance.now() - before);
}
samples.sort((a, b) => a - b);
process.stdout.write(JSON.stringify({ commands: commands.length, samples: samples.length, medianMs: samples[499],
  p95Ms: samples[949] }) + "\n");
