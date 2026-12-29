import {isProxy} from 'node:util/types';
import type {ConversationViewState} from '../conversation-view-state/index.ts';
import {id,ordinal,scoped,type Scope} from '../conversation-view-state/spec.ts';
import {decodeReadReply,messageText,MAX_DISPLAYED,type ReadView} from '../../../packages/ui/conversation-read-marker/model.ts';
import type {SelectedMessage} from './index.ts';

export type VisiblePrefixContext=Readonly<{scope:Scope;conversationId:string;epoch:string;visibilityRevision:string;displayRevision:string;displayId:string;highestVisible:string}>;
export type VisiblePrefixSelection=Readonly<{context:VisiblePrefixContext;through:string;messages:readonly SelectedMessage[]}>;
export type VisiblePrefixWitness=VisiblePrefixSelection&Readonly<{complete:true}>;
export type VisiblePrefixReply=ReadView|{kind:'denied'}|{kind:'unavailable'};
export type VisiblePrefixReader=Readonly<{refresh():VisiblePrefixReply}>;

function exact(value:unknown,keys:readonly string[]):Record<string,unknown>|undefined{
  if(typeof value!=='object'||value===null||isProxy(value)||Array.isArray(value))return;
  const p=Object.getPrototypeOf(value);if(p!==Object.prototype&&p!==null)return;
  const own=Reflect.ownKeys(value);if(own.length!==keys.length||!keys.every(key=>own.includes(key)))return;
  const result:Record<string,unknown>=Object.create(null);
  for(const key of keys){const d=Object.getOwnPropertyDescriptor(value,key);if(!d||!d.enumerable||!Object.hasOwn(d,'value'))return;result[key]=d.value;}
  return result;
}
function displayId(value:unknown):value is string{return typeof value==='string'&&value.length>=1&&value.length<=96&&!/[^A-Za-z0-9_-]/.test(value);}
function selection(value:unknown,witness:boolean):VisiblePrefixSelection|undefined{
  const r=exact(value,witness?['context','through','messages','complete']:['context','through','messages']);
  if(!r||(witness&&r.complete!==true))return;
  const c=exact(r.context,['scope','conversationId','epoch','visibilityRevision','displayRevision','displayId','highestVisible']);
  if(!c||!displayId(c.displayRevision)||!displayId(c.displayId))return;
  const s=exact(c.scope,['workspaceId','viewerId','authorizationRevision','policyRevision']);if(!s)return;
  const context=Object.freeze({scope:scoped(s),conversationId:id(c.conversationId),epoch:ordinal(c.epoch),visibilityRevision:ordinal(c.visibilityRevision),displayRevision:c.displayRevision,displayId:c.displayId,highestVisible:ordinal(c.highestVisible)});
  const raw=r.messages;
  if(typeof raw!=='object'||raw===null||isProxy(raw)||!Array.isArray(raw)||Object.getPrototypeOf(raw)!==Array.prototype||raw.length<1||raw.length>MAX_DISPLAYED||Reflect.ownKeys(raw).length!==raw.length+1)return;
  const messages:SelectedMessage[]=[];let previous=0n;
  for(let i=0;i<raw.length;i++){
    const d=Object.getOwnPropertyDescriptor(raw,String(i));if(!d||!d.enumerable||!Object.hasOwn(d,'value'))return;
    const m=exact(d.value,['position','text']);if(!m||!messageText(m.text))return;
    const position=ordinal(m.position),n=BigInt(position);if(n<=previous)return;previous=n;
    messages.push(Object.freeze({position,text:m.text}));
  }
  const through=ordinal(r.through);
  if(through!==messages[messages.length-1].position||previous>BigInt(context.highestVisible))return;
  return Object.freeze({context,through,messages:Object.freeze(messages)});
}
export function createVisiblePrefixReader(service:Pick<ConversationViewState,'get'>,selected:unknown,readCurrentPrefix?:(context:VisiblePrefixContext)=>unknown):VisiblePrefixReader{
  const denied=():VisiblePrefixReply=>({kind:'denied'}),unavailable=():VisiblePrefixReply=>({kind:'unavailable'});
  if(typeof readCurrentPrefix!=='function')return {refresh:unavailable};
  let bound:VisiblePrefixSelection|undefined;
  try{bound=selection(selected,false);}catch{return {refresh:denied};}
  if(!bound)return {refresh:denied};
  const initial=bound,context=initial.context,signature=JSON.stringify(initial);
  function current():boolean{
    const proof=selection(readCurrentPrefix!(context),true);
    return proof!==undefined&&JSON.stringify(proof)===signature;
  }
  return {refresh(){
    try{
      if(!current())return denied();
      const native=service.get(context.scope,context.conversationId);
      if(native.conversationId!==context.conversationId||native.epoch!==context.epoch||native.visibilityRevision!==context.visibilityRevision)return denied();
      const through=BigInt(ordinal(native.readThrough)),highest=BigInt(context.highestVisible);
      if(through>highest||native.hasUnread!==(native.manualUnread||through<highest))return denied();
      const result=decodeReadReply({kind:'view',messages:initial.messages.map(m=>({text:m.text,read:BigInt(m.position)<=through})),displayedRead:through>=BigInt(initial.through),manualUnread:native.manualUnread,hasUnread:native.hasUnread});
      if(result?.kind!=='view'||!current())return denied();
      return result;
    }catch{return unavailable();}
  }};
}
