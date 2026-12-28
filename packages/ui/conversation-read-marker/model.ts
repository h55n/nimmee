export type MessageReadView={text:string;read:boolean};
export type ReadView={kind:'view';messages:MessageReadView[];displayedRead:boolean;manualUnread:boolean;hasUnread:boolean};
export type ReadReply=ReadView|{kind:'marked';view:ReadView}|{kind:'denied'}|{kind:'unavailable'}|{kind:'unknown'};
export const MAX_DISPLAYED=16;
export const MAX_MESSAGE_BYTES=1024;
export function messageText(value:unknown):value is string{
  if(typeof value!=='string'||value.length<1||value.length>MAX_MESSAGE_BYTES||/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(value))return false;
  const encoded=new TextEncoder().encode(value);return encoded.byteLength<=MAX_MESSAGE_BYTES&&new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(encoded)===value;
}
function record(value:unknown,keys:readonly string[]):Record<string,unknown>|undefined{
  if(typeof value!=='object'||value===null||Array.isArray(value))return;
  const p=Object.getPrototypeOf(value);if(p!==Object.prototype&&p!==null)return;
  const own=Reflect.ownKeys(value);if(own.length!==keys.length||!keys.every(k=>own.includes(k)))return;
  const result:Record<string,unknown>=Object.create(null);
  for(const k of keys){const d=Object.getOwnPropertyDescriptor(value,k);if(!d||!d.enumerable||!Object.hasOwn(d,'value'))return;result[k]=d.value;}
  return result;
}
function view(value:unknown):ReadView|undefined{
  const r=record(value,['kind','messages','displayedRead','manualUnread','hasUnread']);
  if(!r||r.kind!=='view'||typeof r.displayedRead!=='boolean'||typeof r.manualUnread!=='boolean'||typeof r.hasUnread!=='boolean'||(r.manualUnread&&!r.hasUnread)||(!r.displayedRead&&!r.hasUnread))return;
  if(!Array.isArray(r.messages)||Object.getPrototypeOf(r.messages)!==Array.prototype||r.messages.length<1||r.messages.length>MAX_DISPLAYED||Reflect.ownKeys(r.messages).length!==r.messages.length+1)return;
  const messages:MessageReadView[]=[];let unread=false;
  for(let i=0;i<r.messages.length;i++){
    const d=Object.getOwnPropertyDescriptor(r.messages,String(i));if(!d||!d.enumerable||!Object.hasOwn(d,'value'))return;
    const m=record(d.value,['text','read']);if(!m||!messageText(m.text)||typeof m.read!=='boolean'||(unread&&m.read))return;
    if(!m.read)unread=true;messages.push({text:m.text,read:m.read});
  }
  if(r.displayedRead===unread)return;
  return {kind:'view',messages,displayedRead:r.displayedRead,manualUnread:r.manualUnread,hasUnread:r.hasUnread};
}
export function decodeReadReply(value:unknown):ReadReply|undefined{
  try{
    const single=record(value,['kind']);if(single?.kind==='denied'||single?.kind==='unavailable'||single?.kind==='unknown')return {kind:single.kind};
    const marked=record(value,['kind','view']);if(marked?.kind==='marked'){const result=view(marked.view);return result?.displayedRead?{kind:'marked',view:result}:undefined;}
    return view(value);
  }catch{return;}
}
