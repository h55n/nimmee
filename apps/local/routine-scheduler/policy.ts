import { types } from 'node:util';
import { previewCalendar, type CalendarRule, type CalendarPreview } from '../../../packages/core/src/calendar-occurrences.ts';

export type MissedPolicy =
  | { kind: 'skip' }
  | { kind: 'latest'; graceSeconds: number }
  | { kind: 'catch-up'; graceSeconds: number; limit: number };

export type Schedule = { rule: CalendarRule; timeZone: string; missed: MissedPolicy };
export type DuePlan = { slots: number[]; skipped: { from: number; through: number } | null; next: number | null };

export const onTimeMs = 30_000;
const maxGraceSeconds = 7 * 24 * 60 * 60;
export const maxInstant = Date.UTC(10000, 0, 1) - 1;

export function checkedInstant(now: unknown): number {
  if (!Number.isSafeInteger(now) || typeof now !== 'number' || now < 0 || now > maxInstant)
    throw new RangeError('invalid_time');
  return now;
}

export function instantText(now: number): string {
  return new Date(now).toISOString();
}

function checkedPolicy(raw: unknown): MissedPolicy {
  if (typeof raw !== 'object' || raw === null || (Object.getPrototypeOf(raw) !== Object.prototype &&
    Object.getPrototypeOf(raw) !== null)) throw new RangeError('invalid_missed_policy');
  const p = raw as Record<string, unknown>, size = Reflect.ownKeys(p).length;
  if (p.kind === 'skip' && size === 1) return { kind: 'skip' };
  const graceSeconds = p.graceSeconds, limit = p.limit;
  if (typeof graceSeconds !== 'number' || !Number.isSafeInteger(graceSeconds) ||
      graceSeconds < onTimeMs / 1000 || graceSeconds > maxGraceSeconds) throw new RangeError('invalid_missed_policy');
  if (p.kind === 'latest' && size === 2 && Object.hasOwn(p, 'graceSeconds')) return { kind: 'latest', graceSeconds };
  if (p.kind === 'catch-up' && size === 3 && Object.hasOwn(p, 'graceSeconds') && Object.hasOwn(p, 'limit') &&
      typeof limit === 'number' && Number.isSafeInteger(limit) && limit >= 1 && limit <= 16)
    return { kind: 'catch-up', graceSeconds, limit };
  throw new RangeError('invalid_missed_policy');
}

function ruleSnapshot(raw: unknown): Record<string, unknown> {
  const invalid = (): never => { throw new RangeError('Unsupported or invalid calendar preview input'); };
  if (raw === null || typeof raw !== 'object' || types.isProxy(raw) || Array.isArray(raw)) return invalid();
  const prototype = Object.getPrototypeOf(raw);
  if (prototype !== Object.prototype && prototype !== null) return invalid();
  const keys = Reflect.ownKeys(raw);
  if (keys.length < 2 || keys.length > 4) return invalid();
  const detached: Record<string, unknown> = Object.create(null);
  for (const key of keys) {
    if (typeof key !== 'string') return invalid();
    const entry = Object.getOwnPropertyDescriptor(raw, key);
    if (!entry || !entry.enumerable || !Object.hasOwn(entry, 'value')) return invalid();
    const value: unknown = entry.value;
    if (typeof value !== 'string' && typeof value !== 'number') return invalid();
    detached[key] = value;
  }
  return detached;
}
export function reviewedSchedule(rule: unknown, timeZone: string, missed: unknown, now: number):
  { schedule: Schedule; preview: CalendarPreview } {
  const stableRule = ruleSnapshot(rule);
  const preview = previewCalendar(stableRule, timeZone, instantText(now));
  const checkedRule = JSON.parse(JSON.stringify(stableRule)) as CalendarRule;
  return { schedule: { rule: checkedRule, timeZone: preview.timeZone, missed: checkedPolicy(missed) }, preview };
}

export function nextSlot(s: Schedule, after: number): number | null {
  const head = previewCalendar(s.rule, s.timeZone, instantText(after)).occurrences[0];
  return head ? Date.parse(head.utc) : null;
}

function eligibleSlots(s: Schedule, from: number, now: number, limit: number): number[] {
  if (s.rule.kind === 'interval') {
    const anchor = Date.parse(s.rule.anchorUtc), step = s.rule.everySeconds * 1_000;
    const earliest = Math.max(0, Math.ceil((from - anchor) / step));
    const latest = Math.floor((now - anchor) / step);
    if (earliest > latest) return [];
    const first = Math.max(earliest, latest - limit + 1);
    return Array.from({ length: latest - first + 1 }, (_, n) => anchor + (first + n) * step);
  }
  const entries = previewCalendar(s.rule, s.timeZone, instantText(from - 1)).occurrences;
  return entries.map(o => Date.parse(o.utc)).filter(ms => ms <= now).slice(-limit);
}

export function planDue(verified: Schedule, firstDue: number, now: number): DuePlan {
  if (firstDue > now) return { slots: [], skipped: null, next: firstDue };
  const p = verified.missed;
  const grace = p.kind === 'skip' ? onTimeMs : p.graceSeconds * 1000;
  const limit = p.kind === 'catch-up' ? p.limit : 1;
  const slots = eligibleSlots(verified, Math.max(firstDue, now - grace), now, limit);
  const through = slots.length ? slots[0] - 1 : now;
  return { slots, skipped: through >= firstDue ? { from: firstDue, through } : null, next: nextSlot(verified, now) };
}
