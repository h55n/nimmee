import {BODY_LIMIT,ticket,parseText,parseLoaded,parseReview,parseApproval,parseResult,parseCancelled,sameSnapshot,sameText,type Loaded,type ReviewView,type ResultView} from './shape.ts';
const byId=<T extends HTMLElement>(id:string)=>document.getElementById(id) as T;
const session=document.querySelector<HTMLMetaElement>('meta[name="nimmee-fixture-session"]')?.content??'';if(!ticket(session))throw new Error('Fixture unavailable');
const load=byId<HTMLButtonElement>('load'),preview=byId<HTMLButtonElement>('preview'),check=byId<HTMLButtonElement>('check'),discard=byId<HTMLButtonElement>('discard'),save=byId<HTMLButtonElement>('save'),inspect=byId<HTMLButtonElement>('inspect');
const title=byId<HTMLInputElement>('title'),markdown=byId<HTMLTextAreaElement>('markdown'),status=byId('status');
type Attempt=Readonly<{ticket:string;revision:number;digest:string}>;
let loaded:Loaded|null=null,pending:ReviewView|null=null,approved=false,busy=false,attempted=false,last:ResultView|null=null,attemptRef:Attempt|null=null;
class HttpError extends Error{readonly status:number;readonly code:'stale'|'unavailable';constructor(status:number,code:'stale'|'unavailable'){super('Unavailable');this.status=status;this.code=code;}}
async function request(path:string,body?:unknown,selected?:string):Promise<unknown>{
  const headers:Record<string,string>={'x-nimmee-fixture-session':session};if(selected)headers['x-nimmee-preview-ticket']=selected;if(body!==undefined)headers['content-type']='application/json';
  const response=await fetch(path,{method:body===undefined?'GET':'POST',headers,body:body===undefined?undefined:JSON.stringify(body),cache:'no-store',redirect:'error',signal:AbortSignal.timeout(5000)});
  if(response.headers.get('content-type')!=='application/json; charset=utf-8')throw new Error('Invalid response');
  const limit=response.ok?BODY_LIMIT:128,length=response.headers.get('content-length');if(length===null||!/^\d+$/u.test(length)||Number(length)>limit||!response.body)throw new Error('Invalid response');
  const reader=response.body.getReader(),chunks:Uint8Array[]=[];let total=0;
  try{for(;;){const next=await reader.read();if(next.done)break;total+=next.value.byteLength;if(total>limit){await reader.cancel();throw new Error('Invalid response');}chunks.push(next.value);}}finally{reader.releaseLock();}
  if(total!==Number(length))throw new Error('Invalid response');const bytes=new Uint8Array(total);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}
  const value:unknown=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
  if(!response.ok){if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).length!==1||!Object.hasOwn(value,'code'))throw new Error('Invalid response');const code=(value as {code:unknown}).code;if(code!=='unavailable'&&!(response.status===409&&code==='stale'))throw new Error('Invalid response');throw new HttpError(response.status,code);}
  return value;
}
function conceal(){loaded=null;pending=null;approved=false;last=null;title.value='';markdown.value='';}
function authorizedStale(error:unknown):boolean{return error instanceof HttpError&&error.status===409&&error.code==='stale';}
function failure(error:unknown){
  if(authorizedStale(error)){loaded=null;pending=null;approved=false;last=null;status.textContent='Current version changed. Draft not saved. Copy it before loading the current version.';}
  else{conceal();status.textContent='Current version or review unavailable. Load again when access is available.';}
}
function render(){
  load.disabled=busy||attempted;preview.disabled=busy||!loaded||!!pending||attempted;
  title.readOnly=markdown.readOnly=busy||!loaded||!!pending||attempted;
  byId('revision').textContent=loaded?'Revision '+loaded.revision+' · '+loaded.digest:'';
  byId('review').hidden=!pending||attempted;
  byId('before-title').textContent=pending?.previous.text.title??'';byId('before-text').textContent=pending?.previous.text.markdown??'';
  byId('after-title').textContent=pending?.candidate.title??'';byId('after-text').textContent=pending?.candidate.markdown??'';byId('digest').textContent=pending?'Candidate digest: '+pending.contentDigest:'';
  check.disabled=discard.disabled=busy||!pending||attempted;save.disabled=busy||!pending||!approved||attempted;
  inspect.hidden=!attempted||!attemptRef;inspect.disabled=busy;
  byId('result').hidden=!last;byId('result-heading').textContent=last?.state==='confirmed'?'Confirmed saved version':'Current version observed';
  byId('saved-revision').textContent=last?'Revision '+last.current.revision+' · '+last.current.digest:'';byId('saved-title').textContent=last?.current.text.title??'';byId('saved-markdown').textContent=last?.current.text.markdown??'';
}
async function loading(){if(busy||attempted)return;busy=true;conceal();render();try{loaded=parseLoaded(await request('/fixture/current'));title.value=loaded.text.title;markdown.value=loaded.text.markdown;status.textContent='Current version loaded. Edit and review changes.';}catch{conceal();status.textContent='Current version unavailable.';}finally{busy=false;render();}}
async function reviewing(){if(busy||!loaded||pending||attempted)return;let candidate:ReturnType<typeof parseText>;try{candidate=parseText({title:title.value,markdown:markdown.value});}catch{status.textContent='Enter a supported nonempty title and LF-only instructions within the byte limits.';return;}
  if(sameText(candidate,loaded.text)){status.textContent='No changes to review.';return;}
  const original=loaded;busy=true;approved=false;render();try{const value=parseReview(await request('/fixture/preview',{selection:original.ticket,...candidate}));if(!sameSnapshot(value.previous,original)||!sameText(value.candidate,candidate)||value.contentDigest===original.digest)throw new Error('Unusable review');pending=value;status.textContent='Exact changes prepared. Independent review required.';}catch(error){failure(error);}finally{busy=false;render();}}
