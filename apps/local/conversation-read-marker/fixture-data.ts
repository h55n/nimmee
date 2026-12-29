import {mkdtempSync,realpathSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {ConversationViewState,type Broker} from '../conversation-view-state/index.ts';
import type {Scope} from '../conversation-view-state/spec.ts';
import {createConversationReadMarker,type SelectedWindow} from './index.ts';
export function syntheticReadFixture(){
  const folder=mkdtempSync(join(realpathSync(tmpdir()),'nimmee-read-marker-')),file=join(folder,'state.sqlite');
  const scope:Scope={workspaceId:'private-synthetic-workspace',viewerId:'private-synthetic-viewer',authorizationRevision:'3',policyRevision:'9'};
  const other:Scope={...scope,viewerId:'private-other-viewer'};
  const selected:SelectedWindow={scope,conversationId:'private-synthetic-conversation',epoch:'1',visibilityRevision:'4',displayRevision:'private-display-1',requestKey:'private-key-1',through:'9007199254740997',messages:[{position:'9007199254740993',text:'First fictional message. नमस्ते\n<literal>'},{position:'9007199254740997',text:'Second fictional message.'}]};
  const state={selection:selected,hostRecordable:true,nativeRecordable:true,visible:true,epoch:selected.epoch,visibilityRevision:selected.visibilityRevision,highestVisible:'9007199254741000'};
  const same=(a:Scope,b:Scope)=>JSON.stringify(a)===JSON.stringify(b);
  const broker:Broker={
    visible(s,conversationId){if(!state.visible||(!same(s,scope)&&!same(s,other))||conversationId!==selected.conversationId)return null;
      return {workspaceId:s.workspaceId,viewerId:s.viewerId,conversationId,epoch:state.epoch,visibilityRevision:state.visibilityRevision,highestVisible:state.highestVisible};},
    recordable(s,v,position){return state.nativeRecordable&&same(s,state.selection.scope)&&state.visible&&v.conversationId===state.selection.conversationId&&v.epoch===state.selection.epoch&&v.visibilityRevision===state.selection.visibilityRevision&&position===state.selection.through;},
  };
  let service=new ConversationViewState(file,broker),closed=false;
  const observe=()=>state.hostRecordable&&state.visible&&same(state.selection.scope,scope)&&
    state.selection.conversationId===selected.conversationId&&state.selection.epoch===state.epoch&&
    state.selection.visibilityRevision===state.visibilityRevision&&BigInt(state.selection.through)<=BigInt(state.highestVisible)
      ? {selection:state.selection,recordable:true}:null;
  function close(){if(!closed){service.close();closed=true;}}
  return {file,scope,other,selected,state,observe,get service(){return service;},marker(){return createConversationReadMarker(service,state.selection,observe);},
    reopen(){close();service=new ConversationViewState(file,broker);closed=false;},close,
    receiptCount(){const db=new DatabaseSync(file,{readOnly:true});try{return Number(db.prepare('SELECT count(*) AS n FROM receipt').get()?.n);}finally{db.close();}},
    hasPrivate(value:string){return ['private-',selected.through,selected.messages[0].position,state.highestVisible].some(s=>value.includes(s));},
  };
}
