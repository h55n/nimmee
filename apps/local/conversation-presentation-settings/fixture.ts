import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {ConversationViewState,type Broker} from '../conversation-view-state/index.ts';
import type {Operation,Scope} from '../conversation-view-state/spec.ts';
import {bindConversationPresentation} from './index.ts';
export const owner:Scope=Object.freeze({workspaceId:'fixture-workspace',viewerId:'fixture-viewer',authorizationRevision:'3',policyRevision:'9'});
export const other:Scope=Object.freeze({...owner,viewerId:'fixture-other'});
export const selected='fixture-conversation';
export function createSettingsFixture(){
  const path=join(mkdtempSync(join(tmpdir(),'nimmee-presentation-settings-')),'view.sqlite');
  const state={epoch:'1',visibilityRevision:'4',highestVisible:'7',accessible:true,currentAuth:'3',currentPolicy:'9',revokeAfter:null as Operation|null};
  const recognized=(s:Scope)=>s.workspaceId===owner.workspaceId&&[owner.viewerId,other.viewerId].includes(s.viewerId)&&s.authorizationRevision===state.currentAuth&&s.policyRevision===state.currentPolicy;
  const broker:Broker={
    visible(s,conversationId,operation){
      if(!recognized(s)||conversationId!==selected||!state.accessible)return null;
      const view={workspaceId:s.workspaceId,viewerId:s.viewerId,conversationId,epoch:state.epoch,visibilityRevision:state.visibilityRevision,highestVisible:state.highestVisible};
      if(state.revokeAfter===operation){state.revokeAfter=null;state.accessible=false;}
      return view;
    },
    recordable(s,v,p){return recognized(s)&&state.accessible&&v.conversationId===selected&&v.epoch===state.epoch&&v.visibilityRevision===state.visibilityRevision&&p==='7'&&state.highestVisible==='7';},
  };
  const open=()=>new ConversationViewState(path,broker);
  let store=open(),port=bindConversationPresentation(store,owner,selected),otherPort=bindConversationPresentation(store,other,selected),closed=false,reads=0,actions=0;
  function closeBindings(){port.disconnect();otherPort.disconnect();}
  return {state,read(){reads++;return port.read();},apply(raw:unknown){actions++;return port.apply(raw);},
    get bound(){return port;},get alternate(){return otherPort;},borrow(scope:Scope,conversationId=selected){return bindConversationPresentation(store,scope,conversationId);},
    nativeRead(scope=owner){return store.get(scope,selected);},
    seedKnownRead(){return store.execute(owner,{kind:'read',key:'fixture-known-visible-position',conversationId:selected,epoch:state.epoch,visibilityRevision:state.visibilityRevision,through:'7'});},
    reopen(){if(closed)throw new Error('Fixture closed');closeBindings();store.close();store=open();port=bindConversationPresentation(store,owner,selected);otherPort=bindConversationPresentation(store,other,selected);},
    counts(){const db=new DatabaseSync(path,{readOnly:true});try{return {receipts:Number(db.prepare('SELECT count(*) n FROM receipt').get()?.n),preferences:Number(db.prepare('SELECT count(*) n FROM viewer_pref').get()?.n),markers:Number(db.prepare('SELECT count(*) n FROM marker').get()?.n),reads,actions};}finally{db.close();}},
    close(){if(!closed){closeBindings();store.close();closed=true;}},
  };
}
