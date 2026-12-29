import type {HistoryView,RestoreView,RestoreResult,Failure,ProfileVersion} from '../../../apps/local/profile-history-restore/index.ts';
import type {Profile} from '../../../apps/local/agent-profiles/spec.ts';
export type HistoryPort=Readonly<{read():Promise<unknown>;next(pageRevision:number):Promise<unknown>;prepare(pageRevision:number,historicalRevision:number):Promise<unknown>;applyApproved(planRevision:number):Promise<unknown>}>;
const profileKeys=['name','job','instructions','avatar','color','backdrop','notifications'] as const;
const labels={name:'Name',job:'Job',instructions:'Instructions',avatar:'Avatar style',color:'Color',backdrop:'Backdrop',notifications:'Notification preference'} as const;
function exact(raw:unknown,keys:readonly string[]):Record<string,unknown>{
 if(!raw||typeof raw!=='object'||Array.isArray(raw))throw new Error('Invalid profile view');const proto=Object.getPrototypeOf(raw),d=Object.getOwnPropertyDescriptors(raw);
 if((proto!==Object.prototype&&proto!==null)||Reflect.ownKeys(d).length!==keys.length||keys.some(k=>!Object.hasOwn(d,k)||!Object.hasOwn(d[k],'value')||!d[k].enumerable))throw new Error('Invalid profile view');return Object.fromEntries(keys.map(k=>[k,d[k].value]));
}
function own(raw:unknown,k:string):unknown{if(!raw||typeof raw!=='object')throw new Error('Invalid profile view');const d=Object.getOwnPropertyDescriptor(raw,k);if(!d||!Object.hasOwn(d,'value')||!d.enumerable)throw new Error('Invalid profile view');return d.value;}
function rev(x:unknown):number{if(typeof x!=='number'||!Number.isSafeInteger(x)||x<1)throw new Error('Invalid revision');return x;}
function date(x:unknown):string{if(typeof x!=='string'||new Date(x).toISOString()!==x)throw new Error('Invalid saved time');return x;}
function text(x:unknown,max:number,empty:boolean,multi:boolean):string{
 const banned=multi?/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\uD800-\uDFFF]/u:/[\u0000-\u001f\u007f\uD800-\uDFFF]/u;
 if(typeof x!=='string'||x.length>max*2||Array.from(x).length>max||banned.test(x)||!empty&&!x.trim())throw new Error('Invalid profile text');return x;
}
function member<T extends string>(x:unknown,values:readonly T[]):T{const v=values.find(a=>a===x);if(v===undefined)throw new Error('Invalid profile choice');return v;}
function prefs(raw:unknown):Profile{
 const o=exact(raw,profileKeys);if(typeof o.color!=='string'||!/^#[0-9a-f]{6}(?![\s\S])/.test(o.color))throw new Error('Invalid profile color');
 return Object.freeze({name:text(o.name,80,false,false),job:text(o.job,160,false,false),instructions:text(o.instructions,16384,true,true),avatar:member(o.avatar,['initials','spark','leaf','sun','moon','stone'] as const),color:o.color,backdrop:member(o.backdrop,['plain','dawn','graphite','linen'] as const),notifications:member(o.notifications,['all','mentions','off'] as const)});
}
function version(raw:unknown):ProfileVersion{const o=exact(raw,['revision','savedAt','profile']);return Object.freeze({revision:rev(o.revision),savedAt:date(o.savedAt),profile:prefs(o.profile)});}
export function parseProfileHistory(raw:unknown):HistoryView|RestoreView|RestoreResult|Failure{
 const status=own(raw,'status');
 if(status==='unavailable'||status==='changed'||status==='not-approved'){exact(raw,['status']);return Object.freeze({status});}
 if(status==='history'){
  const o=exact(raw,['status','pageRevision','currentRevision','rows','hasNext']),pageRevision=rev(o.pageRevision),currentRevision=rev(o.currentRevision),hasNext=o.hasNext;
  if(!Array.isArray(o.rows)||o.rows.length>8||Reflect.ownKeys(o.rows).length!==o.rows.length+1||typeof hasNext!=='boolean'||hasNext&&o.rows.length!==8)throw new Error('Invalid profile history page');
  const rows:HistoryView['rows'][number][]=[];let previous=0;
  for(let i=0;i<o.rows.length;i++){const d=Object.getOwnPropertyDescriptor(o.rows,String(i));if(!d||!Object.hasOwn(d,'value')||!d.enumerable)throw new Error('Invalid profile history');const row=exact(d.value,['revision','savedAt']),revision=rev(row.revision);if(revision<=previous||revision>currentRevision)throw new Error('Invalid profile history order');previous=revision;rows.push(Object.freeze({revision,savedAt:date(row.savedAt)}));}
  return Object.freeze({status,pageRevision,currentRevision,rows:Object.freeze(rows),hasNext});
 }
 if(status==='review'){
  const o=exact(raw,['status','planRevision','current','historical']),current=version(o.current),historical=version(o.historical);if(historical.revision>=current.revision)throw new Error('Invalid restoration version');
  return Object.freeze({status,planRevision:rev(o.planRevision),current,historical});
 }
 if(status==='restored'){
  const o=exact(raw,['status','newRevision','fromRevision']),newRevision=rev(o.newRevision),fromRevision=rev(o.fromRevision);if(fromRevision>=newRevision)throw new Error('Invalid restoration receipt');return Object.freeze({status,newRevision,fromRevision});
 }
 throw new Error('Invalid profile view');
}
export function mountProfileHistory(container:HTMLElement,port:HistoryPort){
 const d=container.ownerDocument,root=d.createElement('section');root.className='profile-history';root.setAttribute('aria-label','Profile revision history');
 const heading=d.createElement('h1');heading.textContent='Agent profile history';const intro=d.createElement('p');intro.textContent='Review saved settings for the selected agent. Restoration creates a new revision and requires independent review approval. It does not replace earlier history or activate a running agent.';
 const status=d.createElement('output');status.setAttribute('role','status');status.setAttribute('aria-live','polite');
 const reload=d.createElement('button'),next=d.createElement('button'),apply=d.createElement('button');for(const b of [reload,next,apply])b.type='button';reload.textContent='Reload history';next.textContent='Next history page';apply.textContent='Apply approved restore';
 const rows=d.createElement('ol');rows.className='profile-rows';rows.setAttribute('role','list');rows.setAttribute('aria-label','Saved revisions');
 const comparison=d.createElement('div');comparison.className='profile-comparison';comparison.hidden=true;
 root.append(heading,intro,status,reload,rows,next,comparison,apply);container.append(root);
 let current:HistoryView|null=null,plan:RestoreView|null=null,busy=false,disposed=false,generation=0;
 function controls(){reload.disabled=busy;next.disabled=busy||!current?.hasNext;apply.disabled=busy||!plan;root.setAttribute('aria-busy',String(busy));}
 function clear(message:string,waiting=false){current=null;plan=null;busy=waiting;rows.replaceChildren();comparison.replaceChildren();comparison.hidden=true;status.textContent=message;controls();}
 function renderHistory(view:HistoryView){
  current=view;plan=null;busy=false;rows.replaceChildren();comparison.replaceChildren();comparison.hidden=true;
  status.textContent='Current profile revision '+view.currentRevision+'. '+view.rows.length+' saved revisions on this page.'+(view.hasNext?' More revisions available.':' No next page.');
  const capture=view;for(const row of view.rows){const li=d.createElement('li'),time=d.createElement('time'),button=d.createElement('button');time.dateTime=row.savedAt;time.textContent=row.savedAt;button.type='button';button.textContent='Review revision '+row.revision;button.disabled=row.revision===view.currentRevision;li.append(time,button);rows.append(li);
   button.addEventListener('click',()=>{if(disposed||busy||current!==capture||!rows.contains(button)||button.disabled)return;void prepare(row.revision);});}
  controls();
 }
 function column(name:string,v:ProfileVersion){
  const s=d.createElement('section'),h=d.createElement('h2'),dl=d.createElement('dl');h.textContent=name+' revision '+v.revision;s.setAttribute('aria-label',name+' revision '+v.revision);s.append(h,dl);
  for(const k of profileKeys){const dt=d.createElement('dt'),dd=d.createElement('dd');dt.textContent=labels[k];dd.textContent=v.profile[k];dd.dir='auto';dl.append(dt,dd);}return s;
 }
 function renderReview(p:RestoreView){
  current=null;plan=p;busy=false;rows.replaceChildren();comparison.replaceChildren(column('Current',p.current),column('Historical',p.historical));comparison.hidden=false;
  status.textContent='Exact restoration review ready. Independent approval is required before applying.';controls();
 }
 function failure(result:Failure){clear(result.status==='not-approved'?'No independent approval for this restore. Reload history to review again.':result.status==='changed'?'Profile history changed. Reload history to continue.':'Profile operation unavailable. Reload history to inspect current state.');}
 async function read(kind:'read'|'next'){
  if(disposed||busy||kind==='next'&&!current?.hasNext)return false;const previous=current,ticket=++generation;clear('Checking authorized profile history.',true);
  try{const raw=kind==='read'?await port.read():await port.next(previous!.pageRevision);if(disposed||generation!==ticket)return false;
   const view=parseProfileHistory(raw);if(view.status==='history'){
    if(kind==='next'&&(view.pageRevision<=previous!.pageRevision||view.currentRevision!==previous!.currentRevision)){clear('Profile history changed. Reload history to continue.');return false;}renderHistory(view);return true;
   }if(view.status==='changed'||view.status==='unavailable'||view.status==='not-approved')failure(view);else clear('Profile operation unavailable. Reload history to inspect current state.');return false;
  }catch{if(!disposed&&generation===ticket)clear('Profile operation unavailable. Reload history to inspect current state.');return false;}
 }
 async function prepare(revision:number){
  if(disposed||busy||!current||revision>=current.currentRevision||!current.rows.some(x=>x.revision===revision))return false;
  const base=current,ticket=++generation;clear('Checking exact stored profile revision.',true);
  try{const raw=await port.prepare(base.pageRevision,revision);if(disposed||generation!==ticket)return false;const p=parseProfileHistory(raw);
   if(p.status==='review'){if(p.current.revision!==base.currentRevision||p.historical.revision!==revision||p.planRevision<=base.pageRevision){clear('Profile history changed. Reload history to continue.');return false;}renderReview(p);return true;}
   if(p.status==='changed'||p.status==='unavailable'||p.status==='not-approved')failure(p);else clear('Profile operation unavailable. Reload history to inspect current state.');return false;
  }catch{if(!disposed&&generation===ticket)clear('Profile operation unavailable. Reload history to inspect current state.');return false;}
 }
 async function restore(){
  if(disposed||busy||!plan)return false;const p=plan,ticket=++generation;clear('Checking independent approval and restoring exact revision.',true);
  try{const raw=await port.applyApproved(p.planRevision);if(disposed||generation!==ticket)return false;const result=parseProfileHistory(raw);
   if(result.status==='restored'){if(result.fromRevision!==p.historical.revision||result.newRevision!==p.current.revision+1){clear('Restore outcome unknown. Reload history to inspect current state.');return false;}clear('Restored revision '+result.fromRevision+' as new revision '+result.newRevision+'. Reload history to inspect.');return true;}
   if(result.status==='not-approved'||result.status==='changed')failure(result);else clear('Restore outcome unknown. Reload history to inspect current state.');return false;
  }catch{if(!disposed&&generation===ticket)clear('Restore outcome unknown. Reload history to inspect current state.');return false;}
 }
 reload.addEventListener('click',()=>{void read('read');});next.addEventListener('click',()=>{void read('next');});apply.addEventListener('click',()=>{void restore();});
 clear('Load selected profile history.');return {read:()=>read('read'),disconnect(){generation++;clear('Profile operation unavailable. Reload history to inspect current state.');},dispose(){disposed=true;generation++;clear('');root.remove();}};
}
