import { performance } from "node:perf_hooks";
import { createComputerControl } from "./control.ts";
import type { Computer } from "./control.ts";

const iterations = 10_000;
const computer: Computer = {
  workspaceId: "bench-workspace", hostId: "bench-host", computerId: "bench-display",
  volume: "bench-volume", agentId: "bench-agent",
};
const broker = createComputerControl({
  computer,
  now: () => 1000,
  verify: (_, target, operation) => ({
    computer: target, role: "agent", principalId: computer.agentId, sessionId: "bench-session",
    operation, expiresAtMs: 2000,
  }),
  driver: {
    stopAgent: () => "stopped",
    suspendObservation: () => "suspended",
    drainInput: () => "drained",
    sendInput: (_, stamp) => ({ state: "settled", ticket: stamp }),
    readFrame() { return Uint8Array.of(1); },
  },
});
const status = broker.client.inspect("bench-access");
if (!status.ok) throw new Error("Benchmark control scope was not admitted.");
const ticket = status.value.ticket;
const payload = { kind: "click", x: 15, y: 40, button: "primary" };
for (let i = 0; i < 1000; i++) {
  const result = await broker.client.input("bench-access", ticket, payload);
  if (!result.ok) throw new Error("Warmup input was not admitted.");
}
const timings = [];
for (let i = 0; i < iterations; i++) {
  const started = performance.now();
  const result = await broker.client.input("bench-access", ticket, payload);
  if (!result.ok) throw new Error("Benchmark input was not admitted.");
  timings.push(performance.now() - started);
}
timings.sort((a, b) => a - b);
process.stdout.write(JSON.stringify({
  iterations, node: process.version, platform: process.platform,
  medianMs: Number(timings[Math.ceil(iterations * 0.50) - 1].toFixed(6)),
  p95Ms: Number(timings[Math.ceil(iterations * 0.95) - 1].toFixed(6)),
  driver: "synchronous synthetic sink; excludes OS input and remote video",
}) + "\n");
