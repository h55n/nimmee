import type { CalendarPreview } from '../../../packages/core/src/calendar-occurrences.ts';
import { checkedInstant, instantText, maxInstant, nextSlot, onTimeMs, planDue, reviewedSchedule, type Schedule } from './policy.ts';
import { RoutineDatabase, type Row } from './store.ts';

export type Authority = Readonly<{
  workspaceId: string;
  subjectId: string;
  revision: number;
  role: 'owner' | 'scheduler';
}>;

export type Broker = (scope: Authority) => boolean;
export type RoutineSpec = { rule: unknown; timeZone: string; missed: unknown };
export type Routine = { id: string; revision: number; enabled: boolean; nextDue: string | null; schedule: Schedule };
export type Queued = { cursor: number; revision: number; kind: 'queued' | 'late'; dueAt: string; recordedAt: string };
export type Skipped = { cursor: number; revision: number; kind: 'skipped'; firstDueAt: string; throughAt: string; recordedAt: string };
export type History = Queued | Skipped;
export type OccurrenceInspection = { occurrence: History; schedule: Schedule };
export type Tick =
  | { kind: 'paused' | 'not-due' | 'authority-changed' }
  | { kind: 'advanced'; queued: Queued[]; skipped: Skipped | null; nextDue: string | null };
type Internal = { workspace: string; owner: string; ownerRevision: number; dueMs: number | null; public: Routine };

const wireId = /^[^\u0000-\u001f\u007f\uD800-\uDFFF]+(?![\s\S])/u;

function id(value: unknown): string {
  if (typeof value !== 'string' || value.length > 512 || !wireId.test(value) || Array.from(value).length > 256)
    throw new TypeError('invalid_id');
  return value;
}

function number(value: unknown, min: number, max = Number.MAX_SAFE_INTEGER): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max)
    throw new TypeError('invalid_integer');
  return value;
}

function text(value: unknown): string {
  if (typeof value !== 'string') throw new Error('invalid_record');
  return value;
}

function at(value: number | null): string | null {
  return value === null ? null : instantText(value);
}

function item(r: Row): History {
  const cursor = number(r.number, 1), revision = number(r.revision_no, 1);
  const slot = checkedInstant(r.slot_ms), recorded = checkedInstant(r.at_ms);
  if (r.kind === 'queue') return {
    cursor, revision, kind: recorded - slot <= onTimeMs ? 'queued' : 'late',
    dueAt: instantText(slot), recordedAt: instantText(recorded),
  };
  if (r.kind === 'skipped') return {
    cursor, revision, kind: 'skipped', firstDueAt: instantText(slot),
    throughAt: instantText(checkedInstant(r.through_ms)), recordedAt: instantText(recorded),
  };
  throw new Error('invalid_record');
}

function storedFields(raw: unknown): Record<string, unknown> {
  const value: unknown = JSON.parse(text(raw));
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('invalid_record');
  return value as Record<string, unknown>;
}

function exactFields(value: Record<string, unknown>, ...fields: string[]): void {
  if (Object.keys(value).length !== fields.length || fields.some(key => !Object.hasOwn(value, key)))
    throw new Error('invalid_record');
}

