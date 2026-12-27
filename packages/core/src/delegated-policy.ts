// A private, pure necessary check on an authority snapshot. A match is not an approval or bearer grant.
// Never accept these hops from a client/model; re-read current authority in the effect transaction.
type Operation = "contact.initiate" | "history.read" | "artifact.send"
type Scope = Readonly<{operation: Operation; accountId: string; resourceId: string; targetId: string}>
type Grant = Readonly<{scope: Scope; active: boolean; notBeforeMs: number; expiresAtMs: number; delegateTo: readonly string[]}>
type Hop = Readonly<{
  workspaceId: string; hostId: string; revision: string; subjectId: string; parentId: string | null
  active: boolean; notBeforeMs: number; expiresAtMs: number; grants: readonly Grant[]
}>
export type DelegationIntent = Readonly<{
  workspaceId: string; hostId: string; revision: string; initiatorId: string; executorId: string; scope: Scope
}>
export type EffectiveDelegationSnapshot = Readonly<{
  workspaceId: string; hostId: string; revision: string; active: boolean
  allowedScopes: readonly Scope[]; hops: readonly Hop[]
}>

const maxHops = 16, maxGrants = 128, maxRecipients = 16
const isId = (v: unknown): v is string =>
  typeof v === "string" && v.length >= 1 && v.length <= 96 && !/[^A-Za-z0-9_.:-]/.test(v) && /^[A-Za-z0-9]/.test(v)
const time = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0
const record = (v: unknown, keys: readonly string[]): v is Record<string, unknown> => {
  if (!v || typeof v !== "object") return false
  const proto = Object.getPrototypeOf(v)
  if (proto !== null && proto !== Object.prototype) return false
  // Do not invoke accessors or accept an old validator silently ignoring new policy restrictions.
  return Reflect.ownKeys(v).length === keys.length && keys.every(k => {
    const d = Object.getOwnPropertyDescriptor(v, k)
    return d !== undefined && d.enumerable === true && "value" in d
  })
}
function list<T>(x: unknown, max: number, check: (v: unknown) => v is T): x is readonly T[] {
  if (!Array.isArray(x) || x.length > max || Object.getPrototypeOf(x) !== Array.prototype) return false
  for (let i = 0; i < x.length; i++) {
    const d = Object.getOwnPropertyDescriptor(x, i)
    if (!d || !("value" in d) || !check(d.value)) return false
  }
  return true
}
function scope(v: unknown): v is Scope {
  return record(v, ["operation","accountId","resourceId","targetId"]) &&
    (v.operation === "contact.initiate" || v.operation === "history.read" || v.operation === "artifact.send") &&
    isId(v.accountId) && isId(v.resourceId) && isId(v.targetId)
}
const equal = (a: Scope, b: Scope): boolean => a.operation === b.operation && a.accountId === b.accountId &&
  a.resourceId === b.resourceId && a.targetId === b.targetId
const window = (from: unknown, until: unknown): boolean => time(from) && time(until) && from < until
function grant(v: unknown): v is Grant {
  return record(v, ["scope","active","notBeforeMs","expiresAtMs","delegateTo"]) && scope(v.scope) &&
    typeof v.active === "boolean" && window(v.notBeforeMs,v.expiresAtMs) && list(v.delegateTo,maxRecipients,isId) &&
    new Set(v.delegateTo).size === v.delegateTo.length
}
function hop(v: unknown): v is Hop {
  return record(v, ["workspaceId","hostId","revision","subjectId","parentId","active","notBeforeMs","expiresAtMs","grants"]) &&
    isId(v.workspaceId) && isId(v.hostId) && isId(v.revision) && isId(v.subjectId) &&
    (v.parentId === null || isId(v.parentId)) && typeof v.active === "boolean" &&
    window(v.notBeforeMs,v.expiresAtMs) && list(v.grants,maxGrants,grant)
}
function intent(v: unknown): v is DelegationIntent {
  return record(v, ["workspaceId","hostId","revision","initiatorId","executorId","scope"]) &&
    isId(v.workspaceId) && isId(v.hostId) && isId(v.revision) && isId(v.initiatorId) && isId(v.executorId) && scope(v.scope)
}
function snapshot(v: unknown): v is EffectiveDelegationSnapshot {
  return record(v, ["workspaceId","hostId","revision","active","allowedScopes","hops"]) && isId(v.workspaceId) &&
    isId(v.hostId) && isId(v.revision) && typeof v.active === "boolean" &&
    list(v.allowedScopes,maxGrants,scope) && list(v.hops,maxHops,hop)
}

/** Unknown JSON-compatible values fail closed. The trusted broker supplies the snapshot and current clock. */
export function matchesDelegatedScope(request: unknown, current: unknown, nowMs: number): boolean {
  if (!time(nowMs) || !intent(request) || !snapshot(current) || !current.active) return false
  const {hops} = current
  if (request.workspaceId !== current.workspaceId || request.hostId !== current.hostId || request.revision !== current.revision ||
      hops.length < 2 || hops[0].subjectId !== request.initiatorId || hops.at(-1)?.subjectId !== request.executorId ||
      !current.allowedScopes.some(s => equal(s,request.scope))) return false
  const seen = new Set<string>()
  for (let i = 0; i < hops.length; i++) {
    const h = hops[i], next = hops[i+1]?.subjectId
    if (!h.active || h.workspaceId !== current.workspaceId || h.hostId !== current.hostId || h.revision !== current.revision ||
        h.parentId !== (i === 0 ? null : hops[i-1].subjectId) || seen.has(h.subjectId) ||
        nowMs < h.notBeforeMs || nowMs >= h.expiresAtMs) return false
    seen.add(h.subjectId)
    // Keep scope AND delegation edge in the very same grant. Independent column union would expand authority.
    if (!h.grants.some(g => g.active && g.notBeforeMs <= nowMs && nowMs < g.expiresAtMs &&
        equal(g.scope,request.scope) && (next === undefined || g.delegateTo.includes(next)))) return false
  }
  return true
}
