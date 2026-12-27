// Pure preview only. This code neither authorizes nor claims a scheduled run.
export type CalendarRule =
  | { kind: 'once'; date: string; time: string }
  | { kind: 'interval'; anchorUtc: string; everySeconds: number }
  | { kind: 'weekly'; isoWeekday: number; time: string }
  | { kind: 'monthly'; day: number; time: string }
  | { kind: 'last-day'; time: string }
  | { kind: 'annual'; month: number; day: number; time: string };

export interface Occurrence {
  utc: string;
  local: string; // ISO local timestamp without offset; offsetSeconds identifies the instant.
  offsetSeconds: number;
}
export interface CalendarPreview {
  timeZone: string;
  gaps: 'skip';
  folds: 'earlier';
  occurrences: Occurrence[];
}

const dayMs = 86_400_000;
const minUtc = Date.UTC(1970, 0, 1);
const maxUtc = Date.UTC(10000, 0, 1) - 1;
const timePattern = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const datePattern = /^\d{4}-\d{2}-\d{2}$/;
const instantPattern = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

function invalid(): never { throw new RangeError('Unsupported or invalid calendar preview input'); }
function instant(value: unknown): number {
  if (typeof value !== 'string' || value.length !== 24 || !instantPattern.test(value)) return invalid();
  const ms = Date.parse(value);
  if (!Number.isFinite(ms) || ms < minUtc || ms > maxUtc || new Date(ms).toISOString() !== value) return invalid();
  return ms;
}
function date(value: unknown): string {
  if (typeof value !== 'string' || value.length !== 10 || !datePattern.test(value)) return invalid();
  instant(value + 'T00:00:00.000Z');
  return value;
}
function time(value: unknown): string {
  if (typeof value !== 'string' || value.length !== 5 || !timePattern.test(value)) return invalid();
  return value;
}
function integer(value: unknown, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) return invalid();
  return value;
}
function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}
function decode(raw: unknown): CalendarRule {
  if (raw === null || typeof raw !== 'object' || (Object.getPrototypeOf(raw) !== Object.prototype &&
      Object.getPrototypeOf(raw) !== null)) return invalid();
  const r = raw as Record<string, unknown>;
  const keys = (...fields: string[]) => {
    const allowed = ['kind', ...fields];
    if (Reflect.ownKeys(r).length !== allowed.length || allowed.some(k => !Object.hasOwn(r, k))) invalid();
  };
  switch (r.kind) {
    case 'once':
      keys('date', 'time'); return { kind: 'once', date: date(r.date), time: time(r.time) };
    case 'interval':
      keys('anchorUtc', 'everySeconds'); instant(r.anchorUtc);
      return { kind: 'interval', anchorUtc: r.anchorUtc as string, everySeconds: integer(r.everySeconds, 1, Math.floor(maxUtc / 1000)) };
    case 'weekly':
      keys('isoWeekday', 'time'); return { kind: 'weekly', isoWeekday: integer(r.isoWeekday, 1, 7), time: time(r.time) };
    case 'monthly':
      keys('day', 'time'); return { kind: 'monthly', day: integer(r.day, 1, 31), time: time(r.time) };
    case 'last-day':
      keys('time'); return { kind: 'last-day', time: time(r.time) };
    case 'annual': {
      keys('month', 'day', 'time');
      const month = integer(r.month, 1, 12);
      return { kind: 'annual', month, day: integer(r.day, 1, daysInMonth(2000, month)), time: time(r.time) };
    }
    default: return invalid();
  }
}

