import assert from "node:assert/strict";
import test from "node:test";
import { list, record } from "./model.ts";

test("reject proxy broker records before inspecting their shape", () => {
  let inspected = false;
  const value = new Proxy({ scope: null }, {
    getPrototypeOf(target) {
      inspected = true;
      return Reflect.getPrototypeOf(target);
    },
  });

  assert.throws(() => record(value, ["scope"]), /unavailable/);
  assert.equal(inspected, false);
});

test("reject proxy broker arrays before checking length or converting entries", () => {
  let lengthReads = 0;
  let converted = 0;
  const value = new Proxy([1, 2], {
    get(target, property, receiver) {
      if (property === "length") return ++lengthReads <= 2 ? 1 : 2;
      return Reflect.get(target, property, receiver);
    },
    ownKeys() {
      return ["0", "length"];
    },
  });

  assert.throws(() => list(value, 1, (entry) => {
    converted++;
    return entry;
  }), /unavailable/);
  assert.equal(lengthReads, 0);
  assert.equal(converted, 0);
});
