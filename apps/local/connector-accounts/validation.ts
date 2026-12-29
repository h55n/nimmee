export interface DirectoryScope {
  readonly workspaceId:string;
  readonly hostId:string;
  readonly installationId:string;
  readonly actorId:string;
  readonly provider:string;
  readonly authorityRevision:number;
}
export const STATUS=['pending','connected','expired','unavailable','revoked','unknown'] as const;
export type AccountStatus=typeof STATUS[number];
export interface ObservedAccount {
  readonly id:string;
  readonly label:string;
  readonly accountRevision:number;
  readonly statusRevision:number;
  readonly status:AccountStatus;
}
export interface BrokerSnapshot {
  readonly scope:DirectoryScope;
  readonly revision:number;
  readonly accounts:readonly ObservedAccount[];
}
export interface RefreshRequest {key:string;expectedLocalRevision:number;expectedBrokerRevision:number}
export interface SelectRequest extends RefreshRequest {accountId:string;accountRevision:number;statusRevision:number}
const ID=/^[A-Za-z0-9_-]{1,96}(?![\s\S])/;
const DIGEST=/^[a-f0-9]{64}(?![\s\S])/;
const SCOPE_KEYS=['workspaceId','hostId','installationId','actorId','provider','authorityRevision'] as const;
function shape(value:unknown,keys:readonly string[]):value is Record<string,unknown>{
  if(value===null||typeof value!=='object'||Array.isArray(value))return false;
  const proto=Object.getPrototypeOf(value);
  if(proto!==Object.prototype&&proto!==null)return false;
  const descriptors=Object.getOwnPropertyDescriptors(value);
  return Reflect.ownKeys(descriptors).length===keys.length&&keys.every(key=>
    Object.hasOwn(descriptors,key)&&Object.hasOwn(descriptors[key],'value')&&descriptors[key].enumerable);
}
export function id(value:unknown):value is string{return typeof value==='string'&&ID.test(value);}
export function digestString(value:unknown):value is string{return typeof value==='string'&&DIGEST.test(value);}
export function revision(value:unknown):value is number{return typeof value==='number'&&Number.isSafeInteger(value)&&value>=1&&value<=2147483647;}
function localRevision(value:unknown):value is number{return value===0||revision(value);}
function status(value:unknown):value is AccountStatus{return typeof value==='string'&&(STATUS as readonly string[]).includes(value);}
function label(value:unknown):value is string{
  return typeof value==='string'&&value.length>0&&value.length<=128&&Buffer.byteLength(value,'utf8')<=128&&
    Buffer.from(value,'utf8').toString('utf8')===value&&value.trim()!==''&&!/[\x00-\x1f\x7f-\x9f\u200e\u200f\u2028-\u202e\u2066-\u2069]/u.test(value);
}
export function parseScope(value:unknown):DirectoryScope|undefined{
  if(!shape(value,SCOPE_KEYS)||!id(value.workspaceId)||!id(value.hostId)||!id(value.installationId)||!id(value.actorId)||
    !id(value.provider)||!revision(value.authorityRevision))return;
  return Object.freeze({workspaceId:value.workspaceId,hostId:value.hostId,installationId:value.installationId,actorId:value.actorId,
    provider:value.provider,authorityRevision:value.authorityRevision});
}
function account(value:unknown):ObservedAccount|undefined{
  if(!shape(value,['id','label','accountRevision','statusRevision','status'])||!id(value.id)||!label(value.label)||
    !revision(value.accountRevision)||!revision(value.statusRevision)||!status(value.status))return;
  return Object.freeze({id:value.id,label:value.label,accountRevision:value.accountRevision,statusRevision:value.statusRevision,status:value.status});
}
export function parseSnapshot(value:unknown):BrokerSnapshot|undefined{
  if(!shape(value,['scope','revision','accounts'])||!revision(value.revision)||!Array.isArray(value.accounts)||value.accounts.length>64||
    Object.getOwnPropertyNames(value.accounts).length!==value.accounts.length+1||Object.getOwnPropertySymbols(value.accounts).length!==0)return;
  const scope=parseScope(value.scope);
  if(!scope)return;
  const accounts:ObservedAccount[]=[];
  const seen=new Set<string>();
  for(let i=0;i<value.accounts.length;i++){
    const entry=Object.getOwnPropertyDescriptor(value.accounts,String(i));
    if(!entry||!Object.hasOwn(entry,'value')||!entry.enumerable)return;
    const parsed=account(entry.value);
    if(!parsed||seen.has(parsed.id))return;
    seen.add(parsed.id);accounts.push(parsed);
  }
  accounts.sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0);
  return Object.freeze({scope,revision:value.revision,accounts:Object.freeze(accounts)});
}
export function key(scope:DirectoryScope):string{return JSON.stringify(scope);}
export function parseRefresh(value:unknown):RefreshRequest|undefined{
  if(!shape(value,['key','expectedLocalRevision','expectedBrokerRevision'])||!id(value.key)||
     !localRevision(value.expectedLocalRevision)||!revision(value.expectedBrokerRevision))return;
  return {key:value.key,expectedLocalRevision:value.expectedLocalRevision,expectedBrokerRevision:value.expectedBrokerRevision};
}
export function parseSelect(value:unknown):SelectRequest|undefined{
  if(!shape(value,['key','expectedLocalRevision','expectedBrokerRevision','accountId','accountRevision','statusRevision'])||
    !id(value.key)||!revision(value.expectedLocalRevision)||!revision(value.expectedBrokerRevision)||
    !id(value.accountId)||!revision(value.accountRevision)||!revision(value.statusRevision))return;
  return {key:value.key,expectedLocalRevision:value.expectedLocalRevision,expectedBrokerRevision:value.expectedBrokerRevision,
    accountId:value.accountId,accountRevision:value.accountRevision,statusRevision:value.statusRevision};
}