function historicalSchedule(row: Row): Schedule {
  const rule = storedFields(row.rule), policy = storedFields(row.policy), timeZone = text(row.zone);
  if (timeZone.length > 100 || !/^[A-Za-z0-9_+./-]+$/.test(timeZone) || /^[+-]/.test(timeZone))
    throw new Error('invalid_record');
  const time = (value: unknown): string => {
    if (typeof value !== 'string' || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value)) throw new Error('invalid_record');
    return value;
  };
  const instant = (value: unknown): string => {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) ||
      instantText(checkedInstant(Date.parse(value))) !== value) throw new Error('invalid_record');
    return value;
  };
  let historicalRule: Schedule['rule'];
  switch (rule.kind) {
    case 'once': {
      exactFields(rule, 'kind', 'date', 'time');
      const date = text(rule.date);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('invalid_record');
      instant(date + 'T00:00:00.000Z');
      historicalRule = { kind: 'once', date, time: time(rule.time) };
      break;
    }
    case 'interval':
      exactFields(rule, 'kind', 'anchorUtc', 'everySeconds');
      historicalRule = { kind: 'interval', anchorUtc: instant(rule.anchorUtc), everySeconds: number(rule.everySeconds, 1, Math.floor(maxInstant / 1000)) };
      break;
    case 'weekly':
      exactFields(rule, 'kind', 'isoWeekday', 'time');
      historicalRule = { kind: 'weekly', isoWeekday: number(rule.isoWeekday, 1, 7), time: time(rule.time) };
      break;
    case 'monthly':
      exactFields(rule, 'kind', 'day', 'time');
      historicalRule = { kind: 'monthly', day: number(rule.day, 1, 31), time: time(rule.time) };
      break;
    case 'last-day':
      exactFields(rule, 'kind', 'time');
      historicalRule = { kind: 'last-day', time: time(rule.time) };
      break;
    case 'annual': {
      exactFields(rule, 'kind', 'month', 'day', 'time');
      const month = number(rule.month, 1, 12);
      historicalRule = { kind: 'annual', month, day: number(rule.day, 1, [31,29,31,30,31,30,31,31,30,31,30,31][month - 1]), time: time(rule.time) };
      break;
    }
    default: throw new Error('invalid_record');
  }
  let missed: Schedule['missed'];
  switch (policy.kind) {
    case 'skip':
      exactFields(policy, 'kind');
      missed = { kind: 'skip' };
      break;
    case 'latest':
      exactFields(policy, 'kind', 'graceSeconds');
      missed = { kind: 'latest', graceSeconds: number(policy.graceSeconds, onTimeMs / 1000, 604800) };
      break;
    case 'catch-up':
      exactFields(policy, 'kind', 'graceSeconds', 'limit');
      missed = { kind: 'catch-up', graceSeconds: number(policy.graceSeconds, onTimeMs / 1000, 604800), limit: number(policy.limit, 1, 16) };
      break;
    default: throw new Error('invalid_record');
  }
  return { rule: historicalRule, timeZone, missed };
}

export class RoutineScheduler {
  readonly #db: RoutineDatabase;
  readonly #clock: () => number;
  readonly #broker: Broker;

  constructor(path: string, options: { authorize: Broker; clock?: () => number }) {
    if (!options || typeof options.authorize !== 'function' ||
      (options.clock !== undefined && typeof options.clock !== 'function')) throw new TypeError('invalid_trusted_host');
    this.#clock = options.clock ?? Date.now;
    this.#broker = options.authorize;
    this.#db = new RoutineDatabase(path);
  }

