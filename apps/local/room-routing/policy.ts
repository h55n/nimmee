export type Scope=Readonly<{
  workspaceId:string; hostId:string; actorId:string; authorizationRevision:string; policyRevision:string;
}>;
type Mode='lead'|'everyone'|'mention-only'|'automatic';
export type Candidate=Readonly<{
  id:string; member:boolean; allowed:boolean; capable:boolean; available:boolean; budgetAllowed:boolean;
}>;
export type Hint=Readonly<{id:string;confidence:number}>;
export type Envelope=Readonly<{
  workspaceId:string;hostId:string;actorId:string;authorizationRevision:string;policyRevision:string;
  roomId:string;messageId:string;requesterId:string;messageRevision:string;membershipRevision:string;routingRevision:string;
  mode:Mode;leadId:string|null;fallbackToLead:boolean;maxRecipients:number;minimumConfidence:number;
  mentions:readonly string[];roster:readonly Candidate[];hints:readonly Hint[];
}>;
export type Capture=Omit<Envelope,'actorId'|'authorizationRevision'>;
type Ambiguity='missing-hint'|'low-confidence'|'tied-hint';
type Unassigned='explicit-blocked'|'fanout-limit'|'lead-ineligible'|'mention-required'|'no-eligible'|'invalid-hint'|Ambiguity;
export type Decision=Readonly<
  {kind:'unassigned';reason:Unassigned} |
  {kind:'assigned';method:'explicit'|'lead'|'everyone'|'automatic'|'lead-fallback';
    reason:'explicit-mentions'|'configured-lead'|'eligible-group'|'unique-confident'|Ambiguity;
    ownerId:string;recipients:readonly string[]}
>;
export type Command=Readonly<{roomId:string;messageId:string;expectedRevision:number|null;key:string}>;

const idPattern=/^[^\u0000-\u001f\u007f\uD800-\uDFFF]+(?![\s\S])/u;
const ordinalPattern=/^(?:0|[1-9][0-9]{0,17})(?![\s\S])/;

function record(raw:unknown,keys:readonly string[]):Record<string,unknown>{
  if(typeof raw!=='object' || !raw || (Object.getPrototypeOf(raw)!==Object.prototype && Object.getPrototypeOf(raw)!==null) ||
    Reflect.ownKeys(raw).length!==keys.length || !keys.every(k=>{
      const d=Object.getOwnPropertyDescriptor(raw,k);return d?.enumerable===true && 'value' in d;
    }))throw new TypeError('invalid_fields');
  return raw as Record<string,unknown>;
}

export function id(raw:unknown):string{
  if(typeof raw!=='string' || raw.length>512 || !idPattern.test(raw) || Array.from(raw).length>256)
    throw new TypeError('invalid_id');
  return raw;
}

export function ordinal(raw:unknown):string{
  if(typeof raw!=='string' || !ordinalPattern.test(raw))throw new TypeError('invalid_ordinal');
  return raw;
}

export function integer(raw:unknown,min:number,max=Number.MAX_SAFE_INTEGER):number{
  if(typeof raw!=='number' || !Number.isSafeInteger(raw) || raw<min || raw>max)throw new TypeError('invalid_integer');
  return raw;
}

function boolean(raw:unknown):boolean{
  if(typeof raw!=='boolean')throw new TypeError('invalid_flag');
  return raw;
}

function enumerate<T extends string>(raw:unknown,choices:readonly T[]):T{
  const value=choices.find(k=>raw===k);
  if(value===undefined)throw new TypeError('invalid_option');
  return value;
}

function list<T>(raw:unknown,limit:number,parse:(v:unknown)=>T):T[]{
  if(!Array.isArray(raw) || raw.length>limit)throw new TypeError('metadata_limit');
  return Array.from(raw,parse);
}

const compare=(a:string,b:string)=>a<b?-1:a>b?1:0;
function sortedUnique<T extends {id:string}>(rows:T[]):readonly T[]{
  if(new Set(rows.map(r=>r.id)).size!==rows.length)throw new TypeError('duplicate_metadata');
  return Object.freeze(rows.sort((a,b)=>compare(a.id,b.id)));
}

export function scope(raw:unknown):Scope{
  const s=record(raw,['workspaceId','hostId','actorId','authorizationRevision','policyRevision']);
  return Object.freeze({workspaceId:id(s.workspaceId),hostId:id(s.hostId),actorId:id(s.actorId),
    authorizationRevision:ordinal(s.authorizationRevision),policyRevision:ordinal(s.policyRevision)});
}

