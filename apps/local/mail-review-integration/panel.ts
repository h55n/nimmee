import {RESPONSE_LIMIT,isFixtureTicket,parseReview,displayLiteral,type Review} from './shape.ts';
const el=<T extends HTMLElement=HTMLElement>(id:string)=>document.getElementById(id) as T;
const actions=el('actions'),status=el('status'),section=el('review'),open=el<HTMLButtonElement>('open'),refresh=el<HTMLButtonElement>('refresh'),close=el<HTMLButtonElement>('close');
const revision=el('revision'),warning=el('warning'),to=el('to'),cc=el('cc'),bcc=el('bcc'),subject=el('subject'),body=el('body'),bodyEmpty=el('body-empty'),attachments=el('attachments'),noAttachments=el('no-attachments');
const ticket=document.querySelector<HTMLMetaElement>('meta[name="nimmee-fixture-session"]')?.content??'';let opened=false,generation=0,pending=0;
function controls(){open.hidden=opened;refresh.hidden=!opened;close.hidden=!opened;open.disabled=pending>=2;refresh.disabled=pending>=2;actions.setAttribute('aria-busy',String(pending>0));}
function conceal(){section.hidden=true;for(const node of [revision,to,cc,bcc,subject,body])node.textContent='';attachments.replaceChildren();warning.hidden=true;bodyEmpty.hidden=true;noAttachments.hidden=true;}
function show(next:Review){revision.textContent='Saved revision '+next.revision;warning.hidden=!next.noRecipients;
  for(const [node,values] of [[to,next.to],[cc,next.cc],[bcc,next.bcc]] as const)node.textContent=values.length?values.join('\n'):'None';
  subject.textContent=next.subject?displayLiteral(next.subject):'No subject';body.textContent=displayLiteral(next.body);bodyEmpty.hidden=next.body.length!==0;noAttachments.hidden=next.attachments.length!==0;
  attachments.replaceChildren(...next.attachments.map((item,index)=>{const row=document.createElement('li');row.textContent=`Attachment ${index+1} · ${item.contentType} · ${item.length} bytes · Verified ready`;return row;}));section.hidden=false;
}
async function read():Promise<Review>{
  if(!isFixtureTicket(ticket))throw new Error('Unavailable');const response=await fetch('/fixture/review',{method:'GET',cache:'no-store',redirect:'error',headers:{'x-nimmee-fixture-session':ticket},signal:AbortSignal.timeout(12000)});
  if(!response.ok||!/^application\/json(?:;\s*charset=utf-8)?$/iu.test(response.headers.get('content-type')??'')||!response.body)throw new Error('Unavailable');
  const reader=response.body.getReader(),decoder=new TextDecoder('utf-8',{fatal:true});let bytes=0,text='';
  try{for(;;){const part=await reader.read();if(part.done)break;bytes+=part.value.byteLength;if(bytes>RESPONSE_LIMIT){await reader.cancel();throw new Error('Unavailable');}text+=decoder.decode(part.value,{stream:true});}text+=decoder.decode();return parseReview(JSON.parse(text));}finally{reader.releaseLock();}
}
async function load(){if(!opened||pending>=2)return;const request=++generation;pending++;conceal();status.textContent='Checking saved review…';controls();
  try{const next=await read();if(opened&&request===generation){show(next);status.textContent='Saved review loaded.';}}
  catch{if(opened&&request===generation){conceal();status.textContent='Mail review unavailable. Refresh to check access.';}}
  finally{pending--;controls();}
}
open.addEventListener('click',()=>{if(opened||pending>=2)return;opened=true;controls();close.focus();void load();});
refresh.addEventListener('click',()=>{if(opened)void load();});
close.addEventListener('click',()=>{if(!opened)return;opened=false;generation++;conceal();status.textContent='Review closed.';controls();if(!open.disabled)open.focus();else status.focus();});
conceal();controls();
