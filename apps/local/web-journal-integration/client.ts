import {createRunSelection,same,validId} from './selection.ts';
import {createComposer,type Context,type Scope} from '../../../packages/ui/composer/model.ts';
import {mountComposer} from '../../../packages/ui/composer/view.ts';
import {parseVersioned,parseCommand,v1} from '../../../packages/contracts/v1/wire.ts';
import {mountNeedsYou} from '../../../packages/ui/needs-you/view.ts';
import {DISPLAY_FRESHNESS_MS,type Scope as InboxScope,type ReviewSelection} from '../../../packages/ui/needs-you/model.ts';
import type {FixtureContext,FixtureSnapshot} from './host.ts';
import {mountFixtureWorkspace,type HistorySelection} from './workspace.ts';

const byId=<T extends HTMLElement>(id:string)=>document.getElementById(id) as T;
const roomRail=byId('room-rail'),roomNav=byId('room-nav'),drawer=byId<HTMLDialogElement>('room-drawer'),menu=byId<HTMLButtonElement>('open-room-menu'),closeMenu=byId<HTMLButtonElement>('close-room-menu');
const compactRoom=window.matchMedia('(max-width: 67.99rem)');
function layoutRoom(){
  const focused=document.activeElement,wasOpen=drawer.open;
  if(wasOpen)drawer.close();
  (compactRoom.matches?byId('drawer-content'):roomRail).append(roomNav);
  roomRail.hidden=compactRoom.matches;menu.hidden=!compactRoom.matches;menu.setAttribute('aria-expanded','false');
  if(wasOpen||focused===menu||roomNav.contains(focused)){
    if(compactRoom.matches)menu.focus();else if(focused instanceof HTMLElement&&roomNav.contains(focused))focused.focus();else roomNav.querySelector<HTMLButtonElement>('button')?.focus();
  }
}
menu.addEventListener('click',()=>{if(!compactRoom.matches||drawer.open)return;drawer.showModal();menu.setAttribute('aria-expanded','true');closeMenu.focus();});
closeMenu.addEventListener('click',()=>{drawer.close();menu.focus();});
drawer.addEventListener('keydown',event=>{
  if(event.key!=='Tab'||!drawer.open)return;
  const controls=Array.from(drawer.querySelectorAll<HTMLElement>('button:not(:disabled),summary')).filter(node=>node.getClientRects().length>0);
  const first=controls[0],last=controls.at(-1);
  if(first&&last&&((event.shiftKey&&document.activeElement===first)||(!event.shiftKey&&document.activeElement===last))){
    event.preventDefault();(event.shiftKey?last:first).focus();
  }
});
drawer.addEventListener('cancel',event=>{event.preventDefault();drawer.close();menu.focus();});
drawer.addEventListener('close',()=>{if(!drawer.open)menu.setAttribute('aria-expanded','false');});
for(const button of roomNav.querySelectorAll<HTMLButtonElement>('button[data-panel]')){
  button.addEventListener('click',()=>{
    if(drawer.open)drawer.close();
    const target=button.dataset.panel==='compose'?(byId('composer').querySelector<HTMLTextAreaElement>('textarea:not(:disabled)')??byId('room-heading')):
      button.dataset.panel==='inbox'?byId('inbox-scope'):(byId('history').querySelector<HTMLElement>('h2')??byId('history'));
    target.focus();target.scrollIntoView({block:'nearest'});
  });
}
compactRoom.addEventListener('change',layoutRoom);layoutRoom();
const connection=byId<HTMLOutputElement>('connection'),selected=byId('selected'),approval=byId('approval'),runState=byId<HTMLOutputElement>('run-state');
let approve=byId<HTMLButtonElement>('approve'),deny=byId<HTMLButtonElement>('deny');
const reconnect=byId<HTMLButtonElement>('reconnect');
let context:FixtureContext|null=null,snapshot:FixtureSnapshot|null=null,runId:string|null=null,generation=0,decisionPending=false,checking=false;
type Observation={scope:InboxScope;owner:FixtureContext;generation:number;controller:AbortController;deadline:number;timer?:number};
let observation:Observation|null=null,chosen:{observation:Observation;selection:ReviewSelection}|null=null,historyChosen:HistorySelection|null=null,selectedRead=0;
const inboxMessage=byId('inbox-message'),back=byId<HTMLButtonElement>('back-to-inbox'),historyBack=byId<HTMLButtonElement>('back-to-history');
const selection=createRunSelection(()=>sessionStorage,history);
const readContext=():Context|null=>context?{scope:context.scope,available:!decisionPending&&!checking,reason:decisionPending?'Decision pending.':checking?'Checking the current fixture host.':''}:null;
function clearView(){selectedRead++;snapshot=null;chosen=null;historyChosen=null;back.hidden=historyBack.hidden=true;approval.hidden=true;selected.hidden=true;approve.disabled=deny.disabled=true;byId('payload').textContent='';byId('facts').replaceChildren();byId('technical-facts').replaceChildren();byId<HTMLDetailsElement>('run-details').open=false;byId<HTMLDetailsElement>('approval-details').open=false;byId('receipt-summary').hidden=true;byId('receipt').textContent='';byId('run-id').textContent='';runState.textContent='';byId('decision-status').textContent='';}
function clearRoomScope(){byId('scope-ids').textContent='Not connected.';byId<HTMLDetailsElement>('scope-details').open=false;}
function offline(){clearRoomScope();generation++;checking=false;retireInbox('offline');workspace.retire('offline');context=null;composer.disconnect();clearView();connection.textContent='Disconnected. Reconnect to the synthetic host.';syncControls();}
function syncControls(){workspace.sync();const pending=composer.view().state==='pending';reconnect.disabled=checking||decisionPending||pending;approve.disabled=deny.disabled=checking||decisionPending||pending||!snapshot?.approval||(chosen!==null&&!fresh(chosen.observation))||(historyChosen!==null&&!workspace.currentSelection(historyChosen));}
function render(value:FixtureSnapshot){
  if(snapshot!==value){
    if(snapshot?.runId!==value.runId){byId<HTMLDetailsElement>('run-details').open=false;byId<HTMLDetailsElement>('approval-details').open=false;}
    const attach=(old:HTMLButtonElement,choice:'approve_once'|'deny')=>{
      const button=old.cloneNode(true) as HTMLButtonElement;old.replaceWith(button);
      button.addEventListener('click',()=>{if(snapshot===value&&button.isConnected&&button===(choice==='approve_once'?approve:deny)&&approval.contains(button))void decision(choice);});
      return button;
    };
    approve=attach(approve,'approve_once');deny=attach(deny,'deny');
  }
  snapshot=value;selected.hidden=false;back.hidden=chosen===null;historyBack.hidden=historyChosen===null;byId('run-id').textContent=value.runId;runState.textContent=`${value.state} · ${value.effect}`;
  byId('receipt-summary').hidden=!value.receipt;byId('receipt').textContent=value.receipt?`Synthetic receipt: ${value.receipt}`:'';
  approval.hidden=!value.approval;syncControls();if(snapshot!==value)return;
  byId('facts').replaceChildren();byId('technical-facts').replaceChildren();byId('payload').textContent='';
  if(value.approval){
    const e=value.approval.effect;
    for(const [key,val] of [['Action',e.intent.operation],['Destination',e.intent.destination],['Account',e.intent.accountId],['Expires',value.approval.expiresAt],['Maximum charge (microUSD)',e.intent.maxChargeMicroUsd],['Resource',e.intent.preconditions.resourceId],['Resource revision',e.intent.preconditions.resourceVersion],['Intent digest',e.intentDigest]]){
      const dt=document.createElement('dt'),dd=document.createElement('dd');dt.textContent=key;dd.textContent=val;byId(key==='Resource revision'||key==='Intent digest'?'technical-facts':'facts').append(dt,dd);
    }
    byId('payload').textContent=e.intent.payload.text;
  }
}
function checkedSnapshot(raw:FixtureSnapshot,scope:Scope,id:string):FixtureSnapshot{
  if(!raw||raw.runId!==id||!['queued','running','waiting','cancelled','succeeded','failed'].includes(raw.state)||!['none','dispatching','applied'].includes(raw.effect)||typeof raw.version!=='string'||!/^(0|[1-9][0-9]{0,15})$/.test(raw.version)||(raw.receipt!==undefined&&!validId(raw.receipt)))throw new Error('Unusable fixture snapshot');
  if(raw.approval){const a=raw.approval,e=parseVersioned(v1.effect,a.effect);if(raw.state!=='waiting'||!validId(a.id)||typeof a.expiresAt!=='string'||e.workspaceId!==scope.workspace||e.runId!==id||e.intent.destination!==scope.thread)throw new Error('Unusable fixture approval');return {...raw,approval:{id:a.id,expiresAt:a.expiresAt,effect:e}};}
  return raw;
}
function current(g:number,scope:Scope){return g===generation&&!!context&&same(context.scope,scope);}
async function refresh(g:number,scope:Scope){
  if(!runId){clearView();return;}const read=++selectedRead,id=runId,r=await fetch('/fixture/run/'+encodeURIComponent(id));
  if(!current(g,scope)||runId!==id||read!==selectedRead)return;
  if(r.status===404){selection.select(scope,null);runId=null;clearView();return;}if(!r.ok)throw new Error('Fixture snapshot unavailable');
  const value=checkedSnapshot(await r.json() as FixtureSnapshot,scope,id);if(current(g,scope)&&runId===id&&read===selectedRead)render(value);
}
const composer=createComposer({current:readContext,async submit(request,signal){
  if(!context||!same(context.scope,request.scope))return 'refused';const g=generation,scope=request.scope;
  retireInbox('unknown');workspace.retire('unknown');
  const command=parseCommand(1,'append',{id:crypto.randomUUID(),parts:[{kind:'text',text:request.text}],mentions:[context.agent]});
  const response=await fetch('/fixture/append',{method:'POST',headers:{'content-type':'application/json','idempotency-key':crypto.randomUUID()},body:JSON.stringify(command),signal});
  if(response.status!==202){if(response.status>=400&&response.status<500)return 'refused';throw new Error('Unknown delivery');}
  const result=await response.json() as {runId:unknown};if(!validId(result.runId))throw new Error('Unknown delivery');
  if(current(g,scope)){if(runId!==result.runId)clearView();runId=result.runId;selection.select(scope,runId);try{await Promise.all([refresh(g,scope),refreshInbox(),workspace.refresh()]);}catch{if(current(g,scope))connection.textContent='Accepted. Reconnect to refresh selected run.';}}
  return 'accepted';
}});
mountComposer(byId('composer'),composer);
const inbox=mountNeedsYou(byId('inbox'),{onReview:item=>{void openReview(item);},onRefresh:()=>{void connect();}});
const workspace=mountFixtureWorkspace(byId('history'),{
  current:()=>context?{context,generation}:null,
  blocked:()=>checking||decisionPending||composer.view().state==='pending',
  onReconnect:()=>{void connect();},
  onRetire:()=>{
    if(!historyChosen)return;
    const focus=!document.hidden&&selected.contains(document.activeElement);
    clearView();if(focus)workspace.focusRefresh();
  },
  onOpen:(item,signal)=>{void openHistory(item,signal);}
});
composer.subscribe(syncControls);
function retireInbox(reason:'unknown'|'offline'|'error',message=''){
  const restoreFocus=chosen!==null&&!document.hidden&&selected.contains(document.activeElement);
  const old=observation;observation=null;
  if(old){old.controller.abort();if(old.timer!==undefined)window.clearTimeout(old.timer);inbox.unavailable(old.scope,reason);}
  if(chosen)clearView();
  inboxMessage.textContent=message;
  if(restoreFocus)(byId('inbox').querySelector<HTMLElement>('.needs-you-refresh')??byId('inbox-scope')).focus({preventScroll:true});
}
function fresh(o:Observation){
  return observation===o&&context===o.owner&&generation===o.generation&&!document.hidden&&navigator.onLine&&performance.now()<o.deadline;
}
function expire(o:Observation){
  if(observation===o)retireInbox('unknown','The last check has expired. Refresh the inbox for a current review.');
}
function arm(o:Observation){
  if(o.timer!==undefined)window.clearTimeout(o.timer);
  o.timer=window.setTimeout(()=>expire(o),Math.max(0,Math.ceil(o.deadline-performance.now())));
}
async function refreshInbox(){
  retireInbox('unknown');
  const owner=context;
  if(!owner||document.hidden||!navigator.onLine)return;
  const revision=Number(owner.scope.revision);
  if(!Number.isSafeInteger(revision)||revision<=0||String(revision)!==owner.scope.revision)return;
  const scope=inbox.begin({viewerId:owner.scope.viewer,workspaceId:owner.scope.workspace,authorizationRevision:revision,
    viewerLabel:'Fixture operator',workspaceLabel:'Synthetic fixture session'});
  if(!scope)return;
  const start=performance.now(),o:Observation={owner,scope,generation,controller:new AbortController(),deadline:start+DISPLAY_FRESHNESS_MS};
  observation=o;arm(o);
  try{
    const r=await fetch('/fixture/pending/'+scope.challenge,{signal:o.controller.signal});
    if(!fresh(o)){expire(o);return;}
    if(!r.ok)throw Error('Pending requests unavailable');
    const raw=await r.json();
    if(!fresh(o)){expire(o);return;}
    if(!Array.isArray(raw?.items)||!raw.items.every((x:{kind?:unknown;location?:unknown;threadId?:unknown;agentLabel?:unknown;expiresAt?:unknown})=>
      x?.kind==='approval'&&x.location==='device'&&x.threadId===owner.scope.thread&&x.agentLabel===owner.agent&&typeof x.expiresAt==='string'))throw Error('Unexpected pending scope');
    if(!inbox.receive(raw))throw Error('Pending requests unavailable');
    for(const row of raw.items)o.deadline=Math.min(o.deadline,start+Date.parse(row.expiresAt)-Date.parse(raw.observedAt));
    if(!fresh(o)){expire(o);return;}arm(o);
  }catch{if(observation===o)retireInbox('error','Could not check this fixture room. Reconnect to try again.');}
}
async function openReview(item:ReviewSelection){
  const o=observation;
  if(!o||checking||decisionPending||composer.view().state==='pending')return;
  if(!fresh(o)){expire(o);return;}
  if(item.challenge!==o.scope.challenge||item.workspaceId!==o.scope.workspaceId||item.viewerId!==o.scope.viewerId||
    item.authorizationRevision!==o.scope.authorizationRevision||item.threadId!==o.owner.scope.thread)return;
  workspace.cancelDetail();clearView();const choice={observation:o,selection:item};chosen=choice;
  inboxMessage.textContent='Opening the exact request from the local journal…';
  try{
    const route='/fixture/pending/'+item.challenge+'/review/'+item.snapshotRevision+'/'+encodeURIComponent(item.itemId)+'/'+item.itemVersion;
    const r=await fetch(route,{signal:o.controller.signal});
    if(chosen!==choice||!fresh(o)){if(chosen===choice)expire(o);return;}
    if(!r.ok)throw Error('Request changed');
    const raw=await r.json() as FixtureSnapshot;
    if(chosen!==choice||!fresh(o)){if(chosen===choice)expire(o);return;}
    if(!validId(raw?.runId)||raw.version!==String(item.itemVersion)||r.headers.get('etag')!=='"'+raw.version+'"')throw Error('Review changed');
    const value=checkedSnapshot(raw,o.owner.scope,raw.runId);
    if(!value.approval||value.approval.id!==item.itemId)throw Error('Review changed');
    runId=value.runId;selection.select(o.owner.scope,runId);render(value);
    inboxMessage.textContent='Exact request opened. No decision has been made.';
    byId('review-heading').focus();
  }catch{if(chosen===choice)retireInbox('unknown','The request is no longer current. Refresh the inbox to review it.');}
}
back.addEventListener('click',()=>{
  if(!chosen||!context||decisionPending)return;
  runId=null;selection.select(context.scope,null);clearView();inboxMessage.textContent='';
  (byId('inbox').querySelector<HTMLElement>('.needs-you-row, .needs-you-refresh')??byId('inbox-scope')).focus();
});
async function openHistory(item:HistorySelection,signal:AbortSignal){
  const owner=context;
  if(!owner||checking||decisionPending||composer.view().state==='pending'||!workspace.currentSelection(item))return;
  if(chosen)inboxMessage.textContent='';
  clearView();historyChosen=item;
  try{
    const route='/fixture/history/'+item.page.scope.challenge+'/page/'+item.page.page.id+'/run/'+encodeURIComponent(item.row.runId)+'/'+item.row.version;
    const response=await fetch(route,{signal});
    if(historyChosen!==item||!workspace.currentSelection(item))return;
    if(!response.ok)throw Error('History selection changed');
    const raw=await response.json() as FixtureSnapshot;
    if(historyChosen!==item||!workspace.currentSelection(item))return;
    if(raw?.version!==item.row.version||raw.state!==item.row.state||response.headers.get('etag')!=='"'+raw.version+'"')throw Error('History selection changed');
    const value=checkedSnapshot(raw,owner.scope,item.row.runId);
    if(value.approval&&!workspace.limitApproval(item,value.approval.expiresAt))return;
    runId=value.runId;selection.select(owner.scope,runId);render(value);if(historyChosen===item){workspace.opened(item);byId('selected-heading').focus();}
  }catch{if(historyChosen===item)workspace.retire('unknown','The selected run is no longer current. Refresh history to review it.');}
}
historyBack.addEventListener('click',()=>{
  if(!historyChosen||!context||decisionPending)return;
  const item=historyChosen;workspace.cancelDetail();runId=null;selection.select(context.scope,null);clearView();workspace.focusRun(item.row.runId);
});
document.addEventListener('visibilitychange',()=>{if(document.hidden){retireInbox('unknown');workspace.retire('unknown');}});
window.addEventListener('pagehide',()=>{retireInbox('unknown');workspace.retire('unknown');});
window.addEventListener('offline',offline);
async function connect(){
  if(checking||decisionPending||composer.view().state==='pending')return;
  clearRoomScope();const g=++generation,previous=context;checking=true;retireInbox('unknown');workspace.retire('unknown');clearView();connection.textContent='Checking the current fixture host.';
  if(previous)composer.refresh();else composer.disconnect();syncControls();
  try{
    const r=await fetch('/fixture/context');if(!r.ok)throw new Error('Fixture unavailable');const value=await r.json() as FixtureContext;
    if(!value.scope||![value.scope.viewer,value.scope.workspace,value.scope.thread,value.scope.revision,value.agent].every(validId))throw new Error('Bad scope');
    if(g!==generation)return;if(previous&&!same(previous.scope,value.scope))composer.disconnect();
    context=value;runId=selection.recover(value.scope);await Promise.all([refresh(g,value.scope),refreshInbox(),workspace.refresh()]);if(g===generation){connection.textContent='Connected: '+value.scope.workspace;byId('scope-ids').textContent='Room: '+value.scope.thread+' · Agent: '+value.agent;}
  }catch{if(g===generation)offline();}finally{if(g===generation){checking=false;composer.refresh();}syncControls();}
}
async function decision(choice:'approve_once'|'deny'){
  const value=snapshot,a=value?.approval,c=context;if(!value||!a||!c||checking||decisionPending||composer.view().state==='pending'||runId!==value.runId)return;
  const selectedFromInbox=chosen!==null,selectedFromHistory=historyChosen!==null;
  if(chosen&&!fresh(chosen.observation)){expire(chosen.observation);return;}
  if(historyChosen&&!workspace.currentSelection(historyChosen)){workspace.retire('unknown','The history snapshot has expired. Refresh history.');return;}
  const ownDecisionFocus=selectedFromHistory&&(document.activeElement===approve||document.activeElement===deny);
  let preserveDecisionFocus=ownDecisionFocus;
  const watchDecisionFocus=(event:FocusEvent)=>{
    if(event.target!==approve&&event.target!==deny&&event.target!==document.body&&event.target!==document.documentElement)preserveDecisionFocus=false;
  };
  if(ownDecisionFocus)document.addEventListener('focusin',watchDecisionFocus);
  const g=generation;decisionPending=true;chosen=null;historyChosen=null;back.hidden=historyBack.hidden=true;retireInbox('unknown');workspace.retire('unknown');composer.refresh();syncControls();
  byId('decision-status').textContent='Recording decision…';
  try{
    const body=parseCommand(1,'decision',{decision:choice,intentDigest:a.effect.intentDigest});
    const response=await fetch('/fixture/run/'+encodeURIComponent(value.runId)+'/approval/'+encodeURIComponent(a.id),{method:'POST',headers:{'content-type':'application/json','idempotency-key':crypto.randomUUID(),'if-match':`"${value.version}"`},body:JSON.stringify(body)});
    if(current(g,c.scope)){
      if((selectedFromInbox||selectedFromHistory)&&!response.ok){clearView();}
      else{byId('decision-status').textContent=response.ok?'Decision recorded.':'Decision refused. Refresh current state.';await refresh(g,c.scope);}
      await Promise.all([refreshInbox(),workspace.refresh()]);
      if(current(g,c.scope)&&selectedFromInbox&&!response.ok)inboxMessage.textContent='Decision refused. Refresh to review the current request.';
      if(current(g,c.scope)&&selectedFromHistory&&!response.ok){
        workspace.decisionRefused();
        const focused=document.activeElement;
        if(preserveDecisionFocus&&!document.hidden&&(focused===approve||focused===deny||focused===document.body||focused===document.documentElement||focused===null))workspace.focusRefresh();
      }
    }
  }catch{if(current(g,c.scope))offline();}finally{if(ownDecisionFocus)document.removeEventListener('focusin',watchDecisionFocus);decisionPending=false;if(context)composer.refresh();syncControls();if(snapshot)render(snapshot);}
}
reconnect.addEventListener('click',()=>{void connect();});void connect();
