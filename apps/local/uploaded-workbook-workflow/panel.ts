import {mountWorkbook} from '../../../packages/ui/table/workbook/view.ts';
import {reviewOf,observedOf,openedOf,workbookOf,MAX_UPLOAD,MAX_WORKBOOK,MAX_RESPONSE} from './shape.ts';
import type {UploadReview} from '../selected-file-intake/index.ts';
const el=<T extends HTMLElement>(id:string)=>document.getElementById(id) as T;
const token=document.querySelector<HTMLMetaElement>('meta[name="fixture-token"]')?.content??'';
const file=el<HTMLInputElement>('file'),kind=el<HTMLSelectElement>('kind'),reviewButton=el<HTMLButtonElement>('review'),cancel=el<HTMLButtonElement>('cancel'),storeButton=el<HTMLButtonElement>('store'),reconcileButton=el<HTMLButtonElement>('reconcile'),openButton=el<HTMLButtonElement>('open'),closeButton=el<HTMLButtonElement>('close');
const status=el('status'),reviewed=el('reviewed'),stored=el('stored'),storedFacts=el('stored-facts'),eligible=el('eligible'),panel=el('workbook-panel'),heading=el('workbook-heading'),target=el('workbook');
type Attempt=Readonly<{name:string;review:UploadReview}>;
type Prepared=Attempt&Readonly<{bytes:Uint8Array}>;
type Ready=Attempt&Readonly<{observation:string}>;
let prepared:Prepared|null=null,uncertain:Attempt|null=null,ready:Ready|null=null,busy=false,storing=false,generation=0;
let selectionKey:string|null=null,view:ReturnType<typeof mountWorkbook>|null=null;
function message(value:string){status.textContent=value;}
const chosen=()=>file.files?.length===1?file.files[0]:undefined;
function canOpen(value:Ready|null){return !!value&&value.review.contentType==='application/json'&&value.review.length>0&&value.review.length<=MAX_WORKBOOK;}
function controls(){
 file.disabled=kind.disabled=busy||!!uncertain;
 reviewButton.disabled=busy||!!uncertain||!!prepared||!chosen()||!kind.value;
 storeButton.disabled=busy||!prepared||!!uncertain;
 cancel.disabled=busy||!chosen()&&!kind.value&&!ready&&!uncertain&&!prepared;
 cancel.textContent=uncertain?'Discard recovery details':'Cancel selection';
 reconcileButton.hidden=!uncertain;reconcileButton.disabled=busy||!uncertain;
 openButton.disabled=busy||!canOpen(ready)||!!selectionKey;
 closeButton.disabled=busy||!selectionKey;
}
function reviewHeaders(r:UploadReview):Record<string,string>{return {'x-reviewed-key':r.requestKey,'x-reviewed-length':String(r.length),'x-reviewed-sha':r.digest,'x-reviewed-type':r.contentType};}
async function request(path:string,init:RequestInit={},ms=5000):Promise<unknown>{
 if(!/^[a-f0-9-]{36}$/u.test(token))throw Error('Unavailable');
 const controller=new AbortController();let timer:ReturnType<typeof setTimeout>|undefined;
 const deadline=new Promise<never>((_,reject)=>{timer=setTimeout(()=>{controller.abort();reject(Error('Unavailable'));},ms);});
 async function receive(){
  const headers=new Headers(init.headers);headers.set('x-fixture-token',token);
  const r=await fetch('/fixture/'+path,{...init,headers,credentials:'omit',cache:'no-store',redirect:'error',signal:controller.signal});
  if(controller.signal.aborted||!r.ok||r.headers.get('content-type')!=='application/json; charset=utf-8'||!r.body)throw Error('Unavailable');
  const reader=r.body.getReader(),decoder=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});let size=0,text='';
  try{for(;;){const part=await reader.read();if(controller.signal.aborted)throw Error('Unavailable');if(part.done)break;size+=part.value.byteLength;if(size>MAX_RESPONSE){await reader.cancel();throw Error('Unavailable');}text+=decoder.decode(part.value,{stream:true});}text+=decoder.decode();}finally{reader.releaseLock();}
  if(controller.signal.aborted)throw Error('Unavailable');return JSON.parse(text) as unknown;
 }
 try{return await Promise.race([receive(),deadline]);}finally{clearTimeout(timer);controller.abort();}
}
const post=(path:string,value:unknown)=>request(path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(value)});
function retire(){
 const previous=selectionKey;selectionKey=null;view?.dispose();view=null;target.replaceChildren();panel.hidden=true;
 if(previous)void post('retire',{selectionKey:previous}).catch(()=>{});
}
function facts(node:HTMLElement,value:Attempt){
 node.replaceChildren();
 for(const [label,text] of [['Selected file',value.name],['Content type',value.review.contentType],['Length (bytes)',String(value.review.length)],['SHA-256',value.review.digest]]){
  const dt=document.createElement('dt'),dd=document.createElement('dd');dt.textContent=label;dd.textContent=text;dd.dir='auto';node.append(dt,dd);
 }
}
function clearStored(){ready=null;retire();stored.hidden=true;storedFacts.replaceChildren();eligible.textContent='';}
function clearReview(){prepared=null;reviewed.hidden=true;reviewed.replaceChildren();}
function clearSelection(){generation++;clearReview();clearStored();uncertain=null;file.value='';kind.value='';busy=false;storing=false;controls();}
function changed(){if(busy||uncertain)return;generation++;clearReview();clearStored();message(chosen()?'File selected. Choose content type and review.':'Choose a file and content type.');controls();}
function showReady(attempt:Attempt,observation:string,recovered:boolean){
 clearReview();uncertain=null;ready=Object.freeze({name:attempt.name,review:attempt.review,observation});
 file.value='';kind.value='';facts(storedFacts,ready);stored.hidden=false;
 eligible.textContent=canOpen(ready)?'Complete JSON up to 8 KiB may be opened with independent preview permission.':'This stored file is not eligible for workbook review (complete JSON, 1 to 8,192 bytes).';
 message(recovered?'Exact saved upload recovered. Open is a separate authorized read.':'Artifact ready in the private local store. Open is a separate authorized read.');
}
async function prepare(){
 const f=chosen(),type=kind.value;if(busy||uncertain||prepared||!f||(type!=='application/json'&&type!=='text/plain'))return;
 if(!Number.isSafeInteger(f.size)||f.size<0||f.size>MAX_UPLOAD){message('File exceeds the 1 MiB upload limit.');return;}
 const ticket=++generation;busy=true;controls();message('Checking selected file bytes.');
 try{
  const buffer=await f.arrayBuffer();if(buffer.byteLength!==f.size)throw Error('Unavailable');
  const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',buffer)),n=>n.toString(16).padStart(2,'0')).join('');
  if(ticket!==generation)return;if(chosen()!==f||kind.value!==type)throw Error('Unavailable');
  const review=reviewOf({requestKey:crypto.randomUUID(),length:buffer.byteLength,digest,contentType:type});
  prepared=Object.freeze({name:f.name,review,bytes:new Uint8Array(buffer)});facts(reviewed,prepared);reviewed.hidden=false;message('Exact file review ready. Store only if these details are correct.');
 }catch{if(ticket===generation){clearReview();message('Selected file unavailable. Review again.');}}
 finally{if(ticket===generation){busy=false;controls();if(prepared)storeButton.focus();}}
}
function unknownAttempt(p:Attempt){
 clearReview();clearStored();file.value='';kind.value='';uncertain=Object.freeze({name:p.name,review:p.review});
 message('Upload outcome unknown. Check the exact saved state without retrying, or discard recovery details. Discarding does not undo storage.');
}
async function store(){
 if(busy||!prepared||uncertain)return;const p=prepared,ticket=++generation;busy=true;storing=true;controls();message('Storing exactly the reviewed bytes.');
 try{
  const response=observedOf(await request('commit',{method:'POST',headers:{...reviewHeaders(p.review),'content-type':'application/octet-stream'},body:new Uint8Array(p.bytes).buffer},18000),p.review);
  if(ticket!==generation)return;
  if(response.result.status==='ready'&&response.observation)showReady(p,response.observation,false);
  else if(response.result.status==='unknown')unknownAttempt(p);
  else{clearReview();file.value='';kind.value='';message(response.result.status==='rejected'?'Native content policy rejected the upload. Nothing is available to open.':'Selected bytes did not match the review. Choose again.');}
 }catch{if(ticket===generation)unknownAttempt(p);}
 finally{if(ticket===generation){busy=false;storing=false;controls();(uncertain?reconcileButton:canOpen(ready)?openButton:file).focus();}}
}
async function reconcile(){
 if(busy||!uncertain)return;const p=uncertain,ticket=++generation;busy=true;controls();message('Checking exact saved state without writing.');
 try{
  const response=observedOf(await request('reconcile',{headers:reviewHeaders(p.review)}),p.review);
  if(ticket!==generation)return;
  if(response.result.status==='ready'&&response.observation)showReady(p,response.observation,true);
  else message('Exact upload outcome remains unknown. No write was retried.');
 }catch{if(ticket===generation)message('Exact upload outcome remains unknown. No write was retried.');}
 finally{if(ticket===generation){busy=false;controls();(uncertain?reconcileButton:canOpen(ready)?openButton:file).focus();}}
}
async function open(){
 if(busy||!canOpen(ready)||!ready||selectionKey)return;
 const p=ready,ticket=++generation;busy=true;controls();message('Checking independent workbook preview permission.');
 try{
  const opened=openedOf(await post('open',{observation:p.observation}));
  if(ticket!==generation||ready!==p){void post('retire',opened).catch(()=>{});return;}
  selectionKey=opened.selectionKey;
  view=mountWorkbook(target,async()=>{
   const key=opened.selectionKey;if(selectionKey!==key||ticket!==generation)throw Error('Unavailable');
   const response=await request('workbook',{headers:{'x-selection-key':key}});
   if(selectionKey!==key||ticket!==generation||ready!==p)throw Error('Unavailable');
   const checked=workbookOf(response,key),bytes=new TextEncoder().encode(checked.source);
   if(bytes.byteLength!==p.review.length)throw Error('Unavailable');
   const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),n=>n.toString(16).padStart(2,'0')).join('');
   if(selectionKey!==key||ticket!==generation||ready!==p||digest!==p.review.digest)throw Error('Unavailable');
   return checked;
  });
  panel.hidden=false;const visible=await view.refresh();
  if(ticket!==generation||ready!==p)return;
  if(!visible)throw Error('Unavailable');
  message('Selected workbook opened read-only. Prepare TSV manually; no clipboard write.');heading.focus();
 }catch{if(ticket===generation){retire();message('Selected workbook unavailable. Verify access and choose Open again.');openButton.focus();}}
 finally{if(ticket===generation){busy=false;controls();if(!selectionKey)openButton.focus();}}
}
file.addEventListener('change',changed);kind.addEventListener('change',changed);reviewButton.addEventListener('click',()=>void prepare());storeButton.addEventListener('click',()=>void store());reconcileButton.addEventListener('click',()=>void reconcile());openButton.addEventListener('click',()=>void open());
closeButton.addEventListener('click',()=>{if(!busy&&selectionKey){generation++;retire();message('Workbook closed. Stored file is unchanged.');controls();openButton.focus();}});
cancel.addEventListener('click',()=>{if(busy)return;const unknown=!!uncertain;clearSelection();message(unknown?'Recovery details discarded. A prior upload may exist; storage was not changed.':'Selection cancelled. No stored files were removed.');file.focus();});
window.addEventListener('offline',()=>{
 const attempt=storing?prepared:uncertain??ready;generation++;retire();clearStored();clearReview();busy=false;storing=false;file.value='';kind.value='';
 if(attempt)unknownAttempt(attempt);else message('Local workflow unavailable. Select and review again when connected.');controls();
});
controls();
