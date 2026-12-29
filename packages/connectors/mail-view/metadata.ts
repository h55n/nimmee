export interface MailViewScope {
  readonly workspaceId:string;
  readonly hostId:string;
  readonly installationId:string;
  readonly actorId:string;
  readonly provider:string;
  readonly accountId:string;
  readonly messageId:string;
  readonly accountRevision:number;
  readonly authorityRevision:number;
  readonly visibilityRevision:number;
  readonly messageRevision:number;
}
export interface Mailbox {readonly address:string;readonly displayName:string|null}
export interface SharedEnvelope {
  readonly from:Mailbox;
  readonly to:readonly Mailbox[];
  readonly cc:readonly Mailbox[];
  readonly subject:string;
  readonly sentAt:string;
}
export interface PrivateEnvelope extends SharedEnvelope {readonly bcc:readonly Mailbox[]}
export interface AttachmentDisplay {readonly attachmentId:string;readonly name:string;readonly mediaType:string;readonly sizeBytes:number}
export type Audience={readonly kind:'shared'}|{readonly kind:'private-owner';readonly ownerActorId:string};
const ID=/^[A-Za-z0-9_-]{1,96}(?![\s\S])/;
const DOT_ATOM=/^[A-Za-z0-9!#$%&'*+\-/=?^_`{|}~]+(?:\.[A-Za-z0-9!#$%&'*+\-/=?^_`{|}~]+)*(?![\s\S])/;
const DOMAIN_LABEL=/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?![\s\S])/;
const MEDIA_TYPE=/^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*(?![\s\S])/;
const SCOPE=['workspaceId','hostId','installationId','actorId','provider','accountId','messageId','accountRevision','authorityRevision','visibilityRevision','messageRevision'] as const;
const ENVELOPE=['from','to','cc','subject','sentAt'] as const;

