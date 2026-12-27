export const MICRO_USD_PER_CREDIT = 500;

export const PLANS = {
  free: { monthlyUsd: 0, weeklyCredits: 100, monthlyCredits: 400, browserMinutes: 120, cloudAgents: 1, concurrentRuns: 1 },
  pro: { monthlyUsd: 19, weeklyCredits: 2500, monthlyCredits: 10000, browserMinutes: 1500, cloudAgents: 5, concurrentRuns: 3 },
  max: { monthlyUsd: 49, weeklyCredits: 7500, monthlyCredits: 30000, browserMinutes: 4500, cloudAgents: 15, concurrentRuns: 8 },
  ultra: { monthlyUsd: 99, weeklyCredits: 16000, monthlyCredits: 64000, browserMinutes: 9000, cloudAgents: 50, concurrentRuns: 20 },
} as const;

export type Plan = keyof typeof PLANS;

function count(value: number): number {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError("Expected a nonnegative safe integer");
  }
  return value;
}

export type ChargeLine = {
  units: number;
  microUsdPerMillionUnits: number;
};

/** Each attempt is a separate provider charge. Include all billable units in lines. */
export function estimateMicroUsd(lines: readonly ChargeLine[], attempts = 1): number {
  if (!lines.length || count(attempts) === 0) throw new RangeError("Missing charge or attempt");
  let total = 0n;
  for (const line of lines) {
    total += BigInt(count(line.units)) * BigInt(count(line.microUsdPerMillionUnits));
  }
  const perCharge = (total + 999999n) / 1000000n;
  return count(Number(perCharge * BigInt(attempts)));
}

export type Window = { startMs: number; endMs: number };

function utcMidnight(instantMs: number): Date {
  const date = new Date(instantMs);
  if (!Number.isSafeInteger(instantMs) || !Number.isFinite(date.getTime())) {
    throw new RangeError("Invalid UTC instant");
  }
  date.setUTCHours(0, 0, 0, 0);
  return date;
}

function window(startMs: number, endMs: number): Window {
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) throw new RangeError("Invalid window");
  return { startMs, endMs };
}

export function weeklyWindow(instantMs: number): Window {
  const date = utcMidnight(instantMs);
  const startMs = date.setUTCDate(date.getUTCDate() - (date.getUTCDay() + 6) % 7);
  return window(startMs, date.setUTCDate(date.getUTCDate() + 7));
}

export function calendarMonthWindow(instantMs: number): Window {
  const date = utcMidnight(instantMs);
  const startMs = date.setUTCDate(1);
  return window(startMs, date.setUTCMonth(date.getUTCMonth() + 1));
}

export type Budget = {
  plan: Plan;
  /** Include outstanding holds in both totals. */
  weeklyUsed: number;
  monthlyUsed: number;
  overage?: {
    consent: boolean;
    monthlyCap: number;
    monthlyUsed: number;
    prepaidBalance: number;
  };
};

export type Admission =
  | { allowed: true; included: number; prepaid: number }
  | { allowed: false; reason: "insufficient-funds" };

/** Amounts are integer micro-USD. Call inside the transaction that records the hold. */
export function admit(budget: Budget, cost: number): Admission {
  if (typeof budget.plan !== "string" || !Object.hasOwn(PLANS, budget.plan)) {
    throw new RangeError("Unknown plan");
  }
  const plan = PLANS[budget.plan];
  const weekly = plan.weeklyCredits * MICRO_USD_PER_CREDIT - count(budget.weeklyUsed);
  const monthly = plan.monthlyCredits * MICRO_USD_PER_CREDIT - count(budget.monthlyUsed);
  const included = Math.max(0, Math.min(count(cost), weekly, monthly));
  const prepaid = cost - included;
  if (prepaid > 0) {
    const extra = budget.overage;
    if (!extra || extra.consent !== true ||
        prepaid > count(extra.prepaidBalance) ||
        prepaid > count(extra.monthlyCap) - count(extra.monthlyUsed)) {
      return { allowed: false, reason: "insufficient-funds" };
    }
  }
  return { allowed: true, included, prepaid };
}
