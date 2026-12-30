import {BODY_LIMIT,categories,parseSettings,parseSave,parseState,parseSaved,type Settings,type State,type Save} from './shape.ts';
const byId=<T extends HTMLElement>(id:string)=>document.getElementById(id) as T;
const status=byId('status'), section=byId('settings'), revision=byId('revision'), today=byId('today'), todayStatus=byId('today-status'), items=byId('items');
const form=byId<HTMLFormElement>('form'), fields=byId<HTMLFieldSetElement>('fields'), reload=byId<HTMLButtonElement>('reload'), cancel=byId<HTMLButtonElement>('cancel');
const privacy=byId<HTMLSelectElement>('privacy'), sound=byId<HTMLInputElement>('sound'), limit=byId<HTMLSelectElement>('limit'), quiet=byId<HTMLInputElement>('quiet'), zone=byId<HTMLInputElement>('zone'), start=byId<HTMLInputElement>('start'), end=byId<HTMLInputElement>('end');
const checks=Array.from(form.querySelectorAll<HTMLInputElement>('input[name=category]'));
let current:State|null=null,pending:Save|null=null,busy=false,conflict=false;
const latestButton=byId<HTMLButtonElement>('review-latest'),apply=byId<HTMLButtonElement>('apply-edits'),comparisonPanel=byId('conflict-review'),comparisonHeading=byId('conflict-heading'),latestRevision=byId('latest-revision'),comparisons=byId('comparisons');
const keys=[...categories,'preview','sound','quietHours','attentionLimit'] as const;
type Key=typeof keys[number];type Choice='mine'|'latest';
type Pending=Readonly<{prior:State;attempted:Settings}>;
type Comparison=Readonly<{pending:Pending;latest:State;choices:Map<Key,Choice>}>;
let retained:Pending|null=null,comparison:Comparison|null=null;
const equal=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);
const labels:Record<Key,string>={deadline:'Deadline',reply:'Reply','next-step':'Next step',idea:'Idea',preview:'Preview privacy',sound:'Sound preference',quietHours:'Quiet hours',attentionLimit:'Today attention limit'};
function value(s:Settings,k:Key){switch(k){case 'preview':return s.preview;case 'sound':return s.sound;case 'quietHours':return s.quietHours;case 'attentionLimit':return s.attentionLimit;default:return s.categories.includes(k);}}
function describe(s:Settings,k:Key):string{switch(k){case 'preview':return s.preview==='generic'?'Generic only':'Category only';case 'quietHours':{const q=s.quietHours;return q?`${q.timeZone} · ${clock(q.startMinute)} to ${clock(q.endMinute)}`:'Off';}case 'attentionLimit':return String(s.attentionLimit);case 'sound':return s.sound?'On':'Off';default:return s.categories.includes(k)?'Included':'Not included';}}
function node<K extends keyof HTMLElementTagNameMap>(tag:K,text?:string){const el=document.createElement(tag);if(text!==undefined)el.textContent=text;return el;}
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
function controls(){fields.disabled=busy||!current||!!pending||conflict;reload.disabled=busy;latestButton.hidden=!retained||!!comparison;latestButton.disabled=busy||!retained||!!comparison;apply.disabled=busy||!comparison||comparison.choices.size!==keys.length;zone.disabled=start.disabled=end.disabled=!quiet.checked;}
const clock=(value:number)=>`${String(Math.floor(value/60)).padStart(2,'0')}:${String(value%60).padStart(2,'0')}`;
function minute(value:string){if(!/^\d{2}:\d{2}$/u.test(value))throw new Error('Invalid time');const h=Number(value.slice(0,2)),m=Number(value.slice(3));if(h>23||m>59)throw new Error('Invalid time');return h*60+m;}
function edit(settings:Settings){
  for(const check of checks)check.checked=settings.categories.some(c=>c===check.value);
  privacy.value=settings.preview;sound.checked=settings.sound;limit.value=String(settings.attentionLimit);quiet.checked=settings.quietHours!==null;
  zone.value=settings.quietHours?.timeZone??'UTC';start.value=clock(settings.quietHours?.startMinute??1320);end.value=clock(settings.quietHours?.endMinute??420);controls();
}
function draft():Settings{return parseSettings({categories:categories.filter(c=>checks.some(check=>check.value===c&&check.checked)),preview:privacy.value,sound:sound.checked,attentionLimit:Number(limit.value),quietHours:quiet.checked?{timeZone:zone.value,startMinute:minute(start.value),endMinute:minute(end.value)}:null});}
function clearComparison(){comparison=null;retained=null;comparisonPanel.hidden=true;latestRevision.textContent='';comparisons.replaceChildren();}
function clearToday(){today.hidden=true;items.replaceChildren();todayStatus.textContent='';}
function showToday(next:State){today.hidden=false;items.replaceChildren();for(const label of next.today.labels){const li=document.createElement('li');li.textContent=label;items.append(li);}todayStatus.textContent=next.today.quiet?'Quiet hours active.':next.today.labels.length?'Authorized items: '+next.today.labels.length:'No eligible items.';}
function conceal(){current=null;pending=null;conflict=false;clearComparison();section.hidden=true;form.reset();zone.value='';revision.textContent='';clearToday();controls();}
function display(next:State,edits:Settings=next.settings){clearComparison();current=next;conflict=false;pending=null;edit(edits);section.hidden=false;revision.textContent='Saved revision '+next.revision;showToday(next);controls();}
function showComparison(captured:Pending,latest:State){
  const selected:Comparison={pending:captured,latest,choices:new Map()};comparison=selected;
  section.hidden=true;revision.textContent='';form.reset();zone.value='';latestRevision.textContent='Latest saved revision '+latest.revision;
  const fragment=document.createDocumentFragment();
  for(const key of keys){
    const original=value(captured.prior.settings,key),mine=value(captured.attempted,key),fresh=value(latest.settings,key);
    const changed=!equal(mine,original),latestChanged=!equal(fresh,original),different=!equal(mine,fresh),needsChoice=changed&&latestChanged&&different,hasOptions=changed&&different;
    const group=node('fieldset');group.append(node('legend',labels[key]),node('p',needsChoice?'Both changed. Choose a version.':hasOptions?'Your change is proposed. You can choose latest instead.':'Latest value will be retained.'));
    for(const [label,settings] of [['Original saved',captured.prior.settings],['My attempted edit',captured.attempted],['Latest saved',latest.settings]] as const)group.append(node('p',label+': '+describe(settings,key)));
    if(!hasOptions)selected.choices.set(key,'latest');else{
      if(!needsChoice)selected.choices.set(key,'mine');
      for(const choice of ['mine','latest'] as const){const label=node('label'),radio=node('input');radio.type='radio';radio.name='merge-'+key;radio.value=choice;radio.checked=selected.choices.get(key)===choice;label.append(radio,node('span',(choice==='mine'?'Keep my ':'Use latest ')+labels[key]));group.append(label);
        radio.addEventListener('change',()=>{if(comparison!==selected||retained!==captured||busy||!radio.isConnected||comparisonPanel.hidden||!radio.checked)return;selected.choices.set(key,choice);controls();message('Review selections before applying edits.');});}
    }fragment.append(group);
  }comparisons.replaceChildren(fragment);comparisonPanel.hidden=false;showToday(latest);controls();
}
async function reviewLatest(){if(busy||!conflict||!retained||comparison||current!==retained.prior)return;const captured=retained;busy=true;controls();let shown=false;try{const fresh=parseState(await request());if(retained!==captured||current!==captured.prior||fresh.revision<=captured.prior.revision)throw new Error('Unavailable');showComparison(captured,fresh);shown=true;message('Latest settings loaded. Review selections before applying edits.');}catch{conceal();message('Preferences unavailable. Reload to check access.');}finally{busy=false;controls();(shown?comparisonHeading:reload).focus();}}
function applySelected(){const selected=comparison;if(busy||!selected||retained!==selected.pending||current!==selected.pending.prior||comparisonPanel.hidden||selected.choices.size!==keys.length)return;
  const pick=(k:Key)=>selected.choices.get(k)==='mine'?selected.pending.attempted:selected.latest.settings;
  try{const edits=parseSettings({categories:categories.filter(c=>pick(c).categories.includes(c)),preview:pick('preview').preview,sound:pick('sound').sound,quietHours:pick('quietHours').quietHours,attentionLimit:pick('attentionLimit').attentionLimit});display(selected.latest,edits);message('Selected edits applied. Review settings and save when ready.');checks[0]?.focus();}catch{message('Combined settings are invalid. Choose another version or reload.');}}
