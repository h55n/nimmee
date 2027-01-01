import type { PlanView } from "../../../apps/local/task-delegation/index.ts";

export type PlanSelection = Readonly<{ workspaceId: string; hostId: string; actorId: string; authorizationRevision: string; policyRevision: string; roomId: string; rootId: string; planId: string }>;
export type PlanPresentation = Readonly<{ kind: PlanView["kind"]; requesterId: string; agentId: string; parentId: string | null; depth: number; version: number; deadline: string; brief: string; readCount: number }>;
const selectionKeys = ["workspaceId", "hostId", "actorId", "authorizationRevision", "policyRevision", "roomId", "rootId", "planId"] as const;
const planKeys = ["id", "parentId", "agentId", "depth", "version", "deadlineMs", "brief", "requestedReads", "rootId", "roomId", "requesterId", "kind"] as const;
const idRule = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,95}(?![\s\S])/u;
const controls = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\uD800-\uDFFF]/u;
function record<K extends string>(value: unknown, keys: readonly K[]): Record<K, unknown> {
  if (!value || typeof value !== "object" || ![Object.prototype, null].includes(Object.getPrototypeOf(value)) || Reflect.ownKeys(value).length !== keys.length) throw new TypeError("Invalid display record");
  const result = Object.create(null) as Record<K, unknown>;
  for (const key of keys) {
    const property = Object.getOwnPropertyDescriptor(value, key);
    if (!property || !property.enumerable || !("value" in property)) throw new TypeError("Invalid display data");
    result[key] = property.value;
  }
  return result;
}
function id(value: unknown): string {
  if (typeof value !== "string" || !idRule.test(value)) throw new TypeError("Invalid display identifier");
  return value;
}
function integer(value: unknown, maximum: number): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0 || value > maximum) throw new TypeError("Invalid display number");
  return value;
}
export function planSelection(input: unknown): PlanSelection {
  const raw = record(input, selectionKeys);
  return Object.freeze({ workspaceId: id(raw.workspaceId), hostId: id(raw.hostId), actorId: id(raw.actorId), authorizationRevision: id(raw.authorizationRevision), policyRevision: id(raw.policyRevision), roomId: id(raw.roomId), rootId: id(raw.rootId), planId: id(raw.planId) });
}
export function presentPlan(expected: PlanSelection, input: unknown): PlanPresentation | undefined {
  try {
    const selected = planSelection(expected);
    const envelope = record(input, ["selection", "plan"]);
    const actual = planSelection(envelope.selection);
    if (!selectionKeys.every(key => actual[key] === selected[key])) return undefined;
    const raw = record(envelope.plan, planKeys);
    if (!Object.isFrozen(envelope.plan)) return undefined;
    const planId = id(raw.id), rootId = id(raw.rootId), roomId = id(raw.roomId), requesterId = id(raw.requesterId), agentId = id(raw.agentId);
    if (planId !== selected.planId || rootId !== selected.rootId || roomId !== selected.roomId || requesterId === agentId) return undefined;
    const depth = integer(raw.depth, 8), version = integer(raw.version, 8), deadline = new Date(integer(raw.deadlineMs, Date.UTC(10000, 0, 1) - 1)).toISOString();
    const parentId = raw.parentId === null ? null : id(raw.parentId);
    const kind = raw.kind;
    const brief = raw.brief;
    if (typeof brief !== "string" || brief.length > 4096 || controls.test(brief) || Array.from(brief).length > 2048) return undefined;
    if (kind === "anchor") {
      if (planId !== rootId || parentId !== null || depth !== 0 || brief !== "") return undefined;
    } else if (kind === "offer") {
      if (planId === rootId || parentId === null || parentId === planId || depth < 1 || (depth === 1) !== (parentId === rootId) || !brief.trim()) return undefined;
    } else return undefined;
    const reads = raw.requestedReads;
    if (!Array.isArray(reads) || Object.getPrototypeOf(reads) !== Array.prototype || !Object.isFrozen(reads) || reads.length > 16 || Reflect.ownKeys(reads).length !== reads.length + 1) return undefined;
    const unique = new Set<string>();
    for (let i = 0; i < reads.length; i++) {
      const property = Object.getOwnPropertyDescriptor(reads, String(i));
      if (!property || !("value" in property) || !Object.isFrozen(property.value)) return undefined;
      const read = record(property.value, ["operation", "accountId", "resourceId", "targetId"]);
      if (read.operation !== "history.read") return undefined;
      const key = JSON.stringify([id(read.accountId), id(read.resourceId), id(read.targetId)]);
      if (unique.has(key)) return undefined;
      unique.add(key);
    }
    return Object.freeze({ kind, requesterId, agentId, parentId, depth, version, deadline, brief, readCount: reads.length });
  } catch { return undefined; }
}
