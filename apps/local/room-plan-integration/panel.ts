import {RESPONSE_LIMIT,parseState,parsePlan,parseResult,token,modeLabels,type State,type Plan} from './shape.ts';
const el=<T extends HTMLElement>(id:string)=>document.getElementById(id) as T;
const status=el('status'),panel=el('panel'),mode=el('mode'),revision=el('revision'),routeState=el('route-state'),decision=el('decision'),decisionTitle=el('decision-title'),reason=el('reason'),method=el('method'),owner=el('owner'),recipients=el('recipients'),reload=el<HTMLButtonElement>('reload'),plan=el<HTMLButtonElement>('plan');
const session=document.querySelector<HTMLMetaElement>('meta[name="nimmee-fixture-session"]')?.content??'';
const reasonLabels={
  'explicit-blocked':'An explicit mention is not eligible. No unrelated responder was selected.',
  'fanout-limit':'The requested group exceeds the current fan-out limit.',
  'lead-ineligible':'The configured lead is not eligible.',
  'mention-required':'This room requires an explicit mention.',
  'no-eligible':'No eligible responder remains.',
  'invalid-hint':'The current decision hint is invalid for this room.',
  'missing-hint':'No automatic decision hint is available.',
  'low-confidence':'The automatic decision hint is below the current threshold.',
  'tied-hint':'The leading automatic hints are tied.',
  'explicit-mentions':'Current explicit mentions determine the proposed responders.',
  'configured-lead':'The current configured lead is eligible.',
  'eligible-group':'The current eligible group and accountable lead fit the fan-out limit.',
  'unique-confident':'One eligible automatic hint meets the current confidence threshold.',
} as const;
const methodLabels={explicit:'Explicit mentions',lead:'Configured lead',everyone:'Eligible group',automatic:'Automatic', 'lead-fallback':'Configured lead fallback'} as const;
let current:State|null=null,busy=false;
class Failure extends Error{readonly kind:'forbidden'|'conflict'|'invalid';constructor(kind:'forbidden'|'conflict'|'invalid'){super(kind);this.kind=kind;}}
async function request(command?:Plan):Promise<unknown>{token(session);const response=await fetch('/fixture/plan',{method:command?'POST':'GET',cache:'no-store',redirect:'error',headers:{'x-nimmee-fixture-session':session,...(command?{'Content-Type':'application/json'}:{})},...(command?{body:JSON.stringify(command)}:{})});if(response.status===403)throw new Failure('forbidden');if(response.status===409)throw new Failure('conflict');if([413,415,422].includes(response.status))throw new Failure('invalid');if(!response.ok||!/^application\/json(?:;\s*charset=utf-8)?$/iu.test(response.headers.get('content-type')??'')||!response.body)throw new Error('Unavailable');const reader=response.body.getReader(),decoder=new TextDecoder('utf-8',{fatal:true});let size=0,text='';try{for(;;){const next=await reader.read();if(next.done)break;size+=next.value.byteLength;if(size>RESPONSE_LIMIT){await reader.cancel();throw new Error('Unavailable');}text+=decoder.decode(next.value,{stream:true});}text+=decoder.decode();return JSON.parse(text);}finally{reader.releaseLock();}}
function message(value:string){status.textContent=value;}
function render(){reload.disabled=busy;panel.hidden=!current;plan.hidden=true;plan.disabled=true;decision.hidden=true;mode.textContent='';revision.textContent='';routeState.textContent='';decisionTitle.textContent='';reason.textContent='';method.textContent='';owner.textContent='';recipients.replaceChildren();if(!current)return;
  const s=current;mode.textContent='Current accepted mode: '+modeLabels[s.mode];revision.textContent=s.revision===null?'No saved plan revision.':'Saved plan revision '+s.revision;
  if(s.kind==='missing'||s.kind==='stale'){routeState.textContent=s.kind==='missing'?'No responder plan is saved.':'Previous plan is stale. Former responders are hidden.';plan.textContent=s.kind==='missing'?'Plan responders':'Replan responders';plan.hidden=false;plan.disabled=busy;return;}
  routeState.textContent='Current saved plan. No dispatch.';decision.hidden=false;const d=s.decision;decisionTitle.textContent=d.kind==='assigned'?'Proposed responders':'Unassigned';reason.textContent=reasonLabels[d.reason];if(d.kind==='assigned'){method.textContent='Method: '+methodLabels[d.method];owner.textContent='Accountable responder: '+d.owner;for(const name of d.recipients){const li=document.createElement('li');li.textContent=name;recipients.append(li);}}
}
async function refresh(){if(busy)return;busy=true;current=null;message('Loading current plan.');render();try{current=parseState(await request());message('Current plan loaded.');}catch{current=null;message('Plan unavailable. Reload to check access.');}finally{busy=false;render();if(!current)reload.focus();}}
async function create(){if(busy||!current||current.kind==='current')return;const observed=current;let command:Plan;try{command=parsePlan({observationId:observed.observationId,expectedRevision:observed.revision,key:crypto.randomUUID()});}catch{current=null;render();message('Plan unavailable. Reload to check access.');return;}
  busy=true;current=null;message('Saving responder plan.');render();try{const result=parseResult(await request(command));if(result.continuation!=='created'||result.state.observationId===observed.observationId||result.state.revision!==(observed.revision??0)+1)throw new Error('Unavailable');current=result.state;message('Responder plan saved. No agent was started.');}
  catch(error){current=null;message(error instanceof Failure?error.kind==='conflict'?'Plan changed. Reload current metadata.':error.kind==='forbidden'?'Plan unavailable. Reload to check access.':'Plan refused. Reload current metadata.':'Plan outcome unknown. Reload before acting.');}finally{busy=false;render();reload.focus();}}
plan.addEventListener('click',()=>void create());reload.addEventListener('click',()=>void refresh());void refresh();
