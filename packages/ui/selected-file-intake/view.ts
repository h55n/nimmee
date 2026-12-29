import type {UploadResult,UploadReview} from '../../../apps/local/selected-file-intake/index.ts';
export type IntakePort=Readonly<{commit(review:UploadReview,bytes:Uint8Array):Promise<unknown>}>;
const maxBytes=1_048_576;
function exact(raw:unknown,keys:readonly string[]):Record<string,unknown>{
 if(!raw||typeof raw!=='object'||Array.isArray(raw))throw new Error('Invalid upload result');const p=Object.getPrototypeOf(raw),d=Object.getOwnPropertyDescriptors(raw);
 if((p!==Object.prototype&&p!==null)||Reflect.ownKeys(d).length!==keys.length||keys.some(k=>!Object.hasOwn(d,k)||!Object.hasOwn(d[k],'value')||!d[k].enumerable))throw new Error('Invalid upload result');return Object.fromEntries(keys.map(k=>[k,d[k].value]));
}
export function parseUploadResult(raw:unknown,review:UploadReview):UploadResult{
 if(!raw||typeof raw!=='object')throw new Error('Invalid upload result');const d=Object.getOwnPropertyDescriptor(raw,'status');if(!d||!Object.hasOwn(d,'value')||!d.enumerable)throw new Error('Invalid upload result');const status=d.value;
 if(status==='unknown'||status==='invalid'||status==='rejected'){exact(raw,['status']);return Object.freeze({status});}
 if(status!=='ready')throw new Error('Invalid upload result');const o=exact(raw,['status','length','digest','contentType']);
 if(o.length!==review.length||o.digest!==review.digest||o.contentType!==review.contentType)throw new Error('Mismatched reviewed upload');
 return Object.freeze({status,length:review.length,digest:review.digest,contentType:review.contentType});
}
type Prepared=Readonly<{name:string;review:UploadReview;bytes:Uint8Array}>;
let sequence=0;
export function mountSelectedFileIntake(container:HTMLElement,port:IntakePort){
 const d=container.ownerDocument,root=d.createElement('section'),prefix='nimmee-file-intake-'+ ++sequence;root.className='file-intake';root.setAttribute('aria-label','Selected file intake');
 const title=d.createElement('h1');title.textContent='Add a private local file';const intro=d.createElement('p');intro.textContent='Choose one text or JSON file up to 1 MiB. Review its exact media type, length and SHA-256 before storing. This does not attach it to a message or send it.';
 const file=d.createElement('input'),fileLabel=d.createElement('label');file.type='file';file.id=prefix+'-file';file.multiple=false;file.accept='.txt,.json,text/plain,application/json';fileLabel.htmlFor=file.id;fileLabel.textContent='Select one file';
 const type=d.createElement('select'),typeLabel=d.createElement('label');type.id=prefix+'-type';typeLabel.htmlFor=type.id;typeLabel.textContent='Content type';
 for(const [value,label] of [['','Choose content type'],['text/plain','Plain text'],['application/json','JSON']]){const option=d.createElement('option');option.value=value;option.textContent=label;type.append(option);}
 const review=d.createElement('button'),commit=d.createElement('button'),retry=d.createElement('button'),discard=d.createElement('button');for(const b of [review,commit,retry,discard])b.type='button';
 review.textContent='Review selected file';commit.textContent='Store reviewed file';retry.textContent='Retry same reviewed upload';discard.textContent='Cancel selection';
 const status=d.createElement('output');status.setAttribute('role','status');status.setAttribute('aria-live','polite');
 const info=d.createElement('dl');info.setAttribute('aria-label','Reviewed file metadata');info.hidden=true;
 const receipt=d.createElement('dl');receipt.setAttribute('aria-label','Stored file metadata');receipt.hidden=true;
 root.append(title,intro,fileLabel,file,typeLabel,type,review,status,info,commit,retry,discard,receipt);container.append(root);
 let prepared:Prepared|null=null,unknown=false,busy=false,available=true,disposed=false,generation=0;
 const chosen=()=>file.files?.length===1?file.files[0]:undefined;
 const contentType=():UploadReview['contentType']|undefined=>type.value==='text/plain'||type.value==='application/json'?type.value:undefined;
 function controls(){
  file.disabled=type.disabled=!available||busy||unknown;review.disabled=!available||busy||unknown||!!prepared||!chosen()||!contentType();
  commit.disabled=!available||busy||unknown||!prepared;retry.disabled=!available||busy||!unknown||!prepared;retry.hidden=!unknown;
  discard.disabled=!available||busy||!prepared&&!chosen()&&!type.value;discard.textContent=unknown?'Discard recovery buffer':'Cancel selection';root.setAttribute('aria-busy',String(busy));
 }
 function item(dl:HTMLDListElement,name:string,value:string){const dt=d.createElement('dt'),dd=d.createElement('dd');dt.textContent=name;dd.textContent=value;dd.dir='auto';dl.append(dt,dd);}
 function showReviewed(p:Prepared){info.replaceChildren();item(info,'Selected file',p.name);item(info,'Content type',p.review.contentType);item(info,'Length (bytes)',String(p.review.length));item(info,'SHA-256',p.review.digest);info.hidden=false;}
 function reset(message:string){prepared=null;unknown=false;busy=false;file.value='';type.value='';info.replaceChildren();info.hidden=true;receipt.replaceChildren();receipt.hidden=true;status.textContent=message;controls();}
 function changed(){if(disposed||busy||unknown||!available)return;generation++;prepared=null;info.replaceChildren();info.hidden=true;receipt.replaceChildren();receipt.hidden=true;status.textContent=chosen()?'File selected. Choose the content type and review it.':'Choose one file and its content type.';controls();}
 async function prepare(){
  const f=chosen(),kind=contentType();if(disposed||busy||unknown||!available||prepared||!f||!kind)return false;
  if(!Number.isSafeInteger(f.size)||f.size<0||f.size>maxBytes){status.textContent='File exceeds the supported 1 MiB limit.';controls();return false;}
  const ticket=++generation;busy=true;status.textContent='Checking selected file bytes.';controls();
  try{
   const buffer=await f.arrayBuffer();if(buffer.byteLength!==f.size)throw new Error('Selected file changed');
   const crypto=d.defaultView!.crypto,digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',buffer)),n=>n.toString(16).padStart(2,'0')).join(''),requestKey=crypto.randomUUID();
   if(disposed||generation!==ticket||!available)return false;if(chosen()!==f||contentType()!==kind)throw new Error('Selected file changed');
   const r:UploadReview=Object.freeze({requestKey,length:buffer.byteLength,digest,contentType:kind});prepared=Object.freeze({name:f.name,review:r,bytes:new Uint8Array(buffer)});busy=false;
   showReviewed(prepared);status.textContent='Exact file review ready. Store only if these details are correct.';controls();return true;
  }catch{if(!disposed&&generation===ticket)reset('Selected file unavailable. Choose and review it again.');return false;}
 }
 function uncertain(){unknown=true;busy=false;status.textContent='Upload outcome unknown. Retry only the same reviewed bytes, or discard the recovery buffer. Discarding does not undo storage.';controls();}
 async function store(repeat:boolean){
  if(disposed||busy||!available||!prepared||unknown!==repeat)return false;const p=prepared,ticket=++generation;busy=true;status.textContent=repeat?'Repeating the exact reviewed upload.':'Storing the exact reviewed file.';controls();
  try{
   const raw=await port.commit(p.review,new Uint8Array(p.bytes));if(disposed||generation!==ticket||!available)return false;
   const result=parseUploadResult(raw,p.review);
   if(result.status==='ready'){
    reset('Artifact ready in the private local store.');item(receipt,'Content type',result.contentType);item(receipt,'Length (bytes)',String(result.length));item(receipt,'SHA-256',result.digest);receipt.hidden=false;return true;
   }
   if(result.status==='unknown'){uncertain();return false;}
   reset(result.status==='rejected'?'Native content policy rejected the upload. Nothing is available to read.':'Selected bytes did not match the review. Choose the file again.');return false;
  }catch{if(!disposed&&generation===ticket&&available)uncertain();return false;}
 }
 file.addEventListener('change',changed);type.addEventListener('change',changed);review.addEventListener('click',()=>{void prepare();});commit.addEventListener('click',()=>{void store(false);});retry.addEventListener('click',()=>{void store(true);});
 discard.addEventListener('click',()=>{if(disposed||busy||!available)return;generation++;reset(unknown?'Recovery buffer discarded. A prior upload may exist; storage was not changed.':'Selection cancelled. No upload requested.');});
 reset('Choose one file and its content type.');return {disconnect(){available=false;generation++;reset('Local intake unavailable. An in-flight outcome may remain unknown.');},dispose(){available=false;disposed=true;generation++;reset('');root.remove();}};
}
