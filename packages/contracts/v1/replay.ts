import { cursor, fail, ordinal } from "./codec.ts";
import { type Authority } from "./policy.ts";
import { type Event, parseVersioned, v1 } from "./wire.ts";

export type Checkpoint = {workspaceId:string;subjectId:string;epoch:string;authorizationRevision:string;
  cursor:string;lastVisibleSeq:string};
export type SeenEvent = {seq:string;canonical:string};
/** Stable identity for supported fields, not display text or a provider session. */
export function seenEvent(event:Event): SeenEvent {
  const decoded=parseVersioned(v1.event,event);
  return {seq:decoded.seq,canonical:JSON.stringify(decoded)};
}
/** Caller commits events and next checkpoint atomically; only an authenticated feed can supply pages. */
export function decodeReplayPage(a:Authority, saved:Checkpoint, raw:unknown,
    lookup:(eventId:string)=>SeenEvent|undefined): {events:Event[];next:Checkpoint} {
  if (a.workspaceId!==saved.workspaceId || a.subjectId!==saved.subjectId ||
      a.epoch!==saved.epoch || a.authorizationRevision!==saved.authorizationRevision) return fail("snapshot_required",410);
  const page=parseVersioned(v1.page,raw);
  if(page.workspaceId!==a.workspaceId || page.epoch!==a.epoch || page.after!==cursor.read(saved.cursor))
    return fail("snapshot_required",410);
  let last=BigInt(ordinal.read(saved.lastVisibleSeq));
  const events:Event[]=[], pageSeen=new Map<string,SeenEvent>();
  let previous=0n;
  for(const e of page.events) {
    if(e.workspaceId!==a.workspaceId || e.epoch!==a.epoch) return fail("snapshot_required",410);
    const seq=BigInt(e.seq), checked=seenEvent(e), existing=pageSeen.get(e.id)??lookup(e.id);
    if(seq<previous || seq===0n) return fail("invalid_feed_order",409);
    previous=seq;
    if(existing) {
      if(existing.seq!==e.seq || existing.canonical!==checked.canonical) return fail("event_conflict",409);
      if(seq>last) return fail("checkpoint_conflict",409);
      continue;
    }
    if(seq<=last) return fail("invalid_feed_order",409);
    last=seq;events.push(e);pageSeen.set(e.id,checked);
  }
  if(events.length>0 && page.nextCursor===saved.cursor) return fail("cursor_stalled",409);
  return {events,next:{...saved,cursor:page.nextCursor,lastVisibleSeq:last.toString()}};
}

export type ProjectionPlan =
  | {kind:"apply";events:Event[];seen:Event[];next:Checkpoint}
  | {kind:"refresh_required";resource:{kind:"run";id:string};expectedVersion:string;observedVersion:string};

/** Decode against the authorized feed then independently plan aggregate application.
 * Missing versions require resource refresh before any events, seen identities or checkpoint commit.
 */
export function planProjection(a:Authority,saved:Checkpoint,raw:unknown,
    lookup:(eventId:string)=>SeenEvent|undefined, lookupVersion:(resource:{kind:"run";id:string})=>string|undefined):ProjectionPlan {
  const decoded=decodeReplayPage(a,saved,raw,lookup), events:Event[]=[];
  const versions=new Map<string,bigint>();
  for(const event of decoded.events){
    const {id,kind}=event.aggregate;
    const version=BigInt(ordinal.read(event.aggregate.version));
    if(version===0n) return fail("invalid_aggregate_version",409);
    const current=versions.get(id)??BigInt(ordinal.read(lookupVersion({kind,id})??"0"));
    if(version<=current) continue;
    if(version!==current+1n)return {kind:"refresh_required",resource:{kind,id},expectedVersion:(current+1n).toString(),observedVersion:version.toString()};
    versions.set(id,version);events.push(event);
  }
  return {kind:"apply",events,seen:decoded.events,next:decoded.next};
}