async function checking(){if(busy||!pending||attempted)return;const p=pending;busy=true;approved=false;render();try{const value=parseApproval(await request('/fixture/approval',undefined,p.ticket));if(value.ticket!==p.ticket)throw new Error('Invalid review');approved=value.approved;status.textContent=approved?'Independent review verified. Save explicitly.':'Waiting for independent review.';}catch(error){failure(error);}finally{busy=false;render();}}
async function cancelling(){if(busy||!pending||attempted)return;const p=pending;busy=true;approved=false;render();try{parseCancelled(await request('/fixture/cancel',{ticket:p.ticket}));pending=null;status.textContent='Review discarded. Draft retained.';}catch(error){failure(error);}finally{busy=false;render();}}
function saveObservation(value:unknown,ref:Attempt){const observed=parseResult(value);if(observed.ticket!==ref.ticket||observed.state==='confirmed'&&(observed.current.revision!==ref.revision||observed.current.digest!==ref.digest))throw new Error('Unusable result');conceal();last=observed;status.textContent=observed.state==='confirmed'?'Saved reviewed version. Existing pins unchanged.':'Current version read. Prior save outcome not confirmed. No retry permitted.';}
async function saving(){
  if(busy||!pending||!approved||attempted)return;const p=pending,ref:Attempt=Object.freeze({ticket:p.ticket,revision:p.previous.revision+1,digest:p.contentDigest});
  busy=true;attempted=true;attemptRef=ref;conceal();status.textContent='Saving exact reviewed version.';render();
  try{saveObservation(await request('/fixture/save',{ticket:ref.ticket}),ref);}
  catch(error){if(authorizedStale(error)){attempted=false;attemptRef=null;title.value=p.candidate.title;markdown.value=p.candidate.markdown;failure(error);}else{conceal();status.textContent='Save outcome unknown. Inspect saved version; do not retry.';}}
  finally{busy=false;render();}
}
async function inspecting(){if(busy||!attemptRef||!attempted)return;const ref=attemptRef;busy=true;conceal();render();try{saveObservation(await request('/fixture/result',undefined,ref.ticket),ref);}catch{conceal();status.textContent='Saved version unavailable. No retry permitted.';}finally{busy=false;render();}}
load.addEventListener('click',()=>{void loading();});preview.addEventListener('click',()=>{void reviewing();});check.addEventListener('click',()=>{void checking();});discard.addEventListener('click',()=>{void cancelling();});save.addEventListener('click',()=>{void saving();});inspect.addEventListener('click',()=>{void inspecting();});render();void loading();
