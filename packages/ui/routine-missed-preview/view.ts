import {decodePreview,selectionOf,type Selection} from './model.ts';
import type {RoutineMissedPreview} from '../../../apps/local/routine-missed-preview/index.ts';
type Read=()=>unknown|Promise<unknown>;
type Active={token:symbol;selection:Selection;read:Read};
export function mountRoutineMissedPreview(host:HTMLElement){
 const doc=host.ownerDocument,win=doc.defaultView;
 const node=<K extends keyof HTMLElementTagNameMap>(tag:K,text?:string)=>{const el=doc.createElement(tag);if(text!==undefined)el.textContent=text;return el;};
 const panel=node('section');panel.className='missed-preview';panel.setAttribute('aria-label','Missed-run what-if preview');
 const header=node('header'),eyebrow=node('p','SAVED ROUTINE · WHAT-IF'),title=node('h2','Missed-run preview');eyebrow.className='missed-kicker';
 header.append(eyebrow,title,node('p','Inspect the saved policy at a selected hypothetical UTC time. Nothing is scheduled, queued or run by this preview.'));
 const refresh=node('button','Refresh preview');refresh.type='button';refresh.setAttribute('aria-disabled','true');
 const status=node('p','Select a current saved routine to inspect.');status.className='missed-status';status.setAttribute('role','status');status.setAttribute('aria-live','polite');
 const results=node('div');results.className='missed-results';results.setAttribute('aria-busy','false');
 const caveat=node('aside');caveat.className='missed-caveat';caveat.append(node('h3','Actual wake and recovery'),node('p','Actual wake capability, host availability, execution grant, clock checks and recovery are not established by this preview. Candidate slots are hypothetical policy output, not committed work.'));
 panel.append(header,refresh,status,results,caveat);host.append(panel);
 let mounted=true,connected=win?.navigator.onLine!==false,activation:symbol|null=null,active:Active|null=null,request=0,busy=false;
 const setStatus=(message:string)=>{status.textContent=message;refresh.setAttribute('aria-disabled',String(!active||!connected||busy));results.setAttribute('aria-busy',String(busy));};
 const clear=(message:string)=>{request++;busy=false;results.replaceChildren();setStatus(message);};
 const live=(token:symbol,id:number)=>mounted&&connected&&activation===token&&active?.token===token&&request===id;
 function render(p:RoutineMissedPreview){
  const out=doc.createDocumentFragment();const info=node('div');info.className='missed-summary';const list=node('dl');
  const fact=(name:string,value:string|null,isTime=false)=>{const dt=node('dt',name),dd=node('dd');if(value===null)dd.textContent='None';else if(isTime){const time=node('time',value);time.dateTime=value;dd.append(time);}else dd.textContent=value;list.append(dt,dd);};
  const kinds={paused:'Paused',exhausted:'No next occurrence',future:'Not due at sample time',due:'Saved occurrence due at sample time'};
  info.append(node('p','HYPOTHETICAL RESULT'),node('h3',kinds[p.kind]));
  fact('Saved revision',String(p.revision));fact('Saved time zone',p.timeZone);fact('Hypothetical sample (UTC)',p.sampleUtc,true);
  fact('Missed-run policy',p.missed.kind==='skip'?'Skip missed slots':p.missed.kind==='latest'?'Latest eligible slot':'Bounded catch-up');
  if(p.missed.kind!=='skip')fact('Grace window',String(p.missed.graceSeconds)+' seconds');if(p.missed.kind==='catch-up')fact('Maximum candidate slots',String(p.missed.limit));
  fact('Current saved next pointer (UTC)',p.currentNextDue,true);fact('Illustrative next pointer (UTC)',p.illustrativeNextDue,true);info.append(list);out.append(info);
  const state=node('p',p.kind==='paused'?'The saved routine is paused. No candidate work is predicted.':p.kind==='exhausted'?'The enabled saved routine has no next occurrence. No candidate work is predicted.':p.kind==='future'?'The saved pointer falls after the selected sample. No candidate work is predicted.':'The saved pointer is due at this sample. The policy predicts only the candidates shown below.');out.append(state);
  if(p.kind==='due'){
   const section=node('section');section.append(node('h3','Illustrative candidate slots'));
   if(!p.candidateSlots.length)section.append(node('p','No candidate slots under this policy at the selected sample.'));
   else{const ol=node('ol');for(const slot of p.candidateSlots){const li=node('li'),time=node('time',slot.dueAt),mark=node('span',slot.classification==='on-time'?'On time at sample':'Late at sample');time.dateTime=slot.dueAt;mark.className='missed-class';li.append(time,mark);ol.append(li);}section.append(ol);}
   if(p.skippedRange){const range=node('div');range.className='missed-range';range.append(node('h3','Illustrative skipped interval (inclusive UTC)'),node('p','A time range, not a count of skipped occurrences.'));const dl=node('dl');for(const [label,value] of [['From',p.skippedRange.firstDueAt],['Through',p.skippedRange.throughAt]] as const){const time=node('time',value);time.dateTime=value;const dd=node('dd');dd.append(time);dl.append(node('dt',label),dd);}range.append(dl);section.append(range);}
   out.append(section);
  }
  results.replaceChildren(out);
 }
 function refreshNow(){
  const selected=active;if(!selected||!mounted||!connected||busy)return;
  const token=selected.token,id=++request;busy=true;results.replaceChildren();setStatus('Checking current authorized preview…');
  void Promise.resolve().then(()=>live(token,id)?selected.read():null).then(raw=>{
   if(!live(token,id))return;const value=decodePreview(raw,selected.selection);if(!live(token,id))return;
   busy=false;if(value){render(value);setStatus('Hypothetical preview ready. Refresh to check current saved state.');}else{results.replaceChildren();setStatus('Preview unavailable. Refresh after checking the current selection.');}
  },()=>{if(live(token,id)){busy=false;results.replaceChildren();setStatus('Preview unavailable. Refresh after checking the current selection.');}});
 }
 refresh.addEventListener('click',refreshNow);
 function retire(token:symbol,message='Selection cleared. Choose a current saved routine.'){if(activation!==token)return;activation=null;active=null;clear(message);}
 function connection(online:boolean){if(!mounted)return;connected=online;activation=null;active=null;clear(online?'Connection restored. Choose a current saved routine; refresh is explicit.':'Disconnected. Previous preview cleared.');}
 const offline=()=>connection(false),online=()=>connection(true);win?.addEventListener('offline',offline);win?.addEventListener('online',online);
 return {
  activate(raw:unknown,read:Read){const token=Symbol();if(!mounted)return ()=>{};activation=token;active=null;clear('Checking selection…');const selection=selectionOf(raw);if(!mounted||activation!==token)return ()=>{};
   if(!selection||typeof read!=='function'||!connected){retire(token,connected?'Selection unavailable. Choose a current saved routine.':'Disconnected. Previous preview cleared.');return ()=>{};}
   active={token,selection,read};setStatus('Selected saved routine. Refresh to inspect the hypothetical preview.');return ()=>retire(token);
  },connection,dispose(){if(!mounted)return;mounted=false;activation=null;active=null;request++;busy=false;results.replaceChildren();win?.removeEventListener('offline',offline);win?.removeEventListener('online',online);refresh.removeEventListener('click',refreshNow);panel.remove();}
 };
}
