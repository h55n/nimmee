import type {SelectedNoteReview,SelectedNoteReady,SelectedNoteFailure} from '../../../apps/local/selected-note-workflow/index.ts';
export type NoteWorkflowPort=Readonly<{readReview():Promise<unknown>;store(viewKey:string):Promise<unknown>}>;
type Expected=Readonly<Pick<SelectedNoteReview,'viewKey'|'length'|'digest'|'contentType'>>;
const maxBytes=8192;
function exact(raw:unknown,keys:readonly string[]):Record<string,unknown>{
 if(!raw||typeof raw!=='object'||Array.isArray(raw))throw new Error('Invalid selected note view');const p=Object.getPrototypeOf(raw),d=Object.getOwnPropertyDescriptors(raw);
 if((p!==Object.prototype&&p!==null)||Reflect.ownKeys(d).length!==keys.length||keys.some(k=>!Object.hasOwn(d,k)||!Object.hasOwn(d[k],'value')||!d[k].enumerable))throw new Error('Invalid selected note view');return Object.fromEntries(keys.map(k=>[k,d[k].value]));
}
function own(raw:unknown,key:string):unknown{if(!raw||typeof raw!=='object')throw new Error('Invalid selected note view');const d=Object.getOwnPropertyDescriptor(raw,key);if(!d||!Object.hasOwn(d,'value')||!d.enumerable)throw new Error('Invalid selected note view');return d.value;}
function metadata(o:Record<string,unknown>){
 if(typeof o.length!=='number'||!Number.isSafeInteger(o.length)||o.length<1||o.length>maxBytes||typeof o.digest!=='string'||!/^[a-f0-9]{64}(?![\s\S])/.test(o.digest)||o.contentType!=='text/plain')throw new Error('Invalid note metadata');return {length:o.length,digest:o.digest,contentType:'text/plain' as const};
}
export function parseNoteView(raw:unknown):SelectedNoteReview|SelectedNoteReady|SelectedNoteFailure{
 const status=own(raw,'status');
 if(status==='unavailable'||status==='changed'||status==='unknown'){exact(raw,['status']);return Object.freeze({status});}
 if(status==='review'){
  const o=exact(raw,['status','viewKey','text','length','digest','contentType']),m=metadata(o);
  if(typeof o.viewKey!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}(?![\s\S])/.test(o.viewKey)||typeof o.text!=='string'||o.text.length>maxBytes||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/u.test(o.text))throw new Error('Invalid selected note text');
  const bytes=new TextEncoder().encode(o.text);if(bytes.length!==m.length||new TextDecoder('utf-8',{ignoreBOM:true}).decode(bytes)!==o.text)throw new Error('Invalid selected note bytes');
  return Object.freeze({status,viewKey:o.viewKey,text:o.text,...m});
 }
 if(status==='ready'){const o=exact(raw,['status','length','digest','contentType']);return Object.freeze({status,...metadata(o)});}
 throw new Error('Invalid selected note view');
}
function expected(view:SelectedNoteReview):Expected{return Object.freeze({viewKey:view.viewKey,length:view.length,digest:view.digest,contentType:view.contentType});}
export function mountSelectedNoteWorkflow(container:HTMLElement,port:NoteWorkflowPort){
 const d=container.ownerDocument,root=d.createElement('section');root.className='selected-note';root.setAttribute('aria-label','Reviewed selected note');
 const heading=d.createElement('h1');heading.textContent='Store reviewed note selection';const intro=d.createElement('p');intro.textContent='Only the current independently approved selected text can be stored. This does not read the whole note, attach it to a message, or send it.';
 const load=d.createElement('button'),store=d.createElement('button'),retry=d.createElement('button');for(const b of [load,store,retry])b.type='button';load.textContent='Load reviewed selection';store.textContent='Store reviewed selection';retry.textContent='Retry same approved selection';
 const status=d.createElement('output');status.setAttribute('role','status');status.setAttribute('aria-live','polite');
 const text=d.createElement('pre');text.className='selected-note-text';text.setAttribute('aria-label','Reviewed selected text');text.dir='auto';text.hidden=true;
 const info=d.createElement('dl');info.setAttribute('aria-label','Selected note metadata');info.hidden=true;
 const receipt=d.createElement('dl');receipt.setAttribute('aria-label','Stored note metadata');receipt.hidden=true;
 root.append(heading,intro,load,status,text,info,store,retry,receipt);container.append(root);
 let current:SelectedNoteReview|null=null,recover:Expected|null=null,busy=false,available=true,disposed=false,generation=0;
 function controls(){load.disabled=!available||busy;store.disabled=!available||busy||!current;retry.disabled=!available||busy||!recover;retry.hidden=!recover;root.setAttribute('aria-busy',String(busy));}
 function pair(dl:HTMLDListElement,name:string,value:string){const dt=d.createElement('dt'),dd=d.createElement('dd');dt.textContent=name;dd.textContent=value;dl.append(dt,dd);}
 function meta(dl:HTMLDListElement,m:Expected|SelectedNoteReady){dl.replaceChildren();pair(dl,'Content type',m.contentType);pair(dl,'Length (bytes)',String(m.length));pair(dl,'SHA-256',m.digest);dl.hidden=false;}
 function clear(message:string,waiting=false){current=null;recover=null;busy=waiting;text.textContent='';text.hidden=true;info.replaceChildren();info.hidden=true;receipt.replaceChildren();receipt.hidden=true;status.textContent=message;controls();}
 function uncertain(p:Expected){clear('Store outcome unknown. Retry only the same independently approved selection, or load a current review.');recover=p;controls();}
 async function read(){
  if(disposed||busy||!available)return false;const ticket=++generation;clear('Checking current independently approved selection.',true);
  try{
   const raw=await port.readReview();if(disposed||generation!==ticket||!available)return false;const result=parseNoteView(raw);
   if(result.status!=='review'){clear('Selected review unavailable. Load a current approved selection.');return false;}
   const bytes=new TextEncoder().encode(result.text),actual=Array.from(new Uint8Array(await d.defaultView!.crypto.subtle.digest('SHA-256',new Uint8Array(bytes).buffer)),n=>n.toString(16).padStart(2,'0')).join('');
   if(disposed||generation!==ticket||!available)return false;if(actual!==result.digest)throw new Error('Changed selected text');
   current=result;busy=false;text.textContent=result.text;text.hidden=false;meta(info,expected(result));status.textContent='Exact approved selection ready to store.';controls();return true;
  }catch{if(!disposed&&generation===ticket&&available)clear('Selected review unavailable. Load a current approved selection.');return false;}
 }
 async function apply(repeat:boolean){
  if(disposed||busy||!available)return false;const p=repeat?recover:current?expected(current):null;if(!p)return false;
  const ticket=++generation;clear(repeat?'Rechecking the same approved selection.':'Storing the exact approved selection.',true);
  try{
   const raw=await port.store(p.viewKey);if(disposed||generation!==ticket||!available)return false;const result=parseNoteView(raw);
   if(result.status==='ready'){
    if(result.length!==p.length||result.digest!==p.digest||result.contentType!==p.contentType){uncertain(p);return false;}
    clear('Selected note stored as a private ready artifact.');meta(receipt,result);return true;
   }
   if(result.status==='changed'||result.status==='unavailable'){clear('Selected review unavailable. Load a current approved selection.');return false;}
   uncertain(p);return false;
  }catch{if(!disposed&&generation===ticket&&available)uncertain(p);return false;}
 }
 load.addEventListener('click',()=>{void read();});store.addEventListener('click',()=>{void apply(false);});retry.addEventListener('click',()=>{void apply(true);});
 clear('Load a current independently approved selection.');return {disconnect(){available=false;generation++;clear('Selected review unavailable. An in-flight store outcome may remain unknown.');},dispose(){available=false;disposed=true;generation++;clear('');root.remove();}};
}