async function refresh(){if(busy)return;busy=true;if(conflict)conceal();controls();try{display(parseState(await request()));message('Saved settings loaded.');}catch{pending=null;conceal();message('Preferences unavailable. Reload to check access.');}finally{busy=false;controls();}}
async function saveExact(){if(busy||!pending)return;const submitted=pending;busy=true;controls();try{
  const result=parseSaved(await request(submitted));if(result.savedRevision!==submitted.expectedRevision+1)throw new Error('Unavailable');
  if(result.state.revision===result.savedRevision&&JSON.stringify(result.state.settings)!==JSON.stringify(submitted.settings))throw new Error('Unavailable');
  display(result.state);message(result.state.revision===result.savedRevision?'Preferences saved.':'Saved earlier. Current settings loaded.');
}catch(error){
  if(error instanceof RequestFailure&&error.kind==='forbidden'){pending=null;conceal();message('Preferences unavailable. Reload to check access.');}
  else if(error instanceof RequestFailure&&error.kind==='conflict'){retained=current&&current.revision===submitted.expectedRevision?Object.freeze({prior:current,attempted:submitted.settings}):null;pending=null;conflict=true;revision.textContent='';clearToday();message('Settings changed. Review latest settings or reload to discard edits.');}
  else if(error instanceof RequestFailure&&error.kind==='invalid'){pending=null;message('Save rejected. Check your changes.');}
  else{pending=null;conceal();message('Save outcome unknown. Reload saved settings before editing.');}
}finally{busy=false;controls();if(!current||conflict)(retained?latestButton:reload).focus();}}
form.addEventListener('submit',event=>{event.preventDefault();if(busy||pending||conflict||!current)return;try{pending=parseSave({expectedRevision:current.revision,key:crypto.randomUUID(),settings:draft()});}catch{message('Check categories, time zone and quiet hours.');return;}void saveExact();});
quiet.addEventListener('change',controls);cancel.addEventListener('click',()=>{if(!busy&&!pending&&!conflict&&current){edit(current.settings);message('Edits cancelled.');}});
reload.addEventListener('click',()=>void refresh());latestButton.addEventListener('click',()=>void reviewLatest());apply.addEventListener('click',applySelected);
void refresh();
