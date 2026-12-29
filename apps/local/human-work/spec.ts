export type Scope=Readonly<{workspaceId:string;actorId:string;membershipRevision:string;policyRevision:string}>;
export type TaskProof=Readonly<Scope&{taskId:string;roomId:string;ownerId:string;requesterId:string;sourceRevision:string}>;
export type Anchor=Readonly<Omit<TaskProof,'actorId'|'membershipRevision'>>;
export type Human=Readonly<{
  workspaceId:string;roomId:string;id:string;membershipRevision:string;policyRevision:string;
  principal:'human';active:boolean;eligible:boolean;
}>;
export type Blocker='waiting-input'|'missing-evidence'|'unavailable'|'other';
export type State='offered'|'accepted'|'blocked'|'completed';
type Common=Readonly<{taskId:string;key:string}>;
type Transition=Common&Readonly<{expected:number;generation:number}>;
export type Command=
  | Common&Readonly<{kind:'offer';expected:null;generation:null;assigneeId:string;label:string;dueAt:string;evidence:readonly string[]}>
  | Transition&Readonly<{kind:'reassign';assigneeId:string;dueAt:string;evidence:readonly string[]}>
  | Transition&Readonly<{kind:'accept'}>
  | Transition&Readonly<{kind:'block';reason:Blocker}>
  | Transition&Readonly<{kind:'complete';evidence:readonly string[]}>;
export type Snapshot=Readonly<{
  taskId:string;roomId:string;ownerId:string;requesterId:string;assigneeId:string;assigneeRevision:string;label:string;
  dueAt:string;revision:number;generation:number;state:State;recordedAt:string;
  reason:Blocker|null;assignmentEvidence:readonly string[];completionEvidence:readonly string[];
}>;

const safeId=/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,95}(?![\s\S])/;
const canonicalUtc=/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z(?![\s\S])/;
const unprintable=/[\u0000-\u001f\u007f\uD800-\uDFFF]/u;
const maxInstant=Date.UTC(10000,0,1)-1;

function record(raw:unknown,fields:readonly string[]):Record<string,unknown>{
  if(typeof raw!=='object' || raw===null || (Object.getPrototypeOf(raw)!==Object.prototype && Object.getPrototypeOf(raw)!==null) ||
    Reflect.ownKeys(raw).length!==fields.length || !fields.every(k=>{
      const d=Object.getOwnPropertyDescriptor(raw,k);return d?.enumerable===true && 'value' in d;
    }))throw new TypeError('invalid_fields');
  return raw as Record<string,unknown>;
}
export function id(raw:unknown):string{
  if(typeof raw!=='string' || !safeId.test(raw))throw new TypeError('invalid_identity');
  return raw;
}
export function ordinal(raw:unknown):string{
  if(typeof raw!=='string' || !/^(?:0|[1-9][0-9]{0,17})(?![\s\S])/.test(raw))throw new TypeError('invalid_ordinal');
  return raw;
}
export function integer(raw:unknown,min:number,max=Number.MAX_SAFE_INTEGER):number{
  if(typeof raw!=='number' || !Number.isSafeInteger(raw) || raw<min || raw>max)throw new TypeError('invalid_integer');
  return raw;
}
export function instant(ms:unknown):string{return new Date(integer(ms,0,maxInstant)).toISOString();}
function utc(raw:unknown):string{
  if(typeof raw!=='string' || raw.length!==24 || !canonicalUtc.test(raw) || instant(Date.parse(raw))!==raw)
    throw new TypeError('invalid_instant');
  return raw;
}
function label(raw:unknown):string{
  if(typeof raw!=='string' || raw.length>240 || Array.from(raw).length>120 || !raw.trim() || unprintable.test(raw))
    throw new TypeError('invalid_label');
  return raw;
}
function blocker(value:unknown):Blocker{
  if(value==='waiting-input' || value==='missing-evidence' || value==='unavailable' || value==='other')return value;
  throw new TypeError('invalid_blocker');
}
export function state(raw:unknown):State{
  if(raw==='offered' || raw==='accepted' || raw==='blocked' || raw==='completed')return raw;
  throw new Error('invalid_saved_state');
}
function refs(raw:unknown):readonly string[]{
  if(!Array.isArray(raw) || raw.length>8)throw new TypeError('invalid_evidence');
  const parsed=Array.from(raw,id);
  if(new Set(parsed).size!==parsed.length)throw new TypeError('duplicate_evidence');
  return Object.freeze(parsed.sort());
}

