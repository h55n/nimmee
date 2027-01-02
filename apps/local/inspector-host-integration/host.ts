import { types } from "node:util";
import { planSelection, type PlanSelection } from "../../../packages/ui/delegation-plan/presentation.ts";
import { selectionOf, type Selection as RoutineSelection } from "../../../packages/ui/routine-missed-preview/model.ts";
import type { TaskScope } from "../../../packages/ui/human-task-inspection/view.ts";
import type { HumanWork, History, Inspection } from "../human-work/index.ts";
import { id as humanId, ordinal, scope as humanScope } from "../human-work/spec.ts";
import type { PlanView, TaskDelegation } from "../task-delegation/index.ts";
import { previewSavedRoutineMissedRuns, type RoutineMissedPreview, type RoutinePreviewResolver } from "../routine-missed-preview/index.ts";
import type { RoutineScheduler } from "../routine-scheduler/index.ts";

export type Selection =
  | Readonly<{ kind: "plan"; selected: PlanSelection; version: number }>
  | Readonly<{ kind: "routine"; selected: RoutineSelection }>
  | Readonly<{ kind: "human"; selected: TaskScope; revision: number }>;

type DisplayTask = Pick<Inspection["task"], "taskId" | "ownerId" | "assigneeId" | "assigneeRevision" | "label" |
  "revision" | "generation" | "state" | "recordedAt" | "dueAt" | "reason">;
type HumanView = Readonly<{
  scope: TaskScope;
  inspection: Readonly<{ task: Readonly<DisplayTask>; overdue: boolean }>;
  history: readonly History[] | null;
}>;

export type Snapshot =
  | Readonly<{ kind: "plan"; value: Readonly<{ selection: PlanSelection; plan: PlanView }> }>
  | Readonly<{ kind: "routine"; value: Readonly<{ selection: RoutineSelection; preview: RoutineMissedPreview }> }>
  | Readonly<{ kind: "human"; value: HumanView }>;

type NativeReads = Readonly<{
  currentSelection: () => Selection | null;
  delegation: Pick<TaskDelegation, "inspect">;
  scheduler: RoutineScheduler;
  authorizeRoutine: RoutinePreviewResolver;
  humanWork: Pick<HumanWork, "inspect" | "history">;
}>;

type ReadCapability = Readonly<{ selection: Selection; read: () => Snapshot | null }>;
const unavailable = () => new Error("Selected inspector unavailable");

function exact(raw: unknown, keys: readonly string[]): Record<string, unknown> {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw) || types.isProxy(raw) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(raw)) || Reflect.ownKeys(raw).length !== keys.length) throw unavailable();
  const result: Record<string, unknown> = Object.create(null);
  for (const key of keys) {
    const field = Object.getOwnPropertyDescriptor(raw, key);
    if (!field?.enumerable || !Object.hasOwn(field, "value")) throw unavailable();
    result[key] = field.value;
  }
  return result;
}

function variant(raw: unknown): unknown {
  if (raw === null || typeof raw !== "object" || types.isProxy(raw)) throw unavailable();
  return Object.getOwnPropertyDescriptor(raw, "kind")?.value;
}

function integer(value: unknown, lower: number, upper = Number.MAX_SAFE_INTEGER): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < lower || value > upper) throw unavailable();
  return value;
}

function validPlan(raw: unknown): PlanSelection {
  return planSelection(exact(raw, ["workspaceId", "hostId", "actorId", "authorizationRevision", "policyRevision", "roomId", "rootId", "planId"]));
}

function validRoutine(raw: unknown): RoutineSelection {
  const v = exact(raw, ["binding", "sampleUtc"]);
  const binding = exact(v.binding, ["workspaceId", "subjectId", "schedulerRef", "routineId", "expectedRevision", "authorizationRevision", "policyRevision"]);
  const selected = selectionOf({ binding, sampleUtc: v.sampleUtc });
  if (!selected) throw unavailable();
  return selected;
}

function validHuman(raw: unknown): TaskScope {
  const v = exact(raw, ["workspaceId", "actorId", "membershipRevision", "policyRevision", "taskId"]);
  return Object.freeze({ workspaceId: humanId(v.workspaceId), actorId: humanId(v.actorId),
    membershipRevision: ordinal(v.membershipRevision), policyRevision: ordinal(v.policyRevision), taskId: humanId(v.taskId) });
}

