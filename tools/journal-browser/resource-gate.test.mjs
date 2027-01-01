import assert from "node:assert/strict";
import test from "node:test";
import { waitForCapacity } from "./resource-gate.mjs";

test("starts only on a fresh passing sample", async () => {
  const samples = [false, false, true];
  const waits = [];
  await waitForCapacity("launch", () => samples.shift(), ms => waits.push(ms));
  assert.deepEqual(waits, [5000, 5000]);
  assert.equal(samples.length, 0);
});
test("persistent load fails within the budget and sampling errors propagate", async () => {
  let elapsed = 0;
  await assert.rejects(waitForCapacity("launch", () => false, ms => elapsed += ms), /Resource gate not met/);
  assert.equal(elapsed, 90000);
  await assert.rejects(waitForCapacity("launch", () => { throw Error("sample failed"); }), /sample failed/);
});
