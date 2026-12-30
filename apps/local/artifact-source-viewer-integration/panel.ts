import {parseSource,literalSegments,token,RESPONSE_LIMIT,type Source} from './shape.ts';
const el=<T extends HTMLElement>(id:string)=>document.getElementById(id) as T;
const status=el('status'),panel=el('panel'),type=el('type'),bytes=el('bytes'),extent=el('extent'),legend=el('legend'),empty=el('empty'),source=el<HTMLPreElement>('source');
const open=el<HTMLButtonElement>('open'),refresh=el<HTMLButtonElement>('refresh'),close=el<HTMLButtonElement>('close'),wrap=el<HTMLInputElement>('wrap');
const session=document.querySelector<HTMLMetaElement>('meta[name="nimmee-fixture-session"]')?.content??'';
let opened=false,generation=0,pending=0,current:Source|null=null;
async function request():Promise<Source>{
  token(session);
  const response=await fetch('/fixture/source',{method:'GET',cache:'no-store',redirect:'error',headers:{'x-nimmee-fixture-session':session},signal:AbortSignal.timeout(5000)});
  const length=response.headers.get('content-length');
  if(response.status!==200||!/^application\/json(?:;\s*charset=utf-8)?$/iu.test(response.headers.get('content-type')??'')||
     response.headers.has('content-encoding')||!length||!/^[1-9][0-9]{0,6}$/u.test(length)||Number(length)>RESPONSE_LIMIT||!response.body){
    await response.body?.cancel();
    throw new Error('Unavailable');
  }
  const body=await response.arrayBuffer();
  if(body.byteLength!==Number(length)||body.byteLength>RESPONSE_LIMIT)throw new Error('Unavailable');
  return parseSource(JSON.parse(new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(body)));
}
function message(value:string){status.textContent=value;}
function controls(){panel.hidden=!opened;open.hidden=opened;open.disabled=pending>=2;refresh.disabled=pending>=2;close.disabled=!opened;wrap.disabled=!current;source.classList.toggle('wrap',wrap.checked);}
function clear(){current=null;type.textContent='';bytes.textContent='';extent.textContent='';legend.hidden=true;empty.hidden=true;source.hidden=true;source.replaceChildren();source.scrollTop=0;source.scrollLeft=0;controls();}
function display(value:Source){current=value;type.textContent='Declared type: '+value.contentType;bytes.textContent=`Showing ${value.previewByteLength} of ${value.sourceByteLength} source UTF-8 bytes.`;extent.textContent=value.truncated?'Truncated preview. This is not the complete artifact.':'Complete source within the preview limit.';legend.hidden=value.text.length===0;empty.hidden=value.text.length!==0;source.replaceChildren();const fragment=document.createDocumentFragment();for(const segment of literalSegments(value)){if(segment.kind==='text')fragment.append(document.createTextNode(segment.text));else{const marker=document.createElement('span');marker.className='control-marker';marker.dir='ltr';marker.textContent=segment.text;fragment.append(marker);}}source.append(fragment);source.hidden=value.text.length===0;source.scrollTop=0;source.scrollLeft=0;controls();}
async function load(initiator:HTMLButtonElement){
  if(!opened||pending>=2)return;
  const focusRequested=document.activeElement===initiator;let focusMoved=false,target:HTMLElement|null=null;
  function observeFocus(event:FocusEvent){if(event.target!==initiator&&event.target!==document.body)focusMoved=true;}
  if(focusRequested)document.addEventListener('focusin',observeFocus);
  const sequence=++generation;pending++;
  try{
    clear();message('Loading selected source.');
    const value=await request();if(!opened||generation!==sequence)return;
    display(value);message('Selected source loaded.');target=value.text.length?source:refresh;
  }catch{
    if(!opened||generation!==sequence)return;
    clear();message('Source unavailable. Refresh to check access.');target=refresh;
  }finally{
    if(focusRequested)document.removeEventListener('focusin',observeFocus);
    pending--;controls();
    if(opened&&generation===sequence&&target&&focusRequested&&!focusMoved&&(document.activeElement===initiator||document.activeElement===document.body))target.focus();
  }
}
open.addEventListener('click',()=>{if(!opened&&pending<2){opened=true;void load(open);}});refresh.addEventListener('click',()=>void load(refresh));close.addEventListener('click',()=>{if(!opened)return;opened=false;generation++;clear();message('Preview closed.');if(!open.disabled)open.focus();});wrap.addEventListener('change',controls);controls();
