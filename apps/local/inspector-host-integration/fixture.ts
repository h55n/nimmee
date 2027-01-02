import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { TaskDelegation, type Broker as PlanBroker } from "../task-delegation/index.ts";
import type { Root, Scope as PlanScope } from "../task-delegation/spec.ts";
import { HumanWork, type Broker as HumanBroker } from "../human-work/index.ts";
import type { Scope as HumanScope } from "../human-work/spec.ts";
import { RoutineScheduler, type Authority, type RoutineSpec } from "../routine-scheduler/index.ts";
import type { RoutinePreviewResolver } from "../routine-missed-preview/index.ts";
import { createInspectorHost, type Selection } from "./host.ts";

export const choices = ["plan", "routine", "human-owner", "human-assignee"] as const;
export type Choice = typeof choices[number];
export const privateCanary = "synthetic-evidence-ref-not-for-browser";
const workspaceId = "fixture-workspace", roomId = "fixture-room", policyRevision = "2";
const actorId = "fixture-owner", workerId = "fixture-worker", replacementId = "fixture-replacement", rootId = "fixture-root", taskId = "fixture-human-task";
const clock = Date.parse("2027-01-01T10:00:00.000Z");
const stamp = (minutes: number) => new Date(clock + minutes * 60_000).toISOString();
const owner: HumanScope = { workspaceId, actorId, membershipRevision: "1", policyRevision };
const worker: HumanScope = { ...owner, actorId: workerId };
const planScope: PlanScope = { workspaceId, hostId: "fixture-host", actorId, authorizationRevision: "1", policyRevision };
const root: Root = { workspaceId, hostId: planScope.hostId, rootId, roomId, requesterId: actorId, rootAgentId: "fixture-coordinator",
  policyRevision, deadlineMs: Date.parse(stamp(120)), maxDepth: 2, maxFanout: 3, maxChildren: 4, allowedReads: [] };
const authority: Authority = { workspaceId, subjectId: actorId, revision: 1, role: "owner" };
const routineId = "fixture-opening-review";
const rule: RoutineSpec = { timeZone: "UTC", rule: { kind: "interval", anchorUtc: stamp(0), everySeconds: 60 },
  missed: { kind: "catch-up", graceSeconds: 600, limit: 3 } };
const brief = "Review the sample opening checklist. Treat <b>fixture markup</b> as text.";