function zoneFormatter(zone: unknown): Intl.DateTimeFormat {
  if (typeof zone !== 'string' || zone.length < 1 || zone.length > 100 || /^[+-]/.test(zone)) return invalid();
  return new Intl.DateTimeFormat('en-US-u-nu-latn', { timeZone: zone, timeZoneName: 'longOffset', hour: '2-digit' });
}
function offsetSeconds(fmt: Intl.DateTimeFormat, ms: number): number {
  const name = fmt.formatToParts(ms).find(p => p.type === 'timeZoneName')?.value;
  if (name === 'GMT') return 0;
  const m = /^GMT([+-])(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(name ?? '');
  if (!m) throw new RangeError('Runtime does not provide named time zone offsets');
  return (m[1] === '-' ? -1 : 1) * (+m[2] * 3600 + +m[3] * 60 + Number(m[4] ?? 0));
}
function localAt(fmt: Intl.DateTimeFormat, utc: number): Occurrence {
  const offset = offsetSeconds(fmt, utc);
  return { utc: new Date(utc).toISOString(), local: new Date(utc + offset * 1000).toISOString().slice(0, -1), offsetSeconds: offset };
}
// Named-zone offsets on both sides of a civil day cover transitions, including
// non-hour and international date-line jumps. Round-trip every candidate: a
// gap has none, a fold has two, and the order in UTC selects the earlier one.
function earlierWallTime(fmt: Intl.DateTimeFormat, wallMs: number): number | undefined {
  const offsets = new Set([-dayMs, 0, dayMs].map(delta => offsetSeconds(fmt, wallMs + delta)));
  let result: number | undefined;
  for (const s of offsets) {
    const utc = wallMs - s * 1000;
    if (offsetSeconds(fmt, utc) === s && (result === undefined || utc < result)) result = utc;
  }
  return result;
}
function* walls(rule: Exclude<CalendarRule, { kind: 'interval' }>, startMs: number): Generator<number> {
  const hour = Number(rule.time.slice(0, 2));
  const minute = Number(rule.time.slice(3));
  if (rule.kind === 'once') { yield Date.parse(rule.date + 'T' + rule.time + ':00.000Z'); return; }
  const start = new Date(startMs);
  const year = start.getUTCFullYear(), month0 = start.getUTCMonth();
  const midnight = Date.UTC(year, month0, start.getUTCDate(), hour, minute);
  // Jump by whole periods, not minutes or an unbounded scan. Even leap-day
  // previews across a non-leap century need fewer than 48 annual candidates.
  for (let n = 0; n < 48; n++) {
    if (rule.kind === 'weekly') {
      const isoDay = start.getUTCDay() || 7;
      yield midnight + (((rule.isoWeekday - isoDay + 7) % 7) + 7 * n) * dayMs;
    } else {
      const yearN = rule.kind === 'annual' ? year + n : year + Math.floor((month0 + n) / 12);
      const monthN = rule.kind === 'annual' ? rule.month : ((month0 + n) % 12) + 1;
      const last = daysInMonth(yearN, monthN);
      const day = rule.kind === 'last-day' ? last : rule.day;
      if (day <= last) yield Date.UTC(yearN, monthN - 1, day, hour, minute);
    }
  }
}

/** Next three occurrences strictly after afterUtc; a one-off may have zero or one.
 * Inputs use ISO years 1970–9999. Results stop at the end of that UTC range.
 * Calendar rules use local minute precision. Intervals retain their UTC anchor's
 * milliseconds. Only the schedule's explicit IANA zone and installed tzdata apply. */
export function previewCalendar(raw: unknown, timeZone: string, afterUtc: string): CalendarPreview {
  const rule = decode(raw), after = instant(afterUtc), fmt = zoneFormatter(timeZone);
  const preview: CalendarPreview = {
    timeZone: fmt.resolvedOptions().timeZone, gaps: 'skip', folds: 'earlier', occurrences: [],
  };
  if (rule.kind === 'interval') {
    const anchor = instant(rule.anchorUtc), step = rule.everySeconds * 1000;
    const index = Math.max(0, Math.floor((after - anchor) / step) + 1);
    for (let n = 0; n < 3; n++) {
      const utc = anchor + (index + n) * step;
      if (utc > maxUtc) break;
      preview.occurrences.push(localAt(fmt, utc));
    }
  } else {
    const localCursor = after + offsetSeconds(fmt, after) * 1000;
    for (const wallMs of walls(rule, localCursor - dayMs)) {
      const utc = earlierWallTime(fmt, wallMs);
      if (utc === undefined || utc <= after || utc > maxUtc) continue;
      preview.occurrences.push(localAt(fmt, utc));
      if (preview.occurrences.length === 3) break;
    }
  }
  return preview;
}
