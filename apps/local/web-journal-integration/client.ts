import {createComposer,type Context,type Scope} from '../../../packages/ui/composer/model.ts';
import {mountComposer} from '../../../packages/ui/composer/view.ts';
import {parseVersioned,parseCommand,v1} from '../../../packages/contracts/v1/wire.ts';
import type {FixtureContext,FixtureSnapshot} from './host.ts';

const byId=<T extends HTMLElement>(id:string)=>document.getElementById(id) as T;
const connection=byId<HTMLOutputElement>('connection'),selected=byId('selected'),approval=byId('approval'),runState=byId<HTMLOutputElement>('run-state');
const approve=byId<HTMLButtonElement>('approve'),deny=byId<HTMLButtonElement>('deny'),reconnect=byId<HTMLButtonElement>('reconnect');
let context:FixtureContext|null=null,snapshot:FixtureSnapshot|null=null,runId:string|null=null,generation=0,decisionPending=false,checking=false;
const validId=(v:unknown):v is string=>typeof v==='string'&&/^[-A-Za-z0-9_:.]{1,128}$/.test(v);
const same=(a:Scope,b:Scope)=>a.viewer===b.viewer&&a.workspace===b.workspace&&a.thread===b.thread&&a.revision===b.revision;
const readContext=():Context|null=>context?{scope:context.scope,available:!decisionPending&&!checking,reason:decisionPending?'Decision pending.':checking?'Checking the current fixture host.':''}:null;
function remember(){if(!context||!runId)return;try{sessionStorage.setItem('nimmee.synthetic.run',JSON.stringify({scope:context.scope,runId}));}catch{}}
function recoveredId(scope:Scope):string|null{try{const value=JSON.parse(sessionStorage.getItem('nimmee.synthetic.run')??'null');return value&&value.scope&&same(value.scope,scope)&&validId(value.runId)?value.runId:null;}catch{return null;}}
function clearView(){snapshot=null;approval.hidden=true;selected.hidden=true;approve.disabled=deny.disabled=true;byId('payload').textContent='';byId('facts').replaceChildren();byId('receipt').textContent='';byId('run-id').textContent='';runState.textContent='';byId('decision-status').textContent='';}
function offline(){generation++;checking=false;context=null;composer.disconnect();clearView();connection.textContent='Disconnected. Reconnect to the synthetic host.';syncControls();}
function syncControls(){const pending=composer.view().state==='pending';reconnect.disabled=checking||decisionPending||pending;approve.disabled=deny.disabled=checking||decisionPending||pending||!snapshot?.approval;}
function render(value:FixtureSnapshot){
  snapshot=value;selected.hidden=false;byId('run-id').textContent=value.runId;runState.textContent=`${value.state} · ${value.effect}`;
  byId('receipt').textContent=value.receipt?`Synthetic receipt: ${value.receipt}`:'';
  approval.hidden=!value.approval;syncControls();
  byId('facts').replaceChildren();byId('payload').textContent='';
  if(value.approval){
    const e=value.approval.effect;
    for(const [key,val] of [['Action',e.intent.operation],['Destination',e.intent.destination],['Account',e.intent.accountId],['Expires',value.approval.expiresAt],['Maximum charge (microUSD)',e.intent.maxChargeMicroUsd],['Resource',e.intent.preconditions.resourceId],['Resource revision',e.intent.preconditions.resourceVersion],['Intent digest',e.intentDigest]]){
      const dt=document.createElement('dt'),dd=document.createElement('dd');dt.textContent=key;dd.textContent=val;byId('facts').append(dt,dd);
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
  if(!runId){clearView();return;}const id=runId,r=await fetch('/fixture/run/'+encodeURIComponent(id));
  if(!current(g,scope)||runId!==id)return;
  if(r.status===404){runId=null;clearView();return;}if(!r.ok)throw new Error('Fixture snapshot unavailable');
  const value=checkedSnapshot(await r.json() as FixtureSnapshot,scope,id);if(current(g,scope)&&runId===id)render(value);
}
const composer=createComposer({current:readContext,async submit(request,signal){
  if(!context||!same(context.scope,request.scope))return 'refused';const g=generation,scope=request.scope;
  const command=parseCommand(1,'append',{id:crypto.randomUUID(),parts:[{kind:'text',text:request.text}],mentions:[context.agent]});
  const response=await fetch('/fixture/append',{method:'POST',headers:{'content-type':'application/json','idempotency-key':crypto.randomUUID()},body:JSON.stringify(command),signal});
  if(response.status!==202){if(response.status>=400&&response.status<500)return 'refused';throw new Error('Unknown delivery');}
  const result=await response.json() as {runId:unknown};if(!validId(result.runId))throw new Error('Unknown delivery');
  if(current(g,scope)){if(runId!==result.runId)clearView();runId=result.runId;remember();try{await refresh(g,scope);}catch{if(current(g,scope))connection.textContent='Accepted. Reconnect to refresh selected run.';}}
  return 'accepted';
}});
mountComposer(byId('composer'),composer);
composer.subscribe(syncControls);
async function connect(){
  if(checking||decisionPending||composer.view().state==='pending')return;
  const g=++generation,previous=context;checking=true;clearView();connection.textContent='Checking the current fixture host.';
  if(previous)composer.refresh();else composer.disconnect();syncControls();
  try{
    const r=await fetch('/fixture/context');if(!r.ok)throw new Error('Fixture unavailable');const value=await r.json() as FixtureContext;
    if(!value.scope||![value.scope.viewer,value.scope.workspace,value.scope.thread,value.scope.revision,value.agent].every(validId))throw new Error('Bad scope');
    if(g!==generation)return;if(previous&&!same(previous.scope,value.scope))composer.disconnect();
    context=value;runId=recoveredId(value.scope);await refresh(g,value.scope);if(g===generation)connection.textContent='Connected: '+value.scope.workspace;
  }catch{if(g===generation)offline();}finally{if(g===generation){checking=false;composer.refresh();}syncControls();}
}
async function decision(choice:'approve_once'|'deny'){
  const value=snapshot,a=value?.approval,c=context;if(!value||!a||!c||checking||decisionPending||composer.view().state==='pending'||runId!==value.runId)return;
  const g=generation;decisionPending=true;composer.refresh();syncControls();
  try{
    const body=parseCommand(1,'decision',{decision:choice,intentDigest:a.effect.intentDigest});
    const response=await fetch('/fixture/run/'+encodeURIComponent(value.runId)+'/approval/'+encodeURIComponent(a.id),{method:'POST',headers:{'content-type':'application/json','idempotency-key':crypto.randomUUID(),'if-match':`"${value.version}"`},body:JSON.stringify(body)});
    if(current(g,c.scope)){byId('decision-status').textContent=response.ok?'Decision recorded.':'Decision refused. Refresh current state.';await refresh(g,c.scope);}
  }catch{if(current(g,c.scope))offline();}finally{decisionPending=false;if(context)composer.refresh();syncControls();if(snapshot)render(snapshot);}
}
reconnect.addEventListener('click',()=>{void connect();});approve.addEventListener('click',()=>{void decision('approve_once');});deny.addEventListener('click',()=>{void decision('deny');});void connect();