  close(): void { this.#db.close(); }

  #scope(raw: Authority, role: Authority['role']): Authority {
    if (!raw || typeof raw !== 'object' || raw.role !== role) throw new Error('not_authorized');
    const scope = Object.freeze({
      workspaceId: id(raw.workspaceId), subjectId: id(raw.subjectId), revision: number(raw.revision, 0), role,
    });
    if (this.#broker(scope) !== true) throw new Error('not_authorized');
    return scope;
  }

  #ownerAuthorized(r: Internal): boolean {
    return this.#broker(Object.freeze({
      workspaceId: r.workspace, subjectId: r.owner, revision: r.ownerRevision, role: 'owner',
    })) === true;
  }

  #now(workspace: string, touch: boolean): number {
    const now = checkedInstant(this.#clock());
    const floor = this.#db.get('SELECT floor_ms FROM workspace_clock WHERE workspace=?', workspace);
    if (floor && number(floor.floor_ms, 0) > now) throw new Error('clock_regression');
    if (touch) this.#db.run(`INSERT INTO workspace_clock VALUES (?,?)
      ON CONFLICT(workspace) DO UPDATE SET floor_ms=excluded.floor_ms WHERE workspace_clock.floor_ms < excluded.floor_ms`, workspace, now);
    return now;
  }

  #find(workspace: string, routineId: string): Internal | undefined {
    const r = this.#db.get(`SELECT r.owner,r.revision_no,r.enabled,r.due_ms,v.owner_revision,v.rule,v.zone,v.policy
      FROM routine r JOIN revision v ON v.workspace=r.workspace AND v.routine=r.id AND v.number=r.revision_no
      WHERE r.workspace=? AND r.id=?`, workspace, routineId);
    if (!r) return;
    const dueMs = r.due_ms === null ? null : checkedInstant(r.due_ms);
    const schedule: Schedule = { rule: JSON.parse(text(r.rule)), timeZone: text(r.zone), missed: JSON.parse(text(r.policy)) };
    return { owner: text(r.owner), ownerRevision: number(r.owner_revision, 0), workspace, dueMs,
      public: { id: routineId, revision: number(r.revision_no, 1), enabled: r.enabled === 1, nextDue: at(dueMs), schedule } };
  }

  #owned(owner: Authority, routineId: string): Internal {
    const old = this.#find(owner.workspaceId, routineId);
    if (!old || old.owner !== owner.subjectId) throw new Error('routine_not_found');
    return old;
  }

  #revision(owner: Authority, old: Internal | undefined, routineId: string, schedule: Schedule,
    enabled: boolean, dueMs: number | null): Routine {
    const revision = old ? number(old.public.revision + 1, 2) : 1;
    const w = owner.workspaceId;
    this.#db.run('INSERT INTO revision VALUES (?,?,?,?,?,?,?)', w, routineId, revision, owner.revision,
      JSON.stringify(schedule.rule), schedule.timeZone, JSON.stringify(schedule.missed));
    if (old) this.#db.run('UPDATE routine SET revision_no=?,enabled=?,due_ms=? WHERE workspace=? AND id=?',
      revision, Number(enabled), dueMs, w, routineId);
    else this.#db.run('INSERT INTO routine VALUES (?,?,?,?,?,?)', w, routineId, owner.subjectId, revision, Number(enabled), dueMs);
    return { id: routineId, revision, enabled, nextDue: at(dueMs), schedule };
  }

  preview(ownerScope: Authority, spec: RoutineSpec): CalendarPreview {
    return this.#db.read(() => {
      const owner = this.#scope(ownerScope, 'owner');
      return reviewedSchedule(spec.rule, spec.timeZone, spec.missed, this.#now(owner.workspaceId, false)).preview;
    });
  }

  save(ownerScope: Authority, routineId: string, expectedRevision: number | null, spec: RoutineSpec, enabled: boolean): Routine {
    id(routineId);
    if (typeof enabled !== 'boolean') throw new TypeError('invalid_enabled');
    if (expectedRevision !== null) number(expectedRevision, 1);
    return this.#db.write(() => {
      const owner = this.#scope(ownerScope, 'owner');
      const old = this.#find(owner.workspaceId, routineId);
      if (old && old.owner !== owner.subjectId) throw new Error('routine_not_found');
      if ((old?.public.revision ?? null) !== expectedRevision) throw new Error('stale_revision');
      const now = this.#now(owner.workspaceId, true);
      const { schedule, preview } = reviewedSchedule(spec.rule, spec.timeZone, spec.missed, now);
      const due = preview.occurrences[0];
      return this.#revision(owner, old, routineId, schedule, enabled, enabled && due ? Date.parse(due.utc) : null);
    });
  }

  setEnabled(ownerScope: Authority, routineId: string, expectedRevision: number, enabled: boolean): Routine {
    id(routineId);
    number(expectedRevision, 1);
    if (typeof enabled !== 'boolean') throw new TypeError('invalid_enabled');
    return this.#db.write(() => {
      const owner = this.#scope(ownerScope, 'owner');
      const old = this.#owned(owner, routineId);
      if (old.public.revision !== expectedRevision) throw new Error('stale_revision');
      if (old.public.enabled === enabled && old.ownerRevision === owner.revision) return old.public;
      const now = this.#now(owner.workspaceId, true);
      return this.#revision(owner, old, routineId, old.public.schedule, enabled, enabled ? nextSlot(old.public.schedule, now) : null);
    });
  }

  get(ownerScope: Authority, routineId: string): Routine {
    id(routineId);
    return this.#db.read(() => this.#owned(this.#scope(ownerScope, 'owner'), routineId).public);
  }

  #append(r: Internal, slot: number, through: number | null, now: number): History | null {
    const { id, revision } = r.public;
    const result = this.#db.get(`INSERT INTO occurrence (workspace,routine,revision_no,slot_ms,through_ms,at_ms,kind)
      VALUES (?,?,?,?,?,?,?) ON CONFLICT(workspace,routine,kind,slot_ms) DO NOTHING RETURNING *`,
      r.workspace, id, revision, slot, through, now, through === null ? 'queue' : 'skipped');
    if (!result) return null;
    const history = item(result);
    if (history.kind !== 'skipped') this.#db.run('INSERT INTO outbox VALUES (?,?,?,?)', history.cursor, r.workspace, id, revision);
    return history;
  }

  tick(schedulerScope: Authority, routineId: string): Tick {
    id(routineId);
    return this.#db.write(() => {
      const host = this.#scope(schedulerScope, 'scheduler'), r = this.#find(host.workspaceId, routineId);
      if (!r) throw new Error('routine_not_found');
      if (!r.public.enabled) return { kind: 'paused' };
      if (!this.#ownerAuthorized(r)) return { kind: 'authority-changed' };
      const now = this.#now(host.workspaceId, true);
      if (r.dueMs === null || r.dueMs > now) return { kind: 'not-due' };
      const plan = planDue(r.public.schedule, r.dueMs, now);
      const skipped = plan.skipped ? this.#append(r, plan.skipped.from, plan.skipped.through, now) : null;
      if (skipped && skipped.kind !== 'skipped') throw new Error('invalid_skipped_state');
      const queued: Queued[] = [];
      for (const slot of plan.slots) {
        const queuedItem = this.#append(r, slot, null, now);
        if (!queuedItem) continue;
        if (queuedItem.kind === 'skipped') throw new Error('invalid_queue_state');
        queued.push(queuedItem);
      }
      this.#db.run('UPDATE routine SET due_ms=? WHERE workspace=? AND id=?', plan.next, host.workspaceId, routineId);
      return { kind: 'advanced', queued, skipped, nextDue: at(plan.next) };
    });
  }

  history(ownerScope: Authority, routineId: string, after = 0, limit = 64): History[] {
    id(routineId);
    number(after, 0);
    number(limit, 1, 128);
    return this.#db.read(() => {
      const owner = this.#scope(ownerScope, 'owner');
      this.#owned(owner, routineId);
      return this.#db.all('SELECT * FROM occurrence WHERE workspace=? AND routine=? AND number>? ORDER BY number LIMIT ?',
        owner.workspaceId, routineId, after, limit).map(item);
    });
  }

  inspectOccurrence(ownerScope: Authority, routineId: string, cursor: number): OccurrenceInspection {
    id(routineId);
    number(cursor, 1);
    return this.#db.read(() => {
      const currentOwner = (scope: Authority) => {
        try { return this.#scope(scope, 'owner'); }
        catch { throw new Error('not_authorized'); }
      };
      const owner = currentOwner(ownerScope);
      const row = this.#db.get(`SELECT o.number,o.revision_no,o.slot_ms,o.through_ms,o.at_ms,o.kind,
        CASE WHEN length(CAST(v.rule AS BLOB))<=512 THEN v.rule END AS rule,
        CASE WHEN length(CAST(v.zone AS BLOB))<=100 THEN v.zone END AS zone,
        CASE WHEN length(CAST(v.policy AS BLOB))<=256 THEN v.policy END AS policy
        FROM occurrence o
        JOIN revision v ON v.workspace=o.workspace AND v.routine=o.routine AND v.number=o.revision_no
        JOIN routine r ON r.workspace=o.workspace AND r.id=o.routine
        WHERE o.workspace=? AND o.routine=? AND o.number=? AND r.owner=?`,
        owner.workspaceId, routineId, cursor, owner.subjectId);
      let result: OccurrenceInspection | undefined;
      if (row) {
        try { result = { occurrence: item(row), schedule: historicalSchedule(row) }; }
        catch { result = undefined; }
      }
      currentOwner(owner);
      if (!row) throw new Error('occurrence_not_found');
      if (!result) throw new Error('invalid_record');
      return result;
    });
  }

  offerOutbox(schedulerScope: Authority, routineId: string, after = 0, limit = 64): Queued[] {
    id(routineId);
    number(after, 0);
    number(limit, 1, 128);
    return this.#db.read(() => {
      const host = this.#scope(schedulerScope, 'scheduler'), r = this.#find(host.workspaceId, routineId);
      if (!r) throw new Error('routine_not_found');
      if (!r.public.enabled || !this.#ownerAuthorized(r)) return [];
      this.#now(host.workspaceId, false);
      const rows = this.#db.all(`SELECT o.* FROM outbox q JOIN occurrence o ON o.number=q.number AND o.workspace=q.workspace AND o.routine=q.routine AND o.revision_no=q.revision_no
        WHERE q.workspace=? AND q.routine=? AND q.revision_no=? AND q.number>? ORDER BY q.number LIMIT ?`, host.workspaceId,
        routineId, r.public.revision, after, limit);
      return rows.map(row => {
        const event = item(row);
        if (event.kind === 'skipped') throw new Error('invalid_outbox');
        return event;
      });
    });
  }
}