export function makeFixture() {
  const dir = mkdtempSync(join(tmpdir(), "nimmee-inspector-"));
  const files = ["plan", "routine", "human"].map(name => join(dir, name + ".sqlite"));
  let current: Selection | null = null, allowed = true;
  let onPlanRead: (() => void) | undefined, afterHistory: (() => void) | undefined;
  let humanReads = 0, historyReads = 0, planReads = 0, routineFences = 0;
  let nativePlan: TaskDelegation | undefined, nativeHuman: HumanWork | undefined, nativeScheduler: RoutineScheduler | undefined;
  try {
    const planBroker: PlanBroker = {
      currentRoot: (scope, id) => allowed && id === rootId && scope.workspaceId === workspaceId &&
        scope.hostId === planScope.hostId && scope.policyRevision === policyRevision && scope.authorizationRevision === "1" ? root : null,
      admit: (_scope, request) => ({ workspaceId, hostId: planScope.hostId, rootId, roomId, requesterId: actorId,
        recipientId: request.recipientId, policyRevision, available: true, ancestors: [{ id: rootId, agentId: root.rootAgentId },
          ...(request.parentId === rootId ? [] : [{ id: child.childId, agentId: "fixture-reviewer" }])], snapshots: [] }),
      inspect: () => { planReads++; onPlanRead?.(); return allowed; },
      clock: () => clock,
    };
    const humanBroker: HumanBroker = {
      currentTask: (s, id) => allowed && id === taskId && s.workspaceId === workspaceId && s.membershipRevision === "1" &&
        s.policyRevision === policyRevision && [actorId, workerId].includes(s.actorId) ?
          { ...s, taskId, roomId, ownerId: actorId, requesterId: actorId, sourceRevision: "1" } : null,
      currentHuman: (_s, a, id) => [workerId, replacementId].includes(id) ? { workspaceId, roomId: a.roomId, id, membershipRevision: "1",
        policyRevision, principal: "human", active: true, eligible: true } : null,
      evidence: (_s, _a, _id, refs) => allowed && refs.every(ref => ref === privateCanary),
      clock: () => clock,
    };
    const delegation = nativePlan = new TaskDelegation(files[0]!, planBroker);
    delegation.registerRoot(planScope, rootId);
    const child = delegation.admit({ ...planScope, actorId: root.rootAgentId }, { rootId, parentId: rootId, expectedVersion: 0,
      recipientId: "fixture-reviewer", key: "fixture-plan", deadlineMs: Date.parse(stamp(60)), brief, requestedReads: [] });
    const scheduler = nativeScheduler = new RoutineScheduler(files[1]!, { authorize: s => allowed && s.workspaceId === workspaceId &&
      s.subjectId === actorId && s.revision === 1 && s.role === "owner", clock: () => clock });
    scheduler.save(authority, routineId, null, rule, true);
    const human = nativeHuman = new HumanWork(files[2]!, humanBroker);
    human.execute(owner, { kind: "offer", taskId, key: "fixture-offer", expected: null, generation: null, assigneeId: workerId,
      label: "Review the sample display labels", dueAt: stamp(45), evidence: [privateCanary] });
    human.execute(worker, { kind: "accept", taskId, key: "fixture-accept", expected: 1, generation: 1 });

    let humanRevision = 2, routineRevision = 1, planVersion = 0;
    const selection = (choice: Choice): Selection => choice === "plan"
      ? { kind: "plan", selected: { ...planScope, roomId, rootId, planId: child.childId }, version: planVersion }
      : choice === "routine" ? { kind: "routine", selected: { binding: { workspaceId, subjectId: actorId, schedulerRef: "fixture-scheduler",
        routineId, expectedRevision: routineRevision, authorizationRevision: 1, policyRevision: 2 }, sampleUtc: stamp(7) } }
      : { kind: "human", selected: { ...(choice === "human-owner" ? owner : worker), taskId }, revision: humanRevision };
    const authorizeRoutine: RoutinePreviewResolver = request => {
      routineFences++;
      if (!allowed || current?.kind !== "routine") return null;
      return { ...current.selected, scheduler, allowed: request.scheduler === scheduler };
    };
    const host = createInspectorHost({ currentSelection: () => current, scheduler, authorizeRoutine, delegation,
      humanWork: {
        inspect(scope, id) { humanReads++; return human.inspect(scope, id); },
        history(scope, id, after, limit) { historyReads++; const result = human.history(scope, id, after, limit); afterHistory?.(); return result; },
      },
    });
    type Opened = NonNullable<ReturnType<typeof host.begin>> & Readonly<{
      refreshSelected: (kind: "human" | "plan") => Opened | null;
      retireSelected: () => void;
    }>;
    function open(bound: Selection | null): Opened | null {
      current = bound;
      const capability = host.begin();
      if (!bound || !capability) return null;
      return Object.freeze({ ...capability, refreshSelected: kind => {
        if (current !== bound || bound.kind !== kind) return null;
        current = null;
        if (!allowed) return open(null);
        return open(bound.kind === "human" ? { ...bound, revision: humanRevision } : { ...bound, version: planVersion });
      }, retireSelected: () => {
        if (current !== bound) return;
        current = null;
        host.retire();
      } });
    }

    return {
      host, files, selection,
      choose(choice: Choice) { return open(allowed ? selection(choice) : null); },
      replaceSelection(raw: Selection | null) { current = raw; },
      deny(value: boolean) { allowed = !value; },
      lose() { current = null; host.connection(false); },
      reconnect() { current = null; host.connection(true); },
      revoke() { allowed = false; current = null; host.revoke(); },
      clear() { current = null; host.retire(); },
      mutatePlan() {
        planVersion = delegation.admit({ ...planScope, actorId: "fixture-reviewer" }, {
          rootId, parentId: child.childId, expectedVersion: planVersion, recipientId: "fixture-next-reviewer-" + planVersion,
          key: "fixture-plan-transition-" + planVersion, deadlineMs: Date.parse(stamp(45)), brief: "Review one synthetic label.",
          requestedReads: [],
        }).parentVersion;
      },
      mutateHuman() {
        const base = { taskId, key: "fixture-transition-" + humanRevision, expected: humanRevision, generation: 1 };
        const next = humanRevision % 2 === 0
          ? human.execute(worker, { ...base, kind: "block", reason: "waiting-input" })
          : human.execute(worker, { ...base, kind: "accept" });
        humanRevision = next.revision;
      },
      reassignHuman() {
        humanRevision = human.execute(owner, { kind: "reassign", taskId, key: "fixture-reassign", expected: humanRevision,
          generation: 1, assigneeId: replacementId, dueAt: stamp(45), evidence: [privateCanary] }).revision;
      },
      mutateRoutine() { routineRevision = scheduler.save(authority, routineId, routineRevision, rule, false).revision; },
      onPlanRead(fn: typeof onPlanRead) { onPlanRead = fn; },
      afterHistory(fn: typeof afterHistory) { afterHistory = fn; },
      reads: () => ({ planReads, humanReads, historyReads, routineFences }),
      rows() {
        return files.map(file => {
          const db = new DatabaseSync(file, { readOnly: true });
          try {
            const names = db.prepare("SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name").all();
            return names.map(({ name }) => [name, db.prepare('SELECT * FROM "' + String(name).replaceAll('"', '""') + '"').all()]);
          } finally { db.close(); }
        });
      },
      close() {
        host.revoke();
        try { delegation.close(); } finally {
          try { scheduler.close(); } finally { try { human.close(); } finally { rmSync(dir, { recursive: true, force: true }); } }
        }
      },
    };
  } catch (error) {
    try { nativePlan?.close(); } finally {
      try { nativeScheduler?.close(); } finally { try { nativeHuman?.close(); } finally { rmSync(dir, { recursive: true, force: true }); } }
    }
    throw error;
  }
}
