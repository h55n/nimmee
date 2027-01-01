import { setTimeout as delay } from "node:timers/promises";

export async function waitForCapacity(label, sample, pause = delay) {
  for (let attempt = 0; attempt <= 18; attempt++) {
    if (sample() === true) return;
    if (attempt < 18) await pause(5000);
  }
  throw new Error("Resource gate not met: " + label);
}
