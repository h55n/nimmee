import assert from "node:assert/strict";
import {performance} from "node:perf_hooks";
import {createSidebarLayout, createLocalPreferenceStore} from "./model.ts";

const data = new Map<string,string>();
let writes = 0;
const store = createLocalPreferenceStore({
  getItem: key => data.get(key) ?? null,
  setItem(key, value) { writes++; data.set(key, value); },
});
const model = createSidebarLayout({current: () => ({viewer:"fixture-viewer",workspace:"fixture-workspace",device:"fixture-device",revision:"r1"})}, store);
model.refresh();
const token = model.beginDrag(500, model.view().generation);
assert.ok(token !== null);
for (let i=0; i<30; i++) assert.equal(model.moveDrag(token,500+i),true);
const samples: number[] = [];
for (let i=0; i<301; i++) {
  const start=performance.now();
  assert.equal(model.moveDrag(token,500+(i%100)),true);
  samples.push(performance.now()-start);
}
assert.equal(writes,0);
assert.equal(model.cancelDrag(token),true);
assert.equal(writes,0);
samples.sort((a,b)=>a-b);
process.stdout.write(JSON.stringify({scope:"synthetic pure pointer preview, scope and bounded store rechecks; no DOM",samples:samples.length,
  medianMs:Number(samples[150].toFixed(4)),p95Ms:Number(samples[285].toFixed(4)),maxMs:Number(samples[300].toFixed(4)),writes})+"\n");
