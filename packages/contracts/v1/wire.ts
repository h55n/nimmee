import { type Codec, type Value, choices, cursor, fail, hash, id, instant, list, literal, object, ordinal, string } from "./codec.ts";
export { WireError } from "./codec.ts";

const text = string(1,32_768);
const append = object({id,parts:list(object({kind:literal("text"),text}),1,32),mentions:list(id,0,128,true)});
const decision = object({decision:choices("approve_once","deny"),intentDigest:hash});
const intent = object({
  accountId:id, operation:literal("demo.deliver"), destination:id, payload:object({text}),
  attachmentDigests:list(hash,0,32,true), maxChargeMicroUsd:ordinal,
  preconditions:object({resourceId:id,resourceVersion:ordinal}),
});
const effect = object({v:literal(1),id,workspaceId:id,runId:id,grantRevision:ordinal,
  policyRevision:ordinal,intent, intentDigest:hash});
const event = object({v:literal(1),id,workspaceId:id,epoch:ordinal,seq:ordinal,at:instant,
  type:literal("run.queued"),aggregate:object({kind:literal("run"),id,version:ordinal},true),
  causeId:id,traceId:id,data:object({taskId:id,agentId:id,conversationId:id},true)},true);
const page = object({v:literal(1),workspaceId:id,epoch:ordinal,after:cursor,nextCursor:cursor,events:list(event,0,256)},true);

export const v1 = {append,decision,intent,effect,event,page} as const;
export type Append = Value<typeof append>;
export type Decision = Value<typeof decision>;
export type Intent = Value<typeof intent>;
export type Effect = Value<typeof effect>;
export type Event = Value<typeof event>;
export type Page = Value<typeof page>;

export function parseCommand(routeVersion: unknown, kind:"append", body:unknown): Append;
export function parseCommand(routeVersion: unknown, kind:"decision", body:unknown): Decision;
export function parseCommand(routeVersion: unknown, kind:"append"|"decision",body:unknown): Append|Decision {
  if (routeVersion !== 1) return fail("unsupported_version");
  if (kind === "append") return append.read(body);
  if (kind === "decision") return decision.read(body);
  return fail("unsupported_command");
}
export const MAX_COMMAND_BYTES=1_048_576;
export function parseCommandBytes(routeVersion:unknown,kind:"append",bytes:Uint8Array):Append;
export function parseCommandBytes(routeVersion:unknown,kind:"decision",bytes:Uint8Array):Decision;
export function parseCommandBytes(routeVersion:unknown,kind:"append"|"decision",bytes:Uint8Array):Append|Decision{
  if(!(bytes instanceof Uint8Array))return fail("invalid_input");
  if(bytes.byteLength>MAX_COMMAND_BYTES)return fail("body_too_large",413);
  let body:unknown;
  try {body=JSON.parse(new TextDecoder("utf-8",{fatal:true,ignoreBOM:true}).decode(bytes));}
  catch {return fail("invalid_input");}
  if(kind==="append")return parseCommand(routeVersion,"append",body);
  if(kind==="decision")return parseCommand(routeVersion,"decision",body);
  return fail("unsupported_command");
}
export function parseVersioned<T>(codec:Codec<T>, x:unknown): T {
  if (typeof x === "object" && x !== null && Object.hasOwn(x,"v") && Reflect.get(x,"v") !== 1)
    return fail("unsupported_version");
  return codec.read(x);
}
/** JSON Schema draft 2020-12; format validation for date-time must be enabled. */
export function wireSchemas() {
  return {$schema:"https://json-schema.org/draft/2020-12/schema",
    $defs:Object.fromEntries(Object.entries(v1).map(([name,codec])=>[name,codec.schema]))};
}
