import { createHash } from 'node:crypto';
import { parseScope,scopeKey,parseAudience,sharedEnvelope,privateEnvelope,parseAttachments,shape,type MailViewScope,type AttachmentDisplay,type Audience,type SharedEnvelope,type PrivateEnvelope } from './metadata.ts';
import { copyTransfer,decodePlainTransfer,type Charset,type Encoding,type LiteralBody,type TransferFailure } from './transfer.ts';

export type { MailViewScope,Mailbox,AttachmentDisplay,Audience,SharedEnvelope,PrivateEnvelope } from './metadata.ts';
export type { Charset,Encoding,LiteralBody,QuoteRange } from './transfer.ts';
export { MAIL_VIEW_LIMITS } from './transfer.ts';
export interface ParsedPart {readonly contentType:'text/plain';readonly charset:Charset;readonly transferEncoding:Encoding;readonly bytes:Uint8Array}
type PublicRecord={readonly scope:MailViewScope;readonly part:ParsedPart;readonly attachments:readonly AttachmentDisplay[]};
export type AuthorizedPartRecord=PublicRecord&({readonly audience:{kind:'shared'};readonly envelope:SharedEnvelope}|
  {readonly audience:{kind:'private-owner';ownerActorId:string};readonly envelope:PrivateEnvelope});
export type BrokerReply={status:'current';record:AuthorizedPartRecord}|{status:'denied'}|{status:'unavailable'};
export interface TrustedMailSource {resolve(scope:MailViewScope):BrokerReply}
type Failure={status:'denied'|'unavailable'|'invalid-metadata'|'unsupported-content'|'unsupported-charset'|'unsupported-encoding'|'stale-view'|TransferFailure};
type Projection={status:'view';renderAs:'textContent';body:LiteralBody;attachments:readonly AttachmentDisplay[]}&
  ({audience:'shared';envelope:SharedEnvelope}|{audience:'private-owner';envelope:PrivateEnvelope});
export type MailViewResult=Projection|Failure;
type Snapshot={scope:MailViewScope;audience:Audience;envelope:SharedEnvelope|PrivateEnvelope;attachments:readonly AttachmentDisplay[];part:ParsedPart;fingerprint:string};
type Capture={status:'current';value:Snapshot}|Failure;

function capture(source:TrustedMailSource,scope:MailViewScope):Capture{
  try{
    const reply=source.resolve(scope);
    if(shape(reply,['status'])&&(reply.status==='unavailable'||reply.status==='denied'))return {status:reply.status};
    if(!shape(reply,['status','record'])||reply.status!=='current'||!shape(reply.record,['scope','audience','envelope','part','attachments']))
      return {status:'invalid-metadata'};
    const record=reply.record;
    const current=parseScope(record.scope);
    if(!current||scopeKey(current)!==scopeKey(scope))return {status:'denied'};
    const audience=parseAudience(record.audience,scope);
    if(!audience)return {status:'denied'};
    const envelope=audience.kind==='private-owner'?privateEnvelope(record.envelope):sharedEnvelope(record.envelope);
    const attachments=parseAttachments(record.attachments);
    if(!envelope||!attachments||!shape(record.part,['contentType','charset','transferEncoding','bytes']))return {status:'invalid-metadata'};
    if(record.part.contentType!=='text/plain')return {status:'unsupported-content'};
    if(record.part.charset!=='utf-8'&&record.part.charset!=='us-ascii')return {status:'unsupported-charset'};
    if(record.part.transferEncoding!=='7bit'&&record.part.transferEncoding!=='8bit'&&record.part.transferEncoding!=='base64'&&record.part.transferEncoding!=='quoted-printable')
      return {status:'unsupported-encoding'};
    const snapshot=copyTransfer(record.part.bytes);
    if(snapshot.status!=='ok')return {status:snapshot.status};
    const part:ParsedPart={contentType:'text/plain',charset:record.part.charset,transferEncoding:record.part.transferEncoding,bytes:snapshot.bytes};
    const byteDigest=createHash('sha256').update(part.bytes).digest('hex');
    const fingerprint=createHash('sha256').update(JSON.stringify({scope:current,audience,envelope,attachments,contentType:part.contentType,
      charset:part.charset,transferEncoding:part.transferEncoding,byteDigest})).digest('hex');
    return {status:'current',value:{scope:current,audience,envelope,attachments,part,fingerprint}};
  }catch{return {status:'unavailable'};}
}
function same(initial:Snapshot,candidate:Capture):boolean{
  return candidate.status==='current'&&initial.fingerprint===candidate.value.fingerprint;
}
export function renderPlainMailView(scopeInput:unknown,source:TrustedMailSource):MailViewResult{
  let scope:MailViewScope|undefined;
  try{scope=parseScope(scopeInput);}catch{return {status:'denied'};}
  if(!scope)return {status:'denied'};
  const current=capture(source,scope);
  if(current.status!=='current')return current;
  const snapshot=current.value;
  if(!same(snapshot,capture(source,scope)))return {status:'stale-view'};
  const decoded=decodePlainTransfer(snapshot.part.bytes,snapshot.part.transferEncoding,snapshot.part.charset);
  if(!same(snapshot,capture(source,scope)))return {status:'stale-view'};
  if(decoded.status!=='ok')return {status:decoded.status};
  const common={status:'view' as const,renderAs:'textContent' as const,body:decoded.body,attachments:snapshot.attachments};
  if(snapshot.audience.kind==='private-owner'&&'bcc' in snapshot.envelope)
    return Object.freeze({...common,audience:'private-owner',envelope:snapshot.envelope});
  if(snapshot.audience.kind==='shared'&&!('bcc' in snapshot.envelope))
    return Object.freeze({...common,audience:'shared',envelope:snapshot.envelope});
  return {status:'invalid-metadata'};
}
