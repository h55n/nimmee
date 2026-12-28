import {BODY_LIMIT,categories,parseSettings,parseSave,parseState,parseSaved,type Settings,type State,type Save} from './shape.ts';
const byId=<T extends HTMLElement>(id:string)=>document.getElementById(id) as T;
const status=byId('status'), section=byId('settings'), revision=byId('revision'), today=byId('today'), todayStatus=byId('today-status'), items=byId('items');
const form=byId<HTMLFormElement>('form'), fields=byId<HTMLFieldSetElement>('fields'), reload=byId<HTMLButtonElement>('reload'), cancel=byId<HTMLButtonElement>('cancel');
const privacy=byId<HTMLSelectElement>('privacy'), sound=byId<HTMLInputElement>('sound'), limit=byId<HTMLSelectElement>('limit'), quiet=byId<HTMLInputElement>('quiet'), zone=byId<HTMLInputElement>('zone'), start=byId<HTMLInputElement>('start'), end=byId<HTMLInputElement>('end');
const checks=Array.from(form.querySelectorAll<HTMLInputElement>('input[name=category]'));
let current:State|null=null,pending:Save|null=null,busy=false,conflict=false;
class RequestFailure extends Error {readonly kind:'forbidden'|'conflict'|'invalid';constructor(kind:'forbidden'|'conflict'|'invalid'){super(kind);this.kind=kind;}}
async function request(save?:Save):Promise<unknown>{
  const response=await fetch('/fixture/preferences',{method:save?'POST':'GET',cache:'no-store',redirect:'error',...(save?{headers:{'Content-Type':'application/json'},body:JSON.stringify(save)}:{})});
  if(response.status===403)throw new RequestFailure('forbidden');
  if(response.status===409)throw new RequestFailure('conflict');
  if(response.status===422||response.status===413||response.status===415)throw new RequestFailure('invalid');
  if(!response.ok||!/^application\/json(?:;\s*charset=utf-8)?$/iu.test(response.headers.get('content-type')??'')||!response.body)throw new Error('Unavailable');
  const reader=response.body.getReader();let count=0;const decoder=new TextDecoder('utf-8',{fatal:true});let text='';
  try{for(;;){const next=await reader.read();if(next.done)break;count+=next.value.byteLength;if(count>BODY_LIMIT){await reader.cancel();throw new Error('Unavailable');}text+=decoder.decode(next.value,{stream:true});}text+=decoder.decode();return JSON.parse(text);}finally{reader.releaseLock();}
}
function message(value:string){status.textContent=value;}
function controls(){fields.disabled=busy||!current||!!pending||conflict;reload.disabled=busy;zone.disabled=start.disabled=end.disabled=!quiet.checked;}
const clock=(value:number)=>`${String(Math.floor(value/60)).padStart(2,'0')}:${String(value%60).padStart(2,'0')}`;
function minute(value:string){if(!/^\d{2}:\d{2}$/u.test(value))throw new Error('Invalid time');const h=Number(value.slice(0,2)),m=Number(value.slice(3));if(h>23||m>59)throw new Error('Invalid time');return h*60+m;}
function edit(settings:Settings){
  for(const check of checks)check.checked=settings.categories.some(c=>c===check.value);
  privacy.value=settings.preview;sound.checked=settings.sound;limit.value=String(settings.attentionLimit);quiet.checked=settings.quietHours!==null;
  zone.value=settings.quietHours?.timeZone??'UTC';start.value=clock(settings.quietHours?.startMinute??1320);end.value=clock(settings.quietHours?.endMinute??420);controls();
}
function draft():Settings{return parseSettings({categories:categories.filter(c=>checks.some(check=>check.value===c&&check.checked)),preview:privacy.value,sound:sound.checked,attentionLimit:Number(limit.value),quietHours:quiet.checked?{timeZone:zone.value,startMinute:minute(start.value),endMinute:minute(end.value)}:null});}
function conceal(){current=null;section.hidden=true;form.reset();revision.textContent='';today.hidden=true;items.replaceChildren();todayStatus.textContent='';controls();}
function display(next:State){current=next;conflict=false;pending=null;edit(next.settings);section.hidden=false;revision.textContent='Saved revision '+next.revision;today.hidden=false;items.replaceChildren();
  for(const label of next.today.labels){const li=document.createElement('li');li.textContent=label;items.append(li);}
  todayStatus.textContent=next.today.quiet?'Quiet hours active.':next.today.labels.length?'Authorized items: '+next.today.labels.length:'No eligible items.';controls();}
async function refresh(){if(busy)return;busy=true;controls();try{display(parseState(await request()));message('Saved settings loaded.');}catch{pending=null;conceal();message('Preferences unavailable. Reload to check access.');}finally{busy=false;controls();}}
async function saveExact(){if(busy||!pending)return;const submitted=pending;busy=true;controls();try{
  const result=parseSaved(await request(submitted));if(result.savedRevision!==submitted.expectedRevision+1)throw new Error('Unavailable');
  if(result.state.revision===result.savedRevision&&JSON.stringify(result.state.settings)!==JSON.stringify(submitted.settings))throw new Error('Unavailable');
  display(result.state);message(result.state.revision===result.savedRevision?'Preferences saved.':'Saved earlier. Current settings loaded.');
}catch(error){
  if(error instanceof RequestFailure&&error.kind==='forbidden'){pending=null;conceal();message('Preferences unavailable. Reload to check access.');}
  else if(error instanceof RequestFailure&&error.kind==='conflict'){pending=null;conflict=true;today.hidden=true;items.replaceChildren();todayStatus.textContent='';message('Settings changed. Reload saved settings before editing.');}
  else if(error instanceof RequestFailure&&error.kind==='invalid'){pending=null;message('Save rejected. Check your changes.');}
  else{pending=null;conceal();message('Save outcome unknown. Reload saved settings before editing.');}
}finally{busy=false;controls();}}
form.addEventListener('submit',event=>{event.preventDefault();if(busy||pending||conflict||!current)return;try{pending=parseSave({expectedRevision:current.revision,key:crypto.randomUUID(),settings:draft()});}catch{message('Check categories, time zone and quiet hours.');return;}void saveExact();});
quiet.addEventListener('change',controls);cancel.addEventListener('click',()=>{if(!busy&&!pending&&!conflict&&current){edit(current.settings);message('Edits cancelled.');}});
reload.addEventListener('click',()=>void refresh());
void refresh();