function selectionOfCurrent(raw: unknown): Selection {
  const kind = variant(raw);
  if (kind === "plan") {
    const v = exact(raw, ["kind", "selected", "version"]);
    return Object.freeze({ kind, selected: validPlan(v.selected), version: integer(v.version, 0, 8) });
  }
  if (kind === "routine") {
    const v = exact(raw, ["kind", "selected"]);
    return Object.freeze({ kind, selected: validRoutine(v.selected) });
  }
  if (kind === "human") {
    const v = exact(raw, ["kind", "selected", "revision"]);
    return Object.freeze({ kind, selected: validHuman(v.selected), revision: integer(v.revision, 1) });
  }
  throw unavailable();
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

function pickTask(t: Inspection["task"]): Readonly<DisplayTask> {
  return Object.freeze({ taskId: t.taskId, ownerId: t.ownerId, assigneeId: t.assigneeId, assigneeRevision: t.assigneeRevision,
    label: t.label, revision: t.revision, generation: t.generation, state: t.state, recordedAt: t.recordedAt,
    dueAt: t.dueAt, reason: t.reason });
}

function exactHistory(history: History[], current: Readonly<DisplayTask>, after: number): readonly History[] {
  if (history.length !== current.revision - after || history.length > 64) throw unavailable();
  let previous: History | undefined;
  const result = history.map(row => {
    if (row.revision !== (previous?.revision ?? after) + 1 ||
        !Number.isSafeInteger(row.generation) || row.generation < 1 || row.generation > row.revision || row.generation > current.generation ||
        (previous && (row.generation < previous.generation || row.generation > previous.generation + 1))) throw unavailable();
    previous = Object.freeze({ revision: row.revision, generation: row.generation, state: row.state, recordedAt: row.recordedAt });
    return previous;
  });
  if (!previous || previous.revision !== current.revision || previous.generation !== current.generation ||
      previous.state !== current.state || previous.recordedAt !== current.recordedAt) throw unavailable();
  return Object.freeze(result);
}

export function createInspectorHost(reads: NativeReads) {
  let epoch = 0, connected = true;

  function retire() { epoch++; }
  function connection(value: boolean) {
    connected = value === true;
    retire();
  }
  function begin(): ReadCapability | null {
    retire();
    const opened = epoch;
    const current = () => connected && epoch === opened;
    if (!current()) return null;
    let selection: Selection;
    try {
      selection = selectionOfCurrent(reads.currentSelection());
      if (!current()) return null;
    } catch { return null; }

    function fence() {
      if (!current()) throw unavailable();
      const fresh = selectionOfCurrent(reads.currentSelection());
      if (!current() || !same(selection, fresh)) throw unavailable();
    }

    function inspectPlan(s: Extract<Selection, {kind:"plan"}>): Snapshot {
      const { workspaceId, hostId, actorId, authorizationRevision, policyRevision, roomId, rootId, planId } = s.selected;
      const scope = { workspaceId, hostId, actorId, authorizationRevision, policyRevision };
      const observe = () => {
        const result = reads.delegation.inspect(scope, rootId, planId);
        if (result.roomId !== roomId || result.rootId !== rootId || result.id !== planId || result.version !== s.version) throw unavailable();
        return result;
      };
      const initial = observe();
      fence();
      const plan = observe();
      if (!same(initial, plan)) throw unavailable();
      return Object.freeze({ kind: "plan", value: Object.freeze({ selection: s.selected, plan }) });
    }

    function inspectHuman(s: Extract<Selection, {kind:"human"}>): Snapshot {
      const { workspaceId, actorId, membershipRevision, policyRevision, taskId } = s.selected;
      const scope = humanScope({ workspaceId, actorId, membershipRevision, policyRevision });
      const observe = () => {
        const result = reads.humanWork.inspect(scope, taskId);
        if (!result || result.task.taskId !== taskId || result.task.revision !== s.revision ||
            (result.task.ownerId !== actorId && (result.task.assigneeId !== actorId || result.task.assigneeRevision !== membershipRevision))) throw unavailable();
        return result;
      };
      const initial = observe();
      const projected = pickTask(initial.task);
      const after = Math.max(0, projected.revision - 64);
      let history: readonly History[] | null = null;
      fence();
      if (projected.ownerId === actorId) {
        history = exactHistory(reads.humanWork.history(scope, taskId, after, 64), projected, after);
        fence();
      }
      const latest = observe();
      if (!same(initial.task, latest.task)) throw unavailable();
      return Object.freeze({ kind: "human", value: Object.freeze({ scope: s.selected,
        inspection: Object.freeze({ task: pickTask(latest.task), overdue: latest.overdue }), history }) });
    }

    function read(): Snapshot | null {
      try {
        fence();
        const snapshot: Snapshot = selection.kind === "plan" ? inspectPlan(selection)
          : selection.kind === "human" ? inspectHuman(selection)
          : Object.freeze({ kind: "routine", value: Object.freeze({ selection: selection.selected, preview: previewSavedRoutineMissedRuns(reads.scheduler,
            selection.selected.binding, selection.selected.sampleUtc, request => {
              fence();
              return reads.authorizeRoutine(request);
            }) }) });
        fence();
        return snapshot;
      } catch {
        if (epoch === opened) retire();
        return null;
      }
    }
    return Object.freeze({ selection, read });
  }
  return Object.freeze({ begin, retire, connection, revoke: () => connection(false) });
}