export function scope(raw:unknown):Scope{
  const q=record(raw,['workspaceId','actorId','membershipRevision','policyRevision']);
  return Object.freeze({workspaceId:id(q.workspaceId),actorId:id(q.actorId),membershipRevision:ordinal(q.membershipRevision),
    policyRevision:ordinal(q.policyRevision)});
}

export function anchor(raw:unknown,s:Scope,taskId:string):Anchor{
  if(!raw)throw new Error('task_not_found');
  const a=record(raw,['workspaceId','actorId','membershipRevision','policyRevision','taskId','roomId','ownerId','requesterId','sourceRevision']);
  if(a.workspaceId!==s.workspaceId || a.actorId!==s.actorId || a.membershipRevision!==s.membershipRevision ||
    a.policyRevision!==s.policyRevision || a.taskId!==taskId)throw new Error('task_not_found');
  return Object.freeze({workspaceId:s.workspaceId,policyRevision:s.policyRevision,taskId,roomId:id(a.roomId),ownerId:id(a.ownerId),
    requesterId:id(a.requesterId),sourceRevision:ordinal(a.sourceRevision)});
}

export function human(raw:unknown,a:Anchor,idValue:string):Human{
  if(!raw)throw new Error('assignee_unavailable');
  const h=record(raw,['workspaceId','roomId','id','membershipRevision','policyRevision','principal','active','eligible']);
  if(h.workspaceId!==a.workspaceId || h.roomId!==a.roomId || h.id!==idValue || h.policyRevision!==a.policyRevision ||
    h.principal!=='human' || h.active!==true || h.eligible!==true)throw new Error('assignee_unavailable');
  return Object.freeze({workspaceId:a.workspaceId,roomId:a.roomId,id:idValue,membershipRevision:ordinal(h.membershipRevision),
    policyRevision:a.policyRevision,principal:'human',active:true,eligible:true});
}

export function command(raw:unknown):Command{
  if(!raw || typeof raw!=='object')throw new TypeError('invalid_fields');
  const kind=Object.getOwnPropertyDescriptor(raw,'kind')?.value;
  const common=['kind','taskId','key','expected','generation'];
  const fields=kind==='offer'?['assigneeId','label','dueAt','evidence']:kind==='reassign'?['assigneeId','dueAt','evidence']:
    kind==='block'?['reason']:kind==='complete'?['evidence']:[];
  const c=record(raw,[...common,...fields]);
  const basis={taskId:id(c.taskId),key:id(c.key)};
  if(kind==='offer'){
    if(c.expected!==null || c.generation!==null)throw new TypeError('invalid_initial_version');
    return Object.freeze({...basis,kind,expected:null,generation:null,assigneeId:id(c.assigneeId),label:label(c.label),
      dueAt:utc(c.dueAt),evidence:refs(c.evidence)});
  }
  const current={...basis,expected:integer(c.expected,1),generation:integer(c.generation,1)};
  if(kind==='reassign')return Object.freeze({...current,kind,assigneeId:id(c.assigneeId),dueAt:utc(c.dueAt),evidence:refs(c.evidence)});
  if(kind==='accept')return Object.freeze({...current,kind});
  if(kind==='block')return Object.freeze({...current,kind,reason:blocker(c.reason)});
  if(kind==='complete')return Object.freeze({...current,kind,evidence:refs(c.evidence)});
  throw new TypeError('invalid_action');
}

export function snapshot(raw:unknown):Snapshot{
  const s=record(raw,['taskId','roomId','ownerId','requesterId','assigneeId','assigneeRevision','label','dueAt','revision','generation','state',
    'recordedAt','reason','assignmentEvidence','completionEvidence']);
  const current=state(s.state),reason=s.reason===null?null:blocker(s.reason),completed=refs(s.completionEvidence);
  if((current==='blocked')!==(reason!==null) || current!=='completed' && completed.length>0)throw new Error('invalid_saved_state');
  const revision=integer(s.revision,1),generation=integer(s.generation,1,revision);
  return Object.freeze({
    taskId:id(s.taskId),roomId:id(s.roomId),ownerId:id(s.ownerId),requesterId:id(s.requesterId),assigneeId:id(s.assigneeId),
    assigneeRevision:ordinal(s.assigneeRevision),label:label(s.label),dueAt:utc(s.dueAt),revision,generation,state:current,recordedAt:utc(s.recordedAt),
    reason,assignmentEvidence:refs(s.assignmentEvidence),completionEvidence:completed,
  });
}
