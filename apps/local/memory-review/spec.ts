export type Scope=Readonly<{
  workspaceId:string; agentId:string; ownerId:string; authorizationRevision:string; policyRevision:string; audience:'private';
}>;
export type Operation='inspect'|'review'|'recall'|'controls';
export type Source=Readonly<{
  workspaceId:string;agentId:string;ownerId:string;authorizationRevision:string;policyRevision:string;
  noteId:string;sourceId:string;generation:string;
}>;
export type Evidence=Readonly<{sourceId:string;generation:string;contentSha256:string;bytes:number}>;
export type Status='candidate'|'reviewed'|'corrected'|'archived';
export type Action='stage'|'promote'|'correct'|'archive'|'restore';
export type Command=Readonly<{action:Action;noteId:string;expected:number|null;key:string}>;
export type Controls=Readonly<{recall:boolean;maintenance:boolean;tools:boolean;logging:boolean}>;
const idRule=/^[A-Za-z0-9][A-Za-z0-9._:-]{0,95}(?![\s\S])/;

function record(raw:unknown,keys:readonly string[]):Record<string,unknown>{
  if(typeof raw!=='object' || !raw || (Object.getPrototypeOf(raw)!==Object.prototype && Object.getPrototypeOf(raw)!==null) ||
    Reflect.ownKeys(raw).length!==keys.length || !keys.every(k=>{
      const d=Object.getOwnPropertyDescriptor(raw,k);return d?.enumerable===true && 'value' in d;
    }))throw new TypeError('invalid_fields');
  return raw as Record<string,unknown>;
}

export function id(raw:unknown):string{
  if(typeof raw!=='string' || !idRule.test(raw))throw new TypeError('invalid_identity');
  return raw;
}

export function numeric(raw:unknown,min:number,max=Number.MAX_SAFE_INTEGER):number{
  if(typeof raw!=='number' || !Number.isSafeInteger(raw) || raw<min || raw>max)throw new TypeError('invalid_revision');
  return raw;
}

export function ordinal(raw:unknown):string{
  if(typeof raw!=='string' || !/^(?:0|[1-9][0-9]{0,17})(?![\s\S])/.test(raw))throw new TypeError('invalid_revision');
  return raw;
}

export function hash(raw:unknown):string{
  if(typeof raw!=='string' || !/^[0-9a-f]{64}(?![\s\S])/.test(raw))throw new TypeError('invalid_digest');
  return raw;
}

export function scope(raw:unknown):Scope{
  const s=record(raw,['workspaceId','agentId','ownerId','authorizationRevision','policyRevision','audience']);
  if(s.audience!=='private')throw new Error('private_scope_required');
  return Object.freeze({workspaceId:id(s.workspaceId),agentId:id(s.agentId),ownerId:id(s.ownerId),
    authorizationRevision:ordinal(s.authorizationRevision),policyRevision:ordinal(s.policyRevision),audience:'private'});
}

export function source(raw:unknown,s:Scope,noteId:string):Source{
  if(!raw)throw new Error('note_source_unavailable');
  const x=record(raw,['workspaceId','agentId','ownerId','authorizationRevision','policyRevision','noteId','sourceId','generation']);
  if(x.workspaceId!==s.workspaceId || x.agentId!==s.agentId || x.ownerId!==s.ownerId || x.noteId!==noteId ||
    x.policyRevision!==s.policyRevision || x.authorizationRevision!==s.authorizationRevision)throw new Error('note_source_unavailable');
  return Object.freeze({workspaceId:s.workspaceId,agentId:s.agentId,ownerId:s.ownerId,noteId,sourceId:id(x.sourceId),
    generation:ordinal(x.generation),authorizationRevision:s.authorizationRevision,policyRevision:s.policyRevision});
}

export function status(raw:unknown):Status{
  if(raw==='candidate' || raw==='reviewed' || raw==='corrected' || raw==='archived')return raw;
  throw new Error('invalid_status');
}

export function command(raw:unknown):Command{
  const r=record(raw,['action','noteId','expected','key']), action=r.action;
  if(action!=='stage' && action!=='promote' && action!=='correct' && action!=='archive' && action!=='restore')
    throw new TypeError('invalid_action');
  const expected=action==='stage' && r.expected===null?null:numeric(r.expected,1);
  if(action==='stage' && expected!==null)throw new TypeError('invalid_revision');
  return Object.freeze({action,noteId:id(r.noteId),expected,key:id(r.key)});
}

export function review(raw:unknown):Readonly<{id:string;digest:string}>{
  const a=record(raw,['id','digest']);return Object.freeze({id:id(a.id),digest:hash(a.digest)});
}

export function controls(raw:unknown):Controls{
  const a=record(raw,['recall','maintenance','tools','logging']);
  for(const v of Object.values(a))if(typeof v!=='boolean')throw new TypeError('invalid_controls');
  return Object.freeze({recall:a.recall===true,maintenance:a.maintenance===true,tools:a.tools===true,logging:a.logging===true});
}
