import { fail, hash, id, instant, ordinal } from "./codec.ts";
import { type Append, type Decision, type Effect, parseCommand, parseVersioned, v1 } from "./wire.ts";

async function digest(value: unknown): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  const result = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(result), n => n.toString(16).padStart(2,"0")).join("");
}
/** Parsed objects have fixed key order. Arbitrary input objects must not be hashed directly. */
export function intentDigest(raw:unknown) { return digest(v1.intent.read(raw)); }
export type Authority = Readonly<{workspaceId:string;subjectId:string;epoch:string;authorizationRevision:string}>;
type Mutation = {kind:"append";resourceId:string;key:string;body:unknown} |
  {kind:"decision";resourceId:string;key:string;ifMatch:string;body:unknown};
type Scope = Readonly<{workspaceId:string;subjectId:string;epoch:string;operation:"append"|"decision";resourceId:string;key:string}>;
export type Receipt<T> = Readonly<{scope:Scope;digest:string;result:T}>;
export type MutationCheck<T> = {kind:"apply";scope:Scope;digest:string;body: Append|Decision} | {kind:"replay";result:T};

function scoped(a:Authority,routeWorkspace:string,visible:boolean) {
  // The host supplies fresh session/membership/resource facts. These are not command fields.
  id.read(a.workspaceId); id.read(a.subjectId); ordinal.read(a.epoch); ordinal.read(a.authorizationRevision);
  if (a.workspaceId !== routeWorkspace || visible !== true) return fail("not_found",404);
}
/** Call after authentication and inside the same transaction that commits the command. */
export async function checkMutation<T>(a:Authority, routeVersion:number, routeWorkspace:string,
    access:{visible:boolean;mayMutate:boolean}, m:Mutation, prior:Receipt<T>|undefined,
    currentVersion?:string): Promise<MutationCheck<T>> {
  scoped(a,routeWorkspace,access.visible);
  if (access.mayMutate !== true) return fail("forbidden",403);
  if (routeVersion !== 1) return fail("unsupported_version");
  const resourceId=id.read(m.resourceId), key=id.read(m.key);
  if(m.kind!=="append" && m.kind!=="decision") return fail("unsupported_command");
  const scope:Scope={workspaceId:a.workspaceId,subjectId:a.subjectId,epoch:a.epoch,operation:m.kind,resourceId,key};
  const body = m.kind === "append" ? parseCommand(routeVersion,"append",m.body) : parseCommand(routeVersion,"decision",m.body);
  // The host validates the HTTP ETag syntax; this field is its strong, normalized version.
  const match=m.kind==="decision" ? ordinal.read(m.ifMatch) : null;
  const fingerprint=await digest([1,scope.operation,resourceId,match,body]);
  if (prior) {
    if ((Object.keys(scope) as (keyof Scope)[]).some(k => prior.scope[k]!==scope[k])) return fail("receipt_scope_mismatch",409);
    if (prior.digest!==fingerprint) return fail("key_reused",409);
    return {kind:"replay",result:prior.result};
  }
  if (m.kind==="decision" && match!==ordinal.read(currentVersion)) return fail("version_conflict",412);
  return {kind:"apply",scope,digest:fingerprint,body};
}

export type Grant = Readonly<{workspaceId:string;subjectId:string;runId:string;accountId:string;operation:"demo.deliver";
  destination:string;revision:string;policyRevision:string;expiresAt:string;revoked:boolean}>;
export type Preview = Readonly<{workspaceId:string;subjectId:string;effectId:string;runId:string;intentDigest:string;
  grantRevision:string;policyRevision:string;expiresAt:string;status:"approved_once"|"pending"|"denied"|"consumed"}>;
/** Validate an already approved preview. No provider, mutation, lease or financial reservation here. */
export async function checkApprovalBinding(a:Authority, now:string, granted:Grant, approved:Preview,
    rawEffect:unknown): Promise<Effect> {
  const e=parseVersioned(v1.effect,rawEffect), t=instant.read(now);
  scoped(a,e.workspaceId,true);
  if (granted.workspaceId!==a.workspaceId || approved.workspaceId!==a.workspaceId) return fail("not_found",404);
  if (granted.subjectId!==a.subjectId || approved.subjectId!==a.subjectId || granted.revoked!==false ||
      granted.operation!==e.intent.operation || granted.accountId!==e.intent.accountId ||
      granted.destination!==e.intent.destination || granted.runId!==e.runId || approved.runId!==e.runId ||
      granted.revision!==e.grantRevision || approved.grantRevision!==e.grantRevision ||
      granted.policyRevision!==e.policyRevision || approved.policyRevision!==e.policyRevision ||
      approved.effectId!==e.id || approved.status!=="approved_once") return fail("forbidden",403);
  if (instant.read(granted.expiresAt)<=t || instant.read(approved.expiresAt)<=t) return fail("expired",403);
  if (hash.read(approved.intentDigest)!==e.intentDigest || await intentDigest(e.intent)!==e.intentDigest)
    return fail("intent_changed",409);
  return e;
}
