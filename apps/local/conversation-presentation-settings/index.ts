import {types} from 'node:util';
import {ConversationViewState,type Snapshot} from '../conversation-view-state/index.ts';
import {command,id,ordinal,prefKeys,scoped,type Command,type Preferences,type Scope} from '../conversation-view-state/spec.ts';
export type SettingsView=Readonly<{status:'current';epoch:string;visibilityRevision:string;preferences:Preferences;preferencesRevision:string;manualUnread:boolean;manualRevision:string;hasUnread:boolean}>;
export type SettingsRead=SettingsView|Readonly<{status:'unavailable'}>;
export type SettingsCommand=Readonly<{key:string;epoch:string;visibilityRevision:string;expected:string}>&(
  Readonly<{kind:'preferences';patch:Partial<Preferences>}>|Readonly<{kind:'manual-unread';unread:boolean}>
);
export type SettingsAction=Readonly<{outcome:'confirmed';view:SettingsView}>|Readonly<{outcome:'unknown'|'changed'|'rejected'}>;
const UNAVAILABLE=Object.freeze({status:'unavailable'} as const),UNKNOWN=Object.freeze({outcome:'unknown'} as const),CHANGED=Object.freeze({outcome:'changed'} as const),REJECTED=Object.freeze({outcome:'rejected'} as const);
function record(raw:unknown):Record<string,unknown>{
  if(!raw||typeof raw!=='object'||Array.isArray(raw)||types.isProxy(raw))throw new Error('Invalid settings input');
  const proto=Object.getPrototypeOf(raw),d=Object.getOwnPropertyDescriptors(raw),keys=Reflect.ownKeys(d);
  if((proto!==Object.prototype&&proto!==null)||keys.some(k=>typeof k!=='string'||!Object.hasOwn(d[k],'value')||!d[k].enumerable))throw new Error('Invalid settings input');
  return Object.fromEntries(keys.map(k=>[k,d[k as string].value]));
}
function exact(o:Record<string,unknown>,keys:readonly string[]){if(Reflect.ownKeys(o).length!==keys.length||keys.some(k=>!Object.hasOwn(o,k)))throw new Error('Invalid settings input');}
function strictScope(raw:unknown):Scope{const o=record(raw);exact(o,['workspaceId','viewerId','authorizationRevision','policyRevision']);return scoped(o);}
function parse(raw:unknown,conversationId:string):Command{
  const o=record(raw),common=['kind','key','epoch','visibilityRevision','expected'];
  if(typeof o.key!=='string'||!/^[A-Za-z0-9_-]{1,96}(?![\s\S])/.test(o.key))throw new Error('Invalid settings key');
  const base={conversationId,key:o.key,epoch:ordinal(o.epoch),visibilityRevision:ordinal(o.visibilityRevision),expected:ordinal(o.expected)};
  if(o.kind==='preferences'){
    exact(o,[...common,'patch']);const patch=record(o.patch),keys=Object.keys(patch);
    if(keys.length===0||keys.some(k=>!(prefKeys as readonly string[]).includes(k)||typeof patch[k]!=='boolean'))throw new Error('Invalid settings patch');
    return command({...base,kind:'preferences',patch});
  }
  if(o.kind==='manual-unread'){
    exact(o,[...common,'unread']);if(typeof o.unread!=='boolean')throw new Error('Invalid unread flag');return command({...base,kind:'manual-unread',unread:o.unread});
  }
  throw new Error('Invalid settings operation');
}
function projection(s:Snapshot):SettingsView{
  return Object.freeze({status:'current',epoch:s.epoch,visibilityRevision:s.visibilityRevision,preferences:Object.freeze({...s.preferences}),preferencesRevision:s.preferencesRevision,manualUnread:s.manualUnread,manualRevision:s.manualRevision,hasUnread:s.hasUnread});
}
export function bindConversationPresentation(store:ConversationViewState,verifiedScope:Scope,selectedConversationId:string){
  const scope=strictScope(verifiedScope),conversationId=id(selectedConversationId);let connected=true;
  function read():SettingsRead{
    if(!connected)return UNAVAILABLE;
    try{
      const first=store.get(scope,conversationId),fresh=store.get(scope,conversationId);
      if(!connected||first.conversationId!==conversationId||fresh.conversationId!==conversationId||JSON.stringify(first)!==JSON.stringify(fresh))return UNAVAILABLE;
      return projection(fresh);
    }catch{return UNAVAILABLE;}
  }
  function apply(raw:unknown):SettingsAction{
    if(!connected)return UNKNOWN;
    let req:Command;try{req=parse(raw,conversationId);}catch{return REJECTED;}
    if(req.kind==='read')return REJECTED;
    try{
      const result=store.execute(scope,req),fresh=read();if(fresh.status!=='current')return UNKNOWN;
      if(fresh.epoch!==req.epoch||fresh.visibilityRevision!==req.visibilityRevision)return CHANGED;
      const expected=(BigInt(req.expected)+1n).toString();
      if(req.kind==='preferences'){
        if(result.outcome.kind!=='preferences'||result.outcome.revision!==expected||fresh.preferencesRevision!==expected||prefKeys.some(k=>Object.hasOwn(req.patch,k)&&fresh.preferences[k]!==req.patch[k]))return CHANGED;
      }else{
        if(result.outcome.kind!=='manual-unread'||result.outcome.revision!==expected||result.outcome.unread!==req.unread||fresh.manualRevision!==expected||fresh.manualUnread!==req.unread)return CHANGED;
      }
      return Object.freeze({outcome:'confirmed',view:fresh});
    }catch{return UNKNOWN;}
  }
  return Object.freeze({read,apply,disconnect(){connected=false;}});
}
