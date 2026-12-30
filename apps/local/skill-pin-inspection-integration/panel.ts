import {INSPECTION_PATH,RESPONSE_LIMIT,SESSION_HEADER,parseInspectionView,type InspectionView} from './shape.ts';

function element<T extends HTMLElement>(id:string):T{
  const node=document.getElementById(id);
  if(!node)throw new Error('Inspection unavailable');
  return node as T;
}
const open=element<HTMLButtonElement>('open'),refresh=element<HTMLButtonElement>('refresh'),close=element<HTMLButtonElement>('close');
const status=element('status'),details=element('inspection'),title=element('skill-title'),revision=element('revision');
const configuration=element('configuration'),markdown=element('markdown'),tools=element('tools'),noTools=element('no-tools');
const meta=document.querySelector<HTMLMetaElement>('meta[name="nimmee-fixture-session"]');
const session=meta?.content??'';
meta?.remove();
const REQUEST_TIMEOUT=5000,VISIBLE_LIMIT=60_000;
const unavailable='Pinned skill unavailable. Refresh to check access.';
const closed='Inspection closed.';

let generation=0;
let controller:AbortController|undefined;
let expiry:number|undefined;
function clear(){
  details.hidden=true;
  title.replaceChildren();
  revision.replaceChildren();
  configuration.replaceChildren();
  markdown.replaceChildren();
  tools.replaceChildren();
  tools.hidden=true;
  noTools.hidden=true;
}
function invalidate(){
  generation++;
  controller?.abort();
  controller=undefined;
  window.clearTimeout(expiry);
  expiry=undefined;
  clear();
}
function controls(active:boolean){
  open.hidden=active;
  refresh.hidden=!active;
  close.hidden=!active;
}
function dismiss(focus:boolean,message:string){
  invalidate();
  controls(false);
  status.textContent=message;
  if(focus)open.focus();
}
function render(view:InspectionView){
  title.textContent=view.title;
  revision.textContent=String(view.pinRevision);
  configuration.textContent=view.enabled?'Enabled':'Disabled';
  markdown.textContent=view.markdown;
  for(const name of view.declaredTools){
    const item=document.createElement('li');
    item.textContent=name;
    tools.append(item);
  }
  noTools.hidden=view.declaredTools.length!==0;
  tools.hidden=view.declaredTools.length===0;
  details.hidden=false;
}

async function read(result:Response):Promise<InspectionView>{
  if(result.status!==200||result.redirected||!/^application\/json(?:;\s*charset=utf-8)?$/iu.test(result.headers.get('content-type')??'')||!result.body)throw new Error(unavailable);
  const length=result.headers.get('content-length');
  if(length!==null&&(!/^\d+$/u.test(length)||Number(length)>RESPONSE_LIMIT))throw new Error(unavailable);
  const reader=result.body.getReader(),decoder=new TextDecoder('utf-8',{fatal:true});
  let total=0,body='';
  try{
    for(;;){
      const part=await reader.read();
      if(part.done)break;
      total+=part.value.byteLength;
      if(total>RESPONSE_LIMIT)throw new Error(unavailable);
      body+=decoder.decode(part.value,{stream:true});
    }
    return parseInspectionView(JSON.parse(body+decoder.decode()));
  }catch(error){
    void reader.cancel().catch(()=>{});
    throw error;
  }finally{reader.releaseLock();}
}
async function load(){
  invalidate();
  controls(true);
  refresh.focus();
  status.textContent='Checking the selected pin…';
  const active=generation,request=new AbortController();
  controller=request;
  const timeout=window.setTimeout(()=>request.abort(),REQUEST_TIMEOUT);
  try{
    if(!/^[0-9a-f]{64}$/u.test(session))throw new Error(unavailable);
    const result=await fetch(INSPECTION_PATH,{
      method:'GET',headers:{[SESSION_HEADER]:session},credentials:'omit',cache:'no-store',
      redirect:'error',mode:'same-origin',signal:request.signal,
    });
    const display=await read(result);
    if(generation!==active)return;
    if(document.visibilityState==='hidden'||request.signal.aborted){dismiss(false,closed);return;}
    render(display);
    status.textContent='Pinned skill loaded. Refresh to check for changes.';
    expiry=window.setTimeout(()=>{
      if(generation!==active)return;
      invalidate();
      status.textContent='Inspection expired. Refresh to check access.';
    },VISIBLE_LIMIT);
  }catch{
    if(generation!==active)return;
    clear();
    status.textContent=unavailable;
  }finally{
    window.clearTimeout(timeout);
    if(generation===active)controller=undefined;
  }
}
open.addEventListener('click',()=>{void load();});
refresh.addEventListener('click',()=>{void load();});
close.addEventListener('click',()=>dismiss(true,closed));
document.addEventListener('keydown',event=>{
  if(event.key==='Escape'&&!close.hidden){event.preventDefault();dismiss(true,closed);}
});
document.addEventListener('visibilitychange',()=>{
  if(document.visibilityState==='hidden')dismiss(false,closed);
});
window.addEventListener('pagehide',()=>dismiss(false,''));
window.addEventListener('pageshow',event=>{if(event.persisted)dismiss(false,closed);});
