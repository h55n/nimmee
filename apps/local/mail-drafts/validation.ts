export interface Subject {
  workspaceId: string;
  hostId: string;
  actorId: string;
  provider: string;
  accountId: string;
  authorityRevision: number;
  accountRevision: number;
}
export interface Fence extends Subject { state: 'active' | 'revoked' }
export interface AttachmentRef { artifactId: string; digest: string }
export interface DraftContent {
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  body: string;
  attachments: AttachmentRef[];
}
export interface CreateCommand { id: string; key: string; content: DraftContent }
export interface EditCommand extends CreateCommand { expectedRevision: number }

const SUBJECT_KEYS = ['workspaceId','hostId','actorId','provider','accountId','authorityRevision','accountRevision'] as const;
const ID = /^[A-Za-z0-9_-]{1,96}(?![\s\S])/;
const DIGEST = /^[a-f0-9]{64}(?![\s\S])/;
const DOT_ATOM = /^[A-Za-z0-9!#$%&'*+\-/=?^_`{|}~]+(?:\.[A-Za-z0-9!#$%&'*+\-/=?^_`{|}~]+)*(?![\s\S])/;
const DOMAIN_LABEL = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?![\s\S])/;
const MAX_BODY_BYTES = 65536;
export const MAX_SUBJECT_BYTES = 512;

export function id(value: unknown): value is string { return typeof value === 'string' && ID.test(value); }
export function revision(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 && value <= 2147483647;
}
function shaped(value: unknown, keys: readonly string[]): value is Record<string,unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  if (proto !== null && proto !== Object.prototype) return false;
  const descriptors = Object.getOwnPropertyDescriptors(value);
  return Reflect.ownKeys(descriptors).length === keys.length && keys.every(key =>
    Object.hasOwn(descriptors,key) && Object.hasOwn(descriptors[key],'value') && descriptors[key].enumerable);
}
function subjectFields(value: Record<string,unknown>): Subject | undefined {
  if (!(id(value.workspaceId) && id(value.hostId) && id(value.actorId) && id(value.provider) && id(value.accountId) &&
        revision(value.authorityRevision) && revision(value.accountRevision))) return;
  return {workspaceId:value.workspaceId,hostId:value.hostId,actorId:value.actorId,provider:value.provider,accountId:value.accountId,
    authorityRevision:value.authorityRevision,accountRevision:value.accountRevision};
}
export function parseSubject(value: unknown): Subject | undefined {
  return shaped(value,SUBJECT_KEYS) ? subjectFields(value) : undefined;
}
export function parseFence(value: unknown): Fence | undefined {
  if (!shaped(value,[...SUBJECT_KEYS,'state']) || (value.state !== 'active' && value.state !== 'revoked')) return;
  const subject=subjectFields(value);
  return subject ? {...subject,state:value.state} : undefined;
}
function validText(value: unknown, max: number, forbidden: RegExp): value is string {
  return typeof value==='string' && value.length<=max && Buffer.byteLength(value,'utf8')<=max &&
    Buffer.from(value,'utf8').toString('utf8')===value && !forbidden.test(value);
}
export function validDraftSubject(value: unknown): value is string {
  return validText(value,MAX_SUBJECT_BYTES,/[\x00-\x1f\x7f-\x9f\u2028\u2029]/u);
}
function mailbox(value: unknown): string | undefined {
  if (typeof value!=='string' || value.length>254 || /[^\x21-\x7e]/.test(value)) return;
  const parts=value.split('@');
  if (parts.length!==2 || parts[0].length>64 || !DOT_ATOM.test(parts[0])) return;
  const domain=parts[1].split('.');
  if (domain.length<2 || !domain.every(label=>DOMAIN_LABEL.test(label))) return;
  return parts[0]+'@'+parts[1].toLowerCase();
}
function boundedArray(value:unknown,max:number):unknown[]|undefined {
  if(!Array.isArray(value)||value.length>max||Object.getOwnPropertyNames(value).length!==value.length+1||Object.getOwnPropertySymbols(value).length!==0) return;
  const items:unknown[]=[];
  for(let i=0;i<value.length;i++){
    const entry=Object.getOwnPropertyDescriptor(value,String(i));
    if(!entry||!Object.hasOwn(entry,'value')||!entry.enumerable) return;
    items.push(entry.value);
  }
  return items;
}
function recipientList(value: unknown, seen: Set<string>): string[] | undefined {
  const input=boundedArray(value,64);
  if(!input) return;
  const result:string[]=[];
  for (const item of input) {
    const address=mailbox(item);
    if (!address || seen.size>=64 || seen.has(address.toLowerCase())) return;
    seen.add(address.toLowerCase());
    result.push(address);
  }
  return result;
}
export function parseContent(value: unknown): DraftContent | undefined {
  if (!shaped(value,['to','cc','bcc','subject','body','attachments']) ||
      !validDraftSubject(value.subject) ||
      !validText(value.body,MAX_BODY_BYTES,/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/u) ||
      !Array.isArray(value.attachments)) return;
  const references=boundedArray(value.attachments,16);
  if(!references)return;
  const seen=new Set<string>();
  const to=recipientList(value.to,seen), cc=recipientList(value.cc,seen), bcc=recipientList(value.bcc,seen);
  if (!(to && cc && bcc)) return;
  const attachmentIds=new Set<string>();
  const attachments:AttachmentRef[]=[];
  for (const ref of references) {
    if (!shaped(ref,['artifactId','digest']) || !id(ref.artifactId) || typeof ref.digest!=='string' ||
        !DIGEST.test(ref.digest) || attachmentIds.has(ref.artifactId)) return;
    attachmentIds.add(ref.artifactId);
    attachments.push({artifactId:ref.artifactId,digest:ref.digest});
  }
  return {to,cc,bcc,subject:value.subject,body:value.body,attachments};
}
export function parseCreate(input: unknown): CreateCommand | undefined {
  if (!shaped(input,['id','key','content']) || !id(input.id) || !id(input.key)) return;
  const content=parseContent(input.content);
  return content ? {id:input.id,key:input.key,content} : undefined;
}
export function parseEdit(input: unknown): EditCommand | undefined {
  if (!shaped(input,['id','key','content','expectedRevision']) || !id(input.id) || !id(input.key) || !revision(input.expectedRevision)) return;
  const content=parseContent(input.content);
  return content ? {id:input.id,key:input.key,expectedRevision:input.expectedRevision,content} : undefined;
}
