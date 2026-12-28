import type {BackupReview,ReviewFailure,ReviewRow,CancelResult} from '../../../apps/local/staged-backup-review/index.ts';
export type BackupReviewPort=Readonly<{verify(operationKey:string):Promise<unknown>;recheck(viewKey:string,operationKey:string):Promise<unknown>;cancel(operationKey:string):Promise<unknown>}>;
const kinds={profile:'profiles',note:'notes',conversation:'conversations',artifact:'artifacts'} as const;
const statuses=['add','identical','conflict'] as const;
const labels={add:'Add',identical:'Identical',conflict:'Conflict'} as const;
const segment=/^(?:[a-zA-Z0-9]|[a-zA-Z0-9][a-zA-Z0-9._-]{0,94}[a-zA-Z0-9_-])(?![\s\S])/;
const device=/^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i;
function exact(raw:unknown,keys:readonly string[]):Record<string,unknown>{
 if(!raw||typeof raw!=='object'||Array.isArray(raw))throw new Error('Invalid backup review');const p=Object.getPrototypeOf(raw),d=Object.getOwnPropertyDescriptors(raw);
 if((p!==Object.prototype&&p!==null)||Reflect.ownKeys(d).length!==keys.length||keys.some(k=>!Object.hasOwn(d,k)||!Object.hasOwn(d[k],'value')||!d[k].enumerable))throw new Error('Invalid backup review');return Object.fromEntries(keys.map(k=>[k,d[k].value]));
}
function own(raw:unknown,k:string):unknown{if(!raw||typeof raw!=='object')throw new Error('Invalid backup review');const d=Object.getOwnPropertyDescriptor(raw,k);if(!d||!Object.hasOwn(d,'value')||!d.enumerable)throw new Error('Invalid backup review');return d.value;}
function number(raw:unknown,max:number):number{if(typeof raw!=='number'||!Number.isSafeInteger(raw)||raw<0||raw>max)throw new Error('Invalid backup review number');return raw;}
function uuid(x:unknown):string{if(typeof x!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}(?![\s\S])/.test(x))throw new Error('Invalid backup review key');return x;}
function choice<T extends string>(raw:unknown,values:readonly T[]):T{const v=values.find(x=>x===raw);if(v===undefined)throw new Error('Invalid backup review category');return v;}
function row(raw:unknown):ReviewRow{
 const o=exact(raw,['name','kind','bytes','status']),kind=choice(o.kind,['profile','note','conversation','artifact'] as const),status=choice(o.status,statuses),bytes=number(o.bytes,16*1024*1024);
 if(typeof o.name!=='string'||o.name.length>240)throw new Error('Invalid relative backup label');const parts=o.name.split('/');
 if(parts.length<2||parts.length>8||parts[0]!==kinds[kind]||parts.some(p=>!segment.test(p)||device.test(p)))throw new Error('Invalid relative backup label');
 return Object.freeze({name:o.name,kind,bytes,status});
}
export function parseBackupReview(raw:unknown):BackupReview|ReviewFailure{
 const status=own(raw,'status');if(status==='unavailable'||status==='changed'||status==='cancelled'){exact(raw,['status']);return Object.freeze({status});}
 if(status!=='verified')throw new Error('Invalid backup review');const o=exact(raw,['status','viewKey','objects','counts','totalBytes']),viewKey=uuid(o.viewKey),totalBytes=number(o.totalBytes,64*1024*1024);
 if(!Array.isArray(o.objects)||o.objects.length>128||Reflect.ownKeys(o.objects).length!==o.objects.length+1)throw new Error('Invalid backup review rows');
 const objects:ReviewRow[]=[],counts={add:0,identical:0,conflict:0},names=new Set<string>();let total=0,previous='';
 for(let i=0;i<o.objects.length;i++){
  const entry=Object.getOwnPropertyDescriptor(o.objects,String(i));if(!entry||!Object.hasOwn(entry,'value')||!entry.enumerable)throw new Error('Invalid backup review row');const r=row(entry.value),folded=r.name.toLowerCase();
  if(names.has(folded)||i>0&&r.name<=previous)throw new Error('Duplicate or unordered backup labels');names.add(folded);previous=r.name;objects.push(r);counts[r.status]++;total+=r.bytes;
 }
 for(const name of names)for(let i=name.indexOf('/');i!==-1;i=name.indexOf('/',i+1))if(names.has(name.slice(0,i)))throw new Error('Overlapping backup labels');
 const reported=exact(o.counts,['add','identical','conflict']);if(total!==totalBytes||reported.add!==counts.add||reported.identical!==counts.identical||reported.conflict!==counts.conflict)throw new Error('Invalid backup review totals');
 return Object.freeze({status,viewKey,objects:Object.freeze(objects),counts:Object.freeze(counts),totalBytes});
}
function parseCancel(raw:unknown):CancelResult{const o=exact(raw,['status']);if(o.status!=='cancellation-requested'&&o.status!=='not-active')throw new Error('Invalid verification cancellation');return {status:o.status};}
let instance=0;
export function mountStagedBackupReview(container:HTMLElement,port:BackupReviewPort){
 const d=container.ownerDocument,root=d.createElement('section'),prefix='nimmee-backup-review-'+ ++instance;root.className='backup-review';root.setAttribute('aria-label','Staged backup verification');
 const heading=d.createElement('h1');heading.textContent='Verify staged backup';const intro=d.createElement('p');intro.textContent='Checks the selected authorized staged objects and destination conflict metadata. Verification does not decrypt, extract, import, restore or overwrite any workspace data.';
 const verify=d.createElement('button'),recheck=d.createElement('button'),cancel=d.createElement('button');for(const b of [verify,recheck,cancel])b.type='button';verify.textContent='Verify staged objects';recheck.textContent='Recheck exact verification';cancel.textContent='Cancel verification';
 const status=d.createElement('output');status.setAttribute('role','status');status.setAttribute('aria-live','polite');
 const summary=d.createElement('p');summary.className='backup-counts';summary.hidden=true;
 const filterLabel=d.createElement('label'),filter=d.createElement('select');filter.id=prefix+'-filter';filterLabel.htmlFor=filter.id;filterLabel.textContent='Show verification status';
 for(const [value,label] of [['all','All staged objects'],['add','Add'],['identical','Identical'],['conflict','Conflict']]){const option=d.createElement('option');option.value=value;option.textContent=label;filter.append(option);}
 const filtered=d.createElement('p');filtered.className='backup-filtered';filtered.hidden=true;
 const rows=d.createElement('ul');rows.className='backup-rows';rows.setAttribute('role','list');rows.setAttribute('aria-label','Verified staged objects');
 root.append(heading,intro,verify,recheck,cancel,status,summary,filterLabel,filter,filtered,rows);container.append(root);
 type Active=Readonly<{key:string;generation:number}>;let current:BackupReview|null=null,active:Active|null=null,asked=false,available=true,disposed=false,generation=0;
 function controls(){verify.disabled=!available||!!active;recheck.disabled=!available||!!active||!current;cancel.disabled=!available||!active||asked;filter.disabled=!current||!!active;filter.hidden=filterLabel.hidden=!current;root.setAttribute('aria-busy',String(!!active));}
 function clear(message:string){current=null;rows.replaceChildren();summary.textContent=filtered.textContent='';summary.hidden=filtered.hidden=true;filter.value='all';status.textContent=message;controls();}
 function renderRows(){
  if(!current)return;const list=current.objects.filter(row=>filter.value==='all'||row.status===filter.value);rows.replaceChildren();
  for(const r of list){const li=d.createElement('li'),name=d.createElement('strong'),detail=d.createElement('span'),state=d.createElement('span');name.textContent=r.name;name.dir='auto';detail.textContent=r.kind+' · '+r.bytes+' bytes';state.textContent=labels[r.status];state.className='backup-status';li.append(name,detail,state);rows.append(li);}
  filtered.hidden=false;filtered.textContent=list.length+' displayed of '+current.objects.length+' verified staged objects.';
 }
 function render(view:BackupReview,checked:boolean){current=view;summary.hidden=false;summary.textContent='Verified '+view.objects.length+' staged objects ('+view.totalBytes+' bytes). Add: '+view.counts.add+'. Identical: '+view.counts.identical+'. Conflict: '+view.counts.conflict+'.';filter.value='all';renderRows();status.textContent=checked?'Exact prior verification is still current. No restore was performed.':'Staged integrity and conflict verification complete. No restore was performed.';controls();}
 async function run(repeat:boolean){
  if(disposed||!available||active||repeat&&!current)return false;const previous=current;let key:string;
  try{key=d.defaultView!.crypto.randomUUID();}catch{clear('Verification unavailable. Verify again.');return false;}
  const operation:Active=Object.freeze({key,generation:++generation});active=operation;asked=false;clear(repeat?'Rechecking the exact previous verification.':'Verifying selected staged object bytes.');
  try{
   const raw=repeat?await port.recheck(previous!.viewKey,key):await port.verify(key);if(disposed||!available||active!==operation||generation!==operation.generation)return false;
   const result=parseBackupReview(raw),cancelAsked=asked;active=null;asked=false;
   if(result.status==='cancelled'){clear('Verification cancelled. No restore was performed.');return false;}
   if(cancelAsked){clear('Verification result discarded after cancellation was requested.');return false;}
   if(result.status==='verified'){render(result,repeat);return true;}
   clear('Verification unavailable or changed. Verify again.');return false;
  }catch{if(!disposed&&available&&active===operation&&generation===operation.generation){const cancelled=asked;active=null;asked=false;clear(cancelled?'Verification ended after cancellation was requested. Verify again.':'Verification unavailable or changed. Verify again.');}return false;}
 }
 async function requestCancel(){
  if(disposed||!available||!active||asked)return;const operation=active;asked=true;status.textContent='Cancellation requested. Waiting for verification to stop.';controls();
  try{const result=parseCancel(await port.cancel(operation.key));if(!disposed&&available&&active===operation&&result.status==='not-active')status.textContent='Cancellation was not accepted. Waiting for verification to finish.';}
  catch{if(!disposed&&available&&active===operation)status.textContent='Cancellation request unavailable. Waiting for verification to finish.';}
 }
 verify.addEventListener('click',()=>{void run(false);});recheck.addEventListener('click',()=>{void run(true);});cancel.addEventListener('click',()=>{void requestCancel();});filter.addEventListener('change',()=>{if(!disposed&&current&&!active)renderRows();});
 clear('Verify the selected staged backup.');return {disconnect(){available=false;generation++;active=null;asked=false;clear('Staged review unavailable. Verification may still be stopping.');},dispose(){available=false;disposed=true;generation++;active=null;asked=false;clear('');root.remove();}};
}
