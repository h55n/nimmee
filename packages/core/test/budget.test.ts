import { test } from "node:test";
import assert from "node:assert/strict";
import { admit, calendarMonthWindow, estimateMicroUsd, weeklyWindow } from "../src/budget.ts";

test("token rates produce exact micro-USD charges", () => {
  assert.equal(estimateMicroUsd([
    { units: 5000, microUsdPerMillionUnits: 300000 },
    { units: 500, microUsdPerMillionUnits: 1200000 },
  ]), 2100);
  assert.equal(estimateMicroUsd([
    { units: 5000, microUsdPerMillionUnits: 1320000 },
    { units: 500, microUsdPerMillionUnits: 3960000 },
  ]), 8580);
});

test("round once per charge and reserve every attempt", () => {
  const line = { units: 1, microUsdPerMillionUnits: 400000 };
  assert.equal(estimateMicroUsd([line, line], 3), 3);
  assert.equal(estimateMicroUsd([line, line, line]), 2);
  assert.throws(() => estimateMicroUsd([]), RangeError);
  assert.throws(() => estimateMicroUsd([line], 0), RangeError);
  for (const rate of [-1, NaN, Infinity, 0.1]) {
    assert.throws(() => estimateMicroUsd([{ ...line, microUsdPerMillionUnits: rate }]), RangeError);
  }
  assert.throws(() => estimateMicroUsd([{ ...line, units: Number.MAX_SAFE_INTEGER }], 3), RangeError);
});

test("Sunday ends the UTC week and Monday starts a new one across years", () => {
  const monday = Date.UTC(2024, 0, 1);
  assert.deepEqual(weeklyWindow(monday - 1), { startMs: Date.UTC(2023, 11, 25), endMs: monday });
  assert.deepEqual(weeklyWindow(monday), { startMs: monday, endMs: Date.UTC(2024, 0, 8) });
});

test("calendar months include leap day and roll over at UTC midnight", () => {
  const march = Date.UTC(2024, 2, 1);
  assert.deepEqual(calendarMonthWindow(march - 1), { startMs: Date.UTC(2024, 1, 1), endMs: march });
  assert.equal(calendarMonthWindow(march).startMs, march);
  assert.throws(() => calendarMonthWindow(NaN), RangeError);
});

test("admission honors the tighter balance and never restores monthly spend at weekly reset", () => {
  const budget = { plan: "free", weeklyUsed: 49999, monthlyUsed: 150000 } as const;
  const denied = { allowed: false, reason: "insufficient-funds" };
  assert.deepEqual(admit(budget, 1), { allowed: true, included: 1, prepaid: 0 });
  assert.deepEqual(admit(budget, 2), denied);
  assert.deepEqual(admit({ ...budget, weeklyUsed: 0, monthlyUsed: 200000 }, 1), denied);
  assert.throws(() => admit(budget, -1), RangeError);
  assert.throws(() => admit({ ...budget, weeklyUsed: NaN }, 1), RangeError);
});

test("overage requires consent, remaining cap and prepaid funds", () => {
  const overage = { consent: true, monthlyCap: 10, monthlyUsed: 6, prepaidBalance: 4 };
  const budget = { plan: "pro", weeklyUsed: 1249999, monthlyUsed: 1249999, overage } as const;
  assert.deepEqual(admit(budget, 5), { allowed: true, included: 1, prepaid: 4 });
  for (const change of [{ consent: false }, { prepaidBalance: 3 }, { monthlyUsed: 7 }]) {
    assert.equal(admit({ ...budget, overage: { ...overage, ...change } }, 5).allowed, false);
  }
});