export function command(raw:unknown):Command{
  const r=record(raw,['roomId','messageId','expectedRevision','key']);
  return Object.freeze({roomId:id(r.roomId),messageId:id(r.messageId),
    expectedRevision:r.expectedRevision===null?null:integer(r.expectedRevision,1),key:id(r.key)});
}

export function capture(raw:unknown,s:Scope,roomId:string,messageId:string):Capture{
  if(raw===null || raw===undefined)throw new Error('message_not_found');
  const a=record(raw,['workspaceId','hostId','actorId','authorizationRevision','policyRevision','roomId','messageId',
    'requesterId','messageRevision','membershipRevision','routingRevision','mode','leadId','fallbackToLead',
    'maxRecipients','minimumConfidence','mentions','roster','hints']);
  if(a.workspaceId!==s.workspaceId || a.hostId!==s.hostId || a.actorId!==s.actorId || a.policyRevision!==s.policyRevision ||
    a.authorizationRevision!==s.authorizationRevision || a.roomId!==roomId || a.messageId!==messageId)
    throw new Error('message_not_found');
  const mode=enumerate(a.mode,['lead','everyone','mention-only','automatic']);
  const mentions=Object.freeze([...new Set(list(a.mentions,32,id))]);
  const roster=sortedUnique(list(a.roster,128,r=>{
    const b=record(r,['id','member','allowed','capable','available','budgetAllowed']);
    return Object.freeze({id:id(b.id),member:boolean(b.member),allowed:boolean(b.allowed),capable:boolean(b.capable),
      available:boolean(b.available),budgetAllowed:boolean(b.budgetAllowed)});
  }));
  const hints=sortedUnique(list(a.hints,128,r=>{
    const h=record(r,['id','confidence']);
    return Object.freeze({id:id(h.id),confidence:integer(h.confidence,0,1000)});
  }));
  return Object.freeze({workspaceId:s.workspaceId,hostId:s.hostId,roomId,messageId,policyRevision:s.policyRevision,
    requesterId:id(a.requesterId),messageRevision:ordinal(a.messageRevision),membershipRevision:ordinal(a.membershipRevision),
    routingRevision:ordinal(a.routingRevision),mode,leadId:a.leadId===null?null:id(a.leadId),
    fallbackToLead:boolean(a.fallbackToLead),maxRecipients:integer(a.maxRecipients,1,8),
    minimumConfidence:integer(a.minimumConfidence,1,1000),mentions,roster,
    hints:mode==='automatic' && !mentions.length?hints:Object.freeze([])});
}

const pending=(reason:Unassigned):Decision=>Object.freeze({kind:'unassigned',reason});
function assigned(method:'explicit'|'lead'|'everyone'|'automatic'|'lead-fallback',
  reason:'explicit-mentions'|'configured-lead'|'eligible-group'|'unique-confident'|Ambiguity,
  ownerId:string,recipients:readonly string[]):Decision{
  return Object.freeze({kind:'assigned',method,reason,ownerId,recipients:Object.freeze([...recipients])});
}

export function choose(a:Capture):Decision{
  const detached=a.roster.filter(x=>x.member && x.allowed && x.capable && x.available && x.budgetAllowed).map(x=>x.id);
  const eligible=new Set(detached),lead=a.leadId!==null && eligible.has(a.leadId)?a.leadId:null;
  if(a.mentions.length){
    if(a.mentions.some(x=>!eligible.has(x)))return pending('explicit-blocked');
    if(a.mentions.length>a.maxRecipients)return pending('fanout-limit');
    return assigned('explicit','explicit-mentions',a.mentions[0],a.mentions);
  }
  if(a.mode==='mention-only')return pending('mention-required');
  if(a.mode==='lead')return lead?assigned('lead','configured-lead',lead,[lead]):pending('lead-ineligible');
  if(a.mode==='everyone'){
    if(!detached.length)return pending('no-eligible');
    if(!lead)return pending('lead-ineligible');
    if(detached.length>a.maxRecipients)return pending('fanout-limit');
    return assigned('everyone','eligible-group',lead,detached);
  }
  if(a.hints.some(h=>!eligible.has(h.id)))return pending('invalid-hint');
  if(!detached.length)return pending('no-eligible');
  const ranked=[...a.hints].sort((x,y)=>y.confidence-x.confidence || compare(x.id,y.id));
  const top=ranked[0];
  const reason:Ambiguity|undefined=!top?'missing-hint':top.confidence<a.minimumConfidence?'low-confidence':
    ranked[1]?.confidence===top.confidence?'tied-hint':undefined;
  if(reason)return a.fallbackToLead && lead?assigned('lead-fallback',reason,lead,[lead]):pending(reason);
  return assigned('automatic','unique-confident',top.id,[top.id]);
}
