import {isProxy} from 'node:util/types';
import {ConversationViewState} from '../conversation-view-state/index.ts';
import {id,ordinal,scoped,type Scope} from '../conversation-view-state/spec.ts';
import {decodeReadReply,messageText,MAX_DISPLAYED,type ReadReply,type ReadView} from '../../../packages/ui/conversation-read-marker/model.ts';
export type SelectedMessage={readonly position:string;readonly text:string};
export type SelectedWindow={readonly scope:Scope;readonly conversationId:string;readonly epoch:string;readonly visibilityRevision:string;readonly displayRevision:string;readonly requestKey:string;readonly through:string;readonly messages:readonly SelectedMessage[]};
export type CurrentWindow={readonly selection:SelectedWindow;readonly recordable:true};
export type ConversationReadMarker={refresh():ReadReply;mark():ReadReply};
function record(value:unknown,keys:readonly string[]):Record<string,unknown>|undefined{
  if(typeof value!=='object'||value===null||isProxy(value)||Array.isArray(value))return;
  const p=Object.getPrototypeOf(value);if(p!==Object.prototype&&p!==null)return;
  const own=Reflect.ownKeys(value);if(own.length!==keys.length||!keys.every(k=>own.includes(k)))return;
  const result:Record<string,unknown>=Object.create(null);
  for(const k of keys){const d=Object.getOwnPropertyDescriptor(value,k);if(!d||!d.enumerable||!Object.hasOwn(d,'value'))return;result[k]=d.value;}
  return result;
}
function textId(value:unknown):value is string{return typeof value==='string'&&value.length>=1&&value.length<=96&&!/[^A-Za-z0-9_-]/.test(value);}
function snapshot(value:unknown):SelectedWindow|undefined{
  const r=record(value,['scope','conversationId','epoch','visibilityRevision','displayRevision','requestKey','through','messages']);
  if(!r||!textId(r.displayRevision)||!textId(r.requestKey))return;
  const s=record(r.scope,['workspaceId','viewerId','authorizationRevision','policyRevision']);if(!s)return;
  if(typeof r.messages!=='object'||r.messages===null||isProxy(r.messages)||!Array.isArray(r.messages)||Object.getPrototypeOf(r.messages)!==Array.prototype||r.messages.length<1||r.messages.length>MAX_DISPLAYED||Reflect.ownKeys(r.messages).length!==r.messages.length+1)return;
  const messages:SelectedMessage[]=[];let previous=0n;
  for(let i=0;i<r.messages.length;i++){
    const d=Object.getOwnPropertyDescriptor(r.messages,String(i));if(!d||!d.enumerable||!Object.hasOwn(d,'value'))return;
    const m=record(d.value,['position','text']);if(!m||!messageText(m.text))return;
    const position=ordinal(m.position),n=BigInt(position);if(n<=previous)return;previous=n;
    messages.push(Object.freeze({position,text:m.text}));
  }
  const through=ordinal(r.through);if(through!==messages[messages.length-1].position)return;
  return Object.freeze({scope:scoped(s),conversationId:id(r.conversationId),epoch:ordinal(r.epoch),visibilityRevision:ordinal(r.visibilityRevision),displayRevision:r.displayRevision,requestKey:r.requestKey,through,messages:Object.freeze(messages)});
}
export function createConversationReadMarker(service:ConversationViewState,selected:unknown,readCurrent:()=>unknown):ConversationReadMarker{
  const unavailable=():ReadReply=>({kind:'unavailable'}),denied=():ReadReply=>({kind:'denied'}),unknown=():ReadReply=>({kind:'unknown'});
  let initial:SelectedWindow|undefined;
  try{initial=snapshot(selected);}catch{return {refresh:denied,mark:denied};}
  if(!initial)return {refresh:denied,mark:denied};
  const bound=initial,signature=JSON.stringify(bound);
  function current():boolean{
    const r=record(readCurrent(),['selection','recordable']);if(!r||r.recordable!==true)return false;
    const fresh=snapshot(r.selection);return fresh!==undefined&&JSON.stringify(fresh)===signature;
  }
  function readView():ReadView|undefined{
    const native=service.get(bound.scope,bound.conversationId);
    if(native.conversationId!==bound.conversationId||native.epoch!==bound.epoch||native.visibilityRevision!==bound.visibilityRevision)return;
    const through=BigInt(ordinal(native.readThrough));
    const result=decodeReadReply({kind:'view',messages:bound.messages.map(m=>({text:m.text,read:BigInt(m.position)<=through})),displayedRead:through>=BigInt(bound.through),manualUnread:native.manualUnread,hasUnread:native.hasUnread});
    return result?.kind==='view'?result:undefined;
  }
  return {
    refresh(){try{if(!current())return denied();const result=readView();if(!result||!current())return denied();return result;}catch{return unavailable();}},
    mark(){
      let attempted=false;
      try{
        if(!current()||!readView()||!current())return denied();
        attempted=true;
        const receipt=service.execute(bound.scope,{kind:'read',conversationId:bound.conversationId,epoch:bound.epoch,visibilityRevision:bound.visibilityRevision,key:bound.requestKey,through:bound.through});
        if(receipt.outcome.kind!=='read'||BigInt(ordinal(receipt.outcome.through))<BigInt(bound.through))return unknown();
        const result=readView();if(!result?.displayedRead||!current())return unknown();
        return {kind:'marked',view:result};
      }catch{return attempted?unknown():unavailable();}
    },
  };
}