export function shape(value:unknown,keys:readonly string[]):value is Record<string,unknown>{
  if(value===null||typeof value!=='object'||Array.isArray(value))return false;
  const prototype=Object.getPrototypeOf(value);
  if(prototype!==null&&prototype!==Object.prototype)return false;
  const descriptors=Object.getOwnPropertyDescriptors(value);
  return Reflect.ownKeys(descriptors).length===keys.length&&keys.every(key=>
    Object.hasOwn(descriptors,key)&&Object.hasOwn(descriptors[key],'value')&&descriptors[key].enumerable);
}
function id(value:unknown):value is string{return typeof value==='string'&&ID.test(value);}
function revision(value:unknown):value is number{return typeof value==='number'&&Number.isSafeInteger(value)&&value>=1&&value<=2147483647;}
function text(value:unknown,max:number):value is string{
  return typeof value==='string'&&value.length<=max&&Buffer.byteLength(value,'utf8')<=max&&
    Buffer.from(value,'utf8').toString('utf8')===value&&!/[\x00-\x1f\x7f-\x9f\u200e\u200f\u2028-\u202e\u2066-\u2069]/u.test(value);
}
function timestamp(value:unknown):value is string{
  if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z(?![\s\S])/.test(value))return false;
  try{return new Date(value).toISOString()===value;}catch{return false;}
}
export function parseScope(value:unknown):MailViewScope|undefined{
  if(!shape(value,SCOPE)||!id(value.workspaceId)||!id(value.hostId)||!id(value.installationId)||!id(value.actorId)||!id(value.provider)||
    !id(value.accountId)||!id(value.messageId)||!revision(value.accountRevision)||!revision(value.authorityRevision)||
    !revision(value.visibilityRevision)||!revision(value.messageRevision))return;
  return Object.freeze({workspaceId:value.workspaceId,hostId:value.hostId,installationId:value.installationId,actorId:value.actorId,provider:value.provider,
    accountId:value.accountId,messageId:value.messageId,accountRevision:value.accountRevision,authorityRevision:value.authorityRevision,
    visibilityRevision:value.visibilityRevision,messageRevision:value.messageRevision});
}
export function scopeKey(scope:MailViewScope):string{return JSON.stringify(scope);}
export function parseAudience(value:unknown,scope:MailViewScope):Audience|undefined{
  if(shape(value,['kind'])&&value.kind==='shared')return Object.freeze({kind:'shared'});
  if(shape(value,['kind','ownerActorId'])&&value.kind==='private-owner'&&value.ownerActorId===scope.actorId)
    return Object.freeze({kind:'private-owner',ownerActorId:scope.actorId});
}
function list(value:unknown,max:number):unknown[]|undefined{
  if(!Array.isArray(value)||value.length>max||Object.getOwnPropertyNames(value).length!==value.length+1||Object.getOwnPropertySymbols(value).length!==0)return;
  const result:unknown[]=[];
  for(let i=0;i<value.length;i++){
    const descriptor=Object.getOwnPropertyDescriptor(value,String(i));
    if(!descriptor||!Object.hasOwn(descriptor,'value')||!descriptor.enumerable)return;
    result.push(descriptor.value);
  }
  return result;
}
function mailbox(value:unknown):Mailbox|undefined{
  if(!shape(value,['address','displayName'])||typeof value.address!=='string'||value.address.length>254||
    /[^\x21-\x7e]/.test(value.address)||!(value.displayName===null||text(value.displayName,128)))return;
  const parts=value.address.split('@');
  if(parts.length!==2||parts[0].length>64||!DOT_ATOM.test(parts[0]))return;
  const domain=parts[1].split('.');
  if(domain.length<2||!domain.every(label=>DOMAIN_LABEL.test(label)))return;
  return Object.freeze({address:parts[0]+'@'+parts[1].toLowerCase(),displayName:value.displayName});
}
function mailboxes(value:unknown):readonly Mailbox[]|undefined{
  const array=list(value,64);
  if(!array)return;
  const parsed:Mailbox[]=[];
  for(const entry of array){
    const box=mailbox(entry);
    if(!box)return;
    parsed.push(box);
  }
  return Object.freeze(parsed);
}
function fields(value:Record<string,unknown>):SharedEnvelope|undefined{
  const from=mailbox(value.from),to=mailboxes(value.to),cc=mailboxes(value.cc);
  if(!from||!to||!cc||to.length+cc.length>64||!text(value.subject,512)||!timestamp(value.sentAt))return;
  return {from,to,cc,subject:value.subject,sentAt:value.sentAt};
}
export function sharedEnvelope(value:unknown):SharedEnvelope|undefined{
  if(!shape(value,ENVELOPE))return;
  const normalized=fields(value);
  return normalized?Object.freeze(normalized):undefined;
}
export function privateEnvelope(value:unknown):PrivateEnvelope|undefined{
  if(!shape(value,[...ENVELOPE,'bcc']))return;
  const base=fields(value),bcc=mailboxes(value.bcc);
  if(!base||!bcc||base.to.length+base.cc.length+bcc.length>64)return;
  return Object.freeze({...base,bcc});
}
export function parseAttachments(value:unknown):readonly AttachmentDisplay[]|undefined{
  const array=list(value,32);
  if(!array)return;
  const seen=new Set<string>(),result:AttachmentDisplay[]=[];
  for(const entry of array){
    if(!shape(entry,['attachmentId','name','mediaType','sizeBytes'])||!id(entry.attachmentId)||seen.has(entry.attachmentId)||
      !text(entry.name,255)||entry.name.trim()===''||entry.name==='.'||entry.name==='..'||/[\/\\:]/u.test(entry.name)||
      typeof entry.mediaType!=='string'||entry.mediaType.length>128||!MEDIA_TYPE.test(entry.mediaType)||
      typeof entry.sizeBytes!=='number'||!Number.isSafeInteger(entry.sizeBytes)||entry.sizeBytes<0||entry.sizeBytes>1073741824)return;
    seen.add(entry.attachmentId);
    result.push(Object.freeze({attachmentId:entry.attachmentId,name:entry.name,mediaType:entry.mediaType,sizeBytes:entry.sizeBytes}));
  }
  return Object.freeze(result);
}
