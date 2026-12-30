import {BODY_LIMIT,parsePrepare,parseState,parseReview,parseResult,type State,type Review} from './shape.ts';
const el=<T extends HTMLElement>(id:string)=>document.getElementById(id) as T;
const session=document.querySelector<HTMLMetaElement>('meta[name="fixture-session"]')?.content??'';
const status=el('status'),reload=el<HTMLButtonElement>('reload'),source=el('source'),sourceName=el('source-name'),sourceRevision=el('source-revision'),form=el<HTMLFormElement>('form'),fields=el<HTMLFieldSetElement>('fields'),name=el<HTMLInputElement>('name'),instructions=el<HTMLInputElement>('instructions');
const reviewSection=el('review'),reviewHeading=el('review-heading'),facts=el('facts'),apply=el<HTMLButtonElement>('apply'),cancel=el<HTMLButtonElement>('cancel'),result=el('result'),resultHeading=el('result-heading'),resultValue=el('result-value');
let current:State|null=null,review:Review|null=null,busy=false;
let unknownObservation:string|null=null;
class Failure extends Error{readonly code:string;constructor(code:string){super(code);this.code=code;}}
async function request(path:string,body?:unknown):Promise<unknown>{
  if(!/^[a-f0-9-]{36}$/u.test(session))throw new Error('Unavailable');
  const controller=new AbortController();let timer:ReturnType<typeof setTimeout>|undefined;
  const deadline=new Promise<never>((_,reject)=>{timer=setTimeout(()=>{controller.abort();reject(new Error('Unavailable'));},5000);});
  async function receive():Promise<unknown>{
    const r=await fetch('/fixture/'+path,{signal:controller.signal,method:body===undefined?'GET':'POST',cache:'no-store',redirect:'error',credentials:'omit',headers:{'x-nimmee-fixture-session':session,...(body===undefined?{}:{'content-type':'application/json'})},...(body===undefined?{}:{body:JSON.stringify(body)})});
    if(controller.signal.aborted)throw new Error('Unavailable');
    if(!/^application\/json; charset=utf-8$/iu.test(r.headers.get('content-type')??'')||!r.body)throw new Error('Unavailable');
    const reader=r.body.getReader(),decoder=new TextDecoder('utf-8',{fatal:true});let size=0,text='';
    try{for(;;){const next=await reader.read();if(controller.signal.aborted)throw new Error('Unavailable');if(next.done)break;size+=next.value.byteLength;if(size>BODY_LIMIT){await reader.cancel();throw new Error('Unavailable');}text+=decoder.decode(next.value,{stream:true});}text+=decoder.decode();}finally{reader.releaseLock();}
    if(controller.signal.aborted)throw new Error('Unavailable');
    const value:unknown=JSON.parse(text);
    if(r.status===403)throw new Failure('unavailable');
    if(r.status===409&&value&&typeof value==='object'&&Object.keys(value).length===1&&'code' in value&&(value.code==='not-approved'||value.code==='changed'))throw new Failure(value.code);
    if(!r.ok)throw new Error('Unavailable');return value;
  }
  try{return await Promise.race([receive(),deadline]);}finally{clearTimeout(timer);controller.abort();}

}
function message(value:string){status.textContent=value;}
function controls(){reload.disabled=busy;fields.disabled=busy||!current||!!review;apply.disabled=busy||!review;cancel.disabled=busy||!review;}
function clearReview(){review=null;reviewSection.hidden=true;facts.replaceChildren();}
function clearResult(){result.hidden=true;resultHeading.textContent='Last observed saved copy';resultValue.textContent='';}
function conceal(){current=null;clearReview();clearResult();source.hidden=true;sourceName.textContent='';sourceRevision.textContent='';name.value='';instructions.checked=false;controls();}
function showResult(saved:{name:string;revision:number},heading='Last observed saved copy'){resultHeading.textContent=heading;resultValue.textContent=saved.name+' · Revision '+saved.revision;result.hidden=false;}
async function refresh(){if(busy)return;conceal();busy=true;controls();try{
  current=parseState(await request('state'));sourceName.textContent=current.sourceName;sourceRevision.textContent=String(current.sourceRevision);source.hidden=false;
  if(unknownObservation){
    if(current.lastCopy?.observation===unknownObservation){
      showResult(current.lastCopy,'Recovered exact saved copy');unknownObservation=null;message('Copy outcome reconciled. Saved state loaded.');
    }else{
      if(current.lastCopy)showResult(current.lastCopy,'Earlier observed saved copy');
      message('This copy outcome remains unknown. Latest saved state loaded; no result for this attempt was observed.');
    }
  }else{if(current.lastCopy)showResult(current.lastCopy);message('Saved state loaded.');}
}catch{conceal();message('Profile copy unavailable. Reload to check access.');}finally{busy=false;controls();if(!current)reload.focus();}}
function line(term:string,value:string,pre=false){const dt=document.createElement('dt'),dd=document.createElement('dd');dt.textContent=term;if(pre){const literal=document.createElement('pre');literal.textContent=value;literal.tabIndex=0;literal.setAttribute('aria-label',term);dd.append(literal);}else dd.textContent=value;facts.append(dt,dd);}
async function prepare(){if(busy||!current||review)return;let command;try{command=parsePrepare({revision:current.sourceRevision,name:name.value,copyInstructions:instructions.checked});}catch{message('Enter a valid new profile name.');return;}
  const observed=current;unknownObservation=null;clearResult();busy=true;controls();try{
    const exact=parseReview(await request('prepare',command));
    if(current!==observed||exact.sourceRevision!==command.revision||exact.copyInstructions!==command.copyInstructions||exact.profile.name!==command.name)throw new Error('Unavailable');
    review=exact;const p=exact.profile;line('Name',p.name);line('Role',p.job);line('Instructions',p.instructions|| (exact.copyInstructions?'Empty instructions':'Not included'),!!p.instructions);line('Avatar',p.avatar);line('Color',p.color);line('Backdrop',p.backdrop);line('Notifications','Off');reviewSection.hidden=false;
    message('Exact copy ready. Independent approval is required before applying.');
  }catch{conceal();message('Profile copy unavailable or changed. Reload to review current state.');}
  finally{busy=false;controls();(review?reviewHeading:reload).focus();}
}
async function cancelReview(){if(busy||!review)return;const captured=review;busy=true;controls();try{
  const value=await request('cancel',{plan:captured.plan});if(review!==captured||!value||typeof value!=='object'||Object.keys(value).length!==1||!('cancelled' in value)||value.cancelled!==true)throw new Error('Unavailable');
  clearReview();message('Review cancelled. No profile was copied.');
}catch{conceal();message('Profile copy unavailable. Reload to check access.');}finally{busy=false;controls();(current?name:reload).focus();}}
async function applyApproved(){if(busy||!review)return;const captured=review;busy=true;controls();try{
  const saved=parseResult(await request('apply',{plan:captured.plan}));if(review!==captured||saved.name!==captured.profile.name||saved.observation!==captured.observation)throw new Error('Unavailable');
  unknownObservation=null;conceal();showResult(saved);message('Profile copied. Reload saved state to review another copy.');
}catch(error){unknownObservation=error instanceof Failure?null:captured.observation;conceal();message(error instanceof Failure&&error.code==='not-approved'?'No independent approval. Reload to review again.':error instanceof Failure&&error.code==='changed'?'Source profile or review changed. Reload to review again.':error instanceof Failure?'Profile copy unavailable. Reload to check access.':'Copy outcome unknown. Reload saved state to inspect.');}
finally{busy=false;controls();(result.hidden?reload:resultHeading).focus();}}
form.addEventListener('submit',event=>{event.preventDefault();void prepare();});cancel.addEventListener('click',()=>void cancelReview());apply.addEventListener('click',()=>void applyApproved());reload.addEventListener('click',()=>void refresh());
void refresh();
