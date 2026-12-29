import type { AttachmentDisplay,AuthorizedPartRecord,BrokerReply,Charset,Encoding,MailViewScope,ParsedPart,PrivateEnvelope,SharedEnvelope,TrustedMailSource } from '../index.ts';
export const scope:MailViewScope={workspaceId:'w1',hostId:'h1',installationId:'install1',actorId:'owner1',provider:'mail-provider',accountId:'account1',
  messageId:'message1',accountRevision:1,authorityRevision:1,visibilityRevision:1,messageRevision:1};
export const byteText=(text:string):Uint8Array=>Buffer.from(text,'utf8');
export const encoded=(text:string):Uint8Array=>{
  const b64=Buffer.from(text,'utf8').toString('base64');
  return byteText((b64.match(/.{1,76}/g)??[]).join('\r\n'));
};
export const part=(bytes:Uint8Array,transferEncoding:Encoding='7bit',charset:Charset='utf-8'):ParsedPart=>({contentType:'text/plain',charset,transferEncoding,bytes});
export const envelope:SharedEnvelope={from:{address:'sender@EXAMPLE.TEST',displayName:'Synthetic sender'},to:[{address:'recipient@example.test',displayName:null}],
  cc:[{address:'copy@example.test',displayName:'Synthetic copy'}],subject:'Synthetic subject',sentAt:'2026-12-27T12:00:00.000Z'};
export const privateEnvelope:PrivateEnvelope={...envelope,bcc:[{address:'hidden@example.test',displayName:'Private copy'}]};
export const attachments:readonly AttachmentDisplay[]=[{attachmentId:'att1',name:'diagram.png',mediaType:'image/png',sizeBytes:24}];
export const record=(sourcePart=part(byteText('Hello\r\n> Prior text')),subject=scope):Extract<AuthorizedPartRecord,{audience:{kind:'shared'}}>=>({
  scope:subject,audience:{kind:'shared'},envelope,part:sourcePart,attachments,
});
export const privateRecord=(sourcePart=part(byteText('Private message'))):Extract<AuthorizedPartRecord,{audience:{kind:'private-owner'}}>=>({
  scope,audience:{kind:'private-owner',ownerActorId:scope.actorId},envelope:privateEnvelope,part:sourcePart,attachments,
});
export function harness(input:AuthorizedPartRecord=record()){
  let reply:BrokerReply={status:'current',record:input},calls=0;
  let onResolve:((calls:number,subject:MailViewScope)=>BrokerReply)|undefined;
  const source:TrustedMailSource={resolve(subject){calls++;return onResolve?onResolve(calls,subject):reply;}};
  return {source,get calls(){return calls;},get reply(){return reply;},set reply(value){reply=value;},
    onResolve(fn:typeof onResolve){onResolve=fn;}};
}
