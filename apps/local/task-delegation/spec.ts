import type { EffectiveDelegationSnapshot } from '../../../packages/core/src/delegated-policy.ts';

export type Scope=Readonly<{workspaceId:string;hostId:string;actorId:string;authorizationRevision:string;policyRevision:string}>;
export type ReadRequirement=Readonly<{operation:'history.read';accountId:string;resourceId:string;targetId:string}>;
export type Root=Readonly<{
  workspaceId:string; hostId:string; rootId:string; roomId:string; requesterId:string; rootAgentId:string;
  policyRevision:string; deadlineMs:number; maxDepth:number; maxFanout:number; maxChildren:number;
  allowedReads:readonly ReadRequirement[];
}>;
export type Ancestor=Readonly<{id:string;agentId:string}>;
export type Request=Readonly<{
  rootId:string;parentId:string;expectedVersion:number;recipientId:string;key:string;deadlineMs:number;
  brief:string;requestedReads:readonly ReadRequirement[];
}>;
export type Admission=Readonly<{
  workspaceId:string;hostId:string;rootId:string;roomId:string;requesterId:string;recipientId:string;policyRevision:string;
  available:boolean;ancestors:readonly Ancestor[];snapshots:readonly EffectiveDelegationSnapshot[];
}>;
export type RootPurpose='register'|'admit'|'inspect';

const idRule=/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,95}(?![\s\S])/;
const controls=/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\uD800-\uDFFF]/u;
const maxDate=Date.UTC(10000,0,1)-1;

function record(raw: unknown, fields:readonly string[]):Record<string,unknown>{
  if(typeof raw!=='object' || !raw || (Object.getPrototypeOf(raw)!==Object.prototype && Object.getPrototypeOf(raw)!==null) ||
    Reflect.ownKeys(raw).length!==fields.length || !fields.every(k=>{
      const d=Object.getOwnPropertyDescriptor(raw,k);
      return d?.enumerable===true && 'value' in d;
    }))throw new TypeError('invalid_fields');
  return raw as Record<string,unknown>;
}

export function id(raw:unknown):string{
  if(typeof raw!=='string' || !idRule.test(raw))throw new TypeError('invalid_id');
  return raw;
}

export function integer(raw:unknown,min:number,max=Number.MAX_SAFE_INTEGER):number{
  if(typeof raw!=='number' || !Number.isSafeInteger(raw) || raw<min || raw>max)throw new TypeError('invalid_integer');
  return raw;
}

export function instant(raw:unknown):number{return integer(raw,0,maxDate);}

export function scope(raw:unknown):Scope{
  const s=record(raw,['workspaceId','hostId','actorId','authorizationRevision','policyRevision']);
  return Object.freeze({workspaceId:id(s.workspaceId),hostId:id(s.hostId),actorId:id(s.actorId),
    authorizationRevision:id(s.authorizationRevision),policyRevision:id(s.policyRevision)});
}

export function readKey(intent:ReadRequirement):string{
  return JSON.stringify([intent.operation,intent.accountId,intent.resourceId,intent.targetId]);
}

export function reads(raw:unknown):readonly ReadRequirement[]{
  if(!Array.isArray(raw) || raw.length>16)throw new TypeError('invalid_reads');
  const unique=new Set<string>();
  const parsed=Array.from(raw,value=>{
    const x=record(value,['operation','accountId','resourceId','targetId']);
    if(x.operation!=='history.read')throw new TypeError('unsupported_requirement');
    const r=Object.freeze({operation:'history.read' as const,accountId:id(x.accountId),resourceId:id(x.resourceId),targetId:id(x.targetId)});
    const key=readKey(r);
    if(unique.has(key))throw new TypeError('duplicate_requirement');
    unique.add(key);
    return r;
  });
  parsed.sort((a,b)=>readKey(a)<readKey(b)?-1:1);
  return Object.freeze(parsed);
}

export function root(raw:unknown,s:Scope,expectedId:string):Root{
  if(raw===null || raw===undefined)throw new Error('task_not_found');
  const f=record(raw,['workspaceId','hostId','rootId','roomId','requesterId','rootAgentId','policyRevision',
    'deadlineMs','maxDepth','maxFanout','maxChildren','allowedReads']);
  if(f.workspaceId!==s.workspaceId || f.hostId!==s.hostId || f.rootId!==expectedId || f.policyRevision!==s.policyRevision ||
    f.requesterId===f.rootAgentId)throw new Error('task_not_found');
  return Object.freeze({workspaceId:s.workspaceId,hostId:s.hostId,rootId:expectedId,roomId:id(f.roomId),
    requesterId:id(f.requesterId),rootAgentId:id(f.rootAgentId),policyRevision:s.policyRevision,deadlineMs:instant(f.deadlineMs),
    maxDepth:integer(f.maxDepth,1,8),maxFanout:integer(f.maxFanout,1,8),maxChildren:integer(f.maxChildren,1,64),
    allowedReads:reads(f.allowedReads)});
}

export function request(raw:unknown):Request{
  const x=record(raw,['rootId','parentId','expectedVersion','recipientId','key','deadlineMs','brief','requestedReads']);
  if(typeof x.brief!=='string' || x.brief.length>4096 || controls.test(x.brief) || !x.brief.trim() ||
      Array.from(x.brief).length>2048)throw new TypeError('invalid_brief');
  return Object.freeze({rootId:id(x.rootId),parentId:id(x.parentId),expectedVersion:integer(x.expectedVersion,0,8),
    recipientId:id(x.recipientId),key:id(x.key),deadlineMs:instant(x.deadlineMs),brief:x.brief,requestedReads:reads(x.requestedReads)});
}

export function ancestor(raw:unknown):Ancestor{
  const x=record(raw,['id','agentId']);
  return Object.freeze({id:id(x.id),agentId:id(x.agentId)});
}
