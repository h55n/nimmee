import {types} from 'node:util';
import type {ConnectorAccountMetadata,DirectoryScope,DisplayResult,MutationResult,RefreshRequest,SelectRequest} from '../connector-accounts/index.ts';
import {parseScope,parseRefresh,parseSelect} from '../connector-accounts/validation.ts';
export type AccountSelectionAction=Readonly<{outcome:'confirmed';view:Extract<DisplayResult,{status:'snapshot'}>}>|Readonly<{outcome:'changed'|'rejected'|'unknown'}>;
export type AccountSelectionPort=Readonly<{
  read():DisplayResult;
  refresh(request:unknown):AccountSelectionAction;
  select(request:unknown):AccountSelectionAction;
}>;
const UNKNOWN=Object.freeze({outcome:'unknown'} as const);
const REJECTED=Object.freeze({outcome:'rejected'} as const);
const CHANGED=Object.freeze({outcome:'changed'} as const);
const NO_VIEW=Object.freeze({status:'unavailable'} as const);
export function bindConnectorAccountSelection(store:ConnectorAccountMetadata,verifiedScope:DirectoryScope):AccountSelectionPort{
  if(types.isProxy(verifiedScope))throw new Error('Unavailable account selection');
  const scope=parseScope(verifiedScope);if(!scope)throw new Error('Unavailable account selection');
  function read():DisplayResult{try{return store.display(scope);}catch{return NO_VIEW;}}
  function finish(result:MutationResult,request:RefreshRequest|SelectRequest,kind:'refresh'|'select'):AccountSelectionAction{
    if(result.status==='stale'||result.status==='refresh-required'||result.status==='broker-conflict')return CHANGED;
    if(result.status==='key-reused'||result.status==='not-selectable'||result.status==='invalid'||result.status==='capacity')return REJECTED;
    if(result.status!==(kind==='refresh'?'refreshed':'selected')||!('revision' in result))return UNKNOWN;
    const fresh=read();
    if(fresh.status==='unavailable'||fresh.status==='denied'||fresh.status==='broker-changed')return UNKNOWN;
    if(fresh.status!=='snapshot'||fresh.localRevision!==result.revision||result.revision!==request.expectedLocalRevision+1||fresh.brokerRevision!==request.expectedBrokerRevision)return CHANGED;
    if(kind==='select'){
      if(!('accountId' in request)||fresh.choice.state!=='selected'||fresh.choice.accountId!==request.accountId||fresh.choice.accountRevision!==request.accountRevision||fresh.choice.statusRevision!==request.statusRevision)return CHANGED;
    }
    return Object.freeze({outcome:'confirmed',view:fresh});
  }
  return Object.freeze({read,
    refresh(raw:unknown){try{if(types.isProxy(raw))return REJECTED;const q=parseRefresh(raw);return q?finish(store.refresh(scope,q),q,'refresh'):REJECTED;}catch{return UNKNOWN;}},
    select(raw:unknown){try{if(types.isProxy(raw))return REJECTED;const q=parseSelect(raw);return q?finish(store.select(scope,q),q,'select'):REJECTED;}catch{return UNKNOWN;}},
  });
}
