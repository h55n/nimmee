import type { HistoryEvent, HistoryScope, HostDependencies } from '../index.ts';
export const NOW=Date.UTC(2026,11,27,12,0,0);
export const scope:HistoryScope={workspaceId:'w1',hostId:'h1',memberId:'m1',installationId:'install1',chatId:'chat1',topicId:'topic1',senderId:'sender1',chatGeneration:1,bindingGeneration:1,visibilityRevision:1};
export const message=(messageId='msg1',overrides:Partial<Extract<HistoryEvent,{kind:'message'}>>={}):Extract<HistoryEvent,{kind:'message'}>=>
  ({kind:'message',capturedScope:scope,messageId,sentAtMs:NOW-1000,sourceRevision:1,body:'Synthetic text',...overrides});
export const deletion=(messageId='msg1',overrides:Partial<Extract<HistoryEvent,{kind:'delete'}>>={}):Extract<HistoryEvent,{kind:'delete'}>=>
  ({kind:'delete',capturedScope:scope,messageId,sentAtMs:NOW-1000,sourceRevision:2,...overrides});
export const query={query:'',limit:50};
export function harness(limits?:HostDependencies['limits']){
  let current:HistoryScope|undefined=scope,now=NOW,visible=true,allowRead=true,allowIngest=true,calls=0;
  let onResolve:HostDependencies['resolve']|undefined;
  const deps:HostDependencies={now:()=>now,limits,resolve(input,operation){
    calls++;
    if(onResolve)return onResolve(input,operation);
    return current?{scope:current,visible,allowed:operation==='read'?allowRead:allowIngest}:undefined;
  }};
  return {deps,get calls(){return calls;},set current(value){current=value;},get current(){return current;},
    set now(value:number){now=value;},set visible(value:boolean){visible=value;},set allowRead(value:boolean){allowRead=value;},
    set allowIngest(value:boolean){allowIngest=value;},onResolve(fn:HostDependencies['resolve']){onResolve=fn;}};
}
