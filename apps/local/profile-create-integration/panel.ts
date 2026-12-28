import {BODY_LIMIT,parseProfile,parsePending,parseApproval,parseCancelled,parseCommit,parseSaved,sameProfile,ticket,type Profile,type PendingView,type SavedView} from './shape.ts';
const el=<T extends HTMLElement=HTMLElement>(id:string)=>document.getElementById(id) as T;
const editor=el<HTMLFormElement>('editor'),fields=el<HTMLFieldSetElement>('fields'),status=el('status'),projection=el('projection'),projectionTitle=el('projection-title'),revision=el('revision');
const review=el<HTMLButtonElement>('review'),clear=el<HTMLButtonElement>('clear'),check=el<HTMLButtonElement>('check'),create=el<HTMLButtonElement>('create'),change=el<HTMLButtonElement>('change'),lookup=el<HTMLButtonElement>('lookup');
const reviewActions=el('review-actions'),unknownActions=el('unknown-actions'),shownEmpty=el('shown-empty');
const keys=['name','job','instructions','avatar','color','backdrop','notifications'] as const;
const inputs=new Map<typeof keys[number],HTMLInputElement|HTMLTextAreaElement|HTMLSelectElement>(keys.map(key=>[key,el<HTMLInputElement|HTMLTextAreaElement|HTMLSelectElement>(key)]));
const session=document.querySelector<HTMLMetaElement>('meta[name="nimmee-fixture-session"]')?.content??'';
type Mode='editing'|'review'|'unknown'|'saved'|'concealed-review';let mode:Mode='editing',busy=false,pending:PendingView|null=null,approved=false;
function literal(value:string):string{return value.replace(/[\\\p{Cf}\u2028\u2029]/gu,char=>char==='\\'?'\\\\':'\\u{'+char.codePointAt(0)!.toString(16).toUpperCase()+'}'+(char==='\u2028'||char==='\u2029'?'\n':''));}
function controls(){editor.hidden=mode!=='editing';fields.disabled=busy||mode!=='editing';review.disabled=fields.disabled;clear.disabled=fields.disabled;reviewActions.hidden=mode!=='review'&&mode!=='concealed-review';check.disabled=busy||!pending;create.disabled=busy||mode!=='review'||!approved;change.disabled=busy||!pending;unknownActions.hidden=mode!=='unknown';lookup.disabled=busy||!pending;reviewActions.setAttribute('aria-busy',String(busy));}
function conceal(){projection.hidden=true;revision.hidden=true;revision.textContent='';shownEmpty.hidden=true;for(const key of keys)el('shown-'+key).textContent='';}
function show(profile:Profile,saved=false){projectionTitle.textContent=saved?'Saved private profile':'Exact profile review';for(const key of keys)el('shown-'+key).textContent=literal(profile[key]);shownEmpty.hidden=profile.instructions!=='';revision.hidden=!saved;revision.textContent=saved?'Saved revision 1':'';projection.hidden=false;}
function message(text:string){status.textContent=text;}
function input():Profile{return parseProfile(Object.fromEntries(keys.map(key=>[key,inputs.get(key)!.value])));}
async function request(path:string,body?:unknown,previewTicket?:string):Promise<unknown>{
  if(!ticket(session))throw new Error('Unavailable');const response=await fetch('/fixture/'+path,{method:body===undefined?'GET':'POST',cache:'no-store',redirect:'error',signal:AbortSignal.timeout(12000),headers:{'x-nimmee-fixture-session':session,...(previewTicket?{'x-nimmee-preview-ticket':previewTicket}:{}),...(body!==undefined?{'Content-Type':'application/json'}:{})},...(body!==undefined?{body:JSON.stringify(body)}:{})});
  if(!response.ok)throw new Error('Unavailable');if(!/^application\/json(?:;\s*charset=utf-8)?$/iu.test(response.headers.get('content-type')??'')||!response.body)throw new Error('Unavailable');const reader=response.body.getReader(),decoder=new TextDecoder('utf-8',{fatal:true});let bytes=0,text='';
  try{for(;;){const part=await reader.read();if(part.done)break;bytes+=part.value.byteLength;if(bytes>BODY_LIMIT){await reader.cancel();throw new Error('Unavailable');}text+=decoder.decode(part.value,{stream:true});}text+=decoder.decode();return JSON.parse(text);}finally{reader.releaseLock();}
}
async function prepare(){if(busy||mode!=='editing')return;let proposed:Profile;try{proposed=input();}catch{message('Check the profile details and text limits.');return;}busy=true;controls();
  try{const next=parsePending(await request('preview',proposed));if(!sameProfile(next.profile,proposed))throw new Error('Unavailable');pending=next;approved=false;mode='review';show(next.profile);message('Awaiting independent approval.');}
  catch{pending=null;approved=false;conceal();message('Profile review unavailable. Review again when ready.');}
  finally{busy=false;controls();if(mode==='review')check.focus();else review.focus();}
}
async function inspectApproval(){if(busy||!pending||(mode!=='review'&&mode!=='concealed-review'))return;const selected=pending;busy=true;controls();
  try{const next=parseApproval(await request('approval',undefined,selected.ticket));if(next.ticket!==selected.ticket)throw new Error('Unavailable');approved=next.approved;mode='review';show(selected.profile);message(approved?'Independent approval confirmed. Create when ready.':'Awaiting independent approval.');}
  catch{approved=false;mode='concealed-review';conceal();message('Review unavailable. Check approval or change details.');}
  finally{busy=false;controls();(approved?create:check).focus();}
}
async function editAgain(){if(busy||!pending||(mode!=='review'&&mode!=='concealed-review'))return;const selected=pending;busy=true;controls();
  try{parseCancelled(await request('cancel',{ticket:selected.ticket}));pending=null;approved=false;mode='editing';conceal();message('Review cancelled. Edit your profile details.');}
  catch{approved=false;mode='concealed-review';conceal();message('Review unavailable. Check approval or change details.');}
  finally{busy=false;controls();if(mode==='editing')inputs.get('name')!.focus();else change.focus();}
}
function saved(next:SavedView,selected:PendingView){if(next.ticket!==selected.ticket||!sameProfile(next.profile,selected.profile))throw new Error('Unavailable');mode='saved';pending=null;approved=false;show(next.profile,true);message('Private profile created. No assistant process started.');}
async function commit(){if(busy||mode!=='review'||!pending||!approved)return;const selected=pending;busy=true;controls();
  try{const next=parseCommit(await request('create',{ticket:selected.ticket}));saved(next,selected);}
  catch{mode='unknown';approved=false;conceal();message('Creation outcome unknown. Check saved profile before continuing.');}
  finally{busy=false;controls();if(mode==='unknown')lookup.focus();else status.focus();}
}
async function inspectSaved(){if(busy||mode!=='unknown'||!pending)return;const selected=pending;busy=true;controls();
  try{const next=parseSaved(await request('result',undefined,selected.ticket));saved(next,selected);}
  catch{conceal();message('Saved result unavailable. Check again when authorized.');}
  finally{busy=false;controls();if(mode==='unknown')lookup.focus();else status.focus();}
}
editor.addEventListener('submit',event=>{event.preventDefault();void prepare();});clear.addEventListener('click',()=>{if(!busy&&mode==='editing'){editor.reset();message('Draft cleared.');inputs.get('name')!.focus();}});check.addEventListener('click',()=>void inspectApproval());change.addEventListener('click',()=>void editAgain());create.addEventListener('click',()=>void commit());lookup.addEventListener('click',()=>void inspectSaved());conceal();controls();
