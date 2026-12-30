import type {UploadReview,UploadResult} from '../selected-file-intake/index.ts';
export const MAX_UPLOAD=1048576,MAX_WORKBOOK=8192,MAX_RESPONSE=65536;
const bad=():never=>{throw Error('Invalid workflow data');};
function fields(raw:unknown,keys:readonly string[]):Record<string,unknown>{
 if(!raw||typeof raw!=='object'||Array.isArray(raw))return bad();
 const p=Object.getPrototypeOf(raw),d=Object.getOwnPropertyDescriptors(raw);
 if((p!==Object.prototype&&p!==null)||Reflect.ownKeys(d).length!==keys.length||keys.some(k=>!Object.hasOwn(d,k)||!Object.hasOwn(d[k],'value')||!d[k].enumerable))return bad();
 return Object.fromEntries(keys.map(k=>[k,d[k].value]));
}
export function reviewOf(raw:unknown):UploadReview{
 const r=fields(raw,['requestKey','length','digest','contentType']);
 if(typeof r.requestKey!=='string'||!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u.test(r.requestKey)||typeof r.length!=='number'||!Number.isSafeInteger(r.length)||r.length<0||r.length>MAX_UPLOAD||typeof r.digest!=='string'||!/^[a-f0-9]{64}$/u.test(r.digest)||(r.contentType!=='application/json'&&r.contentType!=='text/plain'))return bad();
 return Object.freeze({requestKey:r.requestKey,length:r.length,digest:r.digest,contentType:r.contentType});
}
const marker=(raw:unknown)=>typeof raw==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u.test(raw)?raw:bad();
const key=(raw:unknown)=>typeof raw==='string'&&/^[a-f0-9]{64}$/u.test(raw)?raw:bad();
export function observationOf(raw:unknown){const r=fields(raw,['observation']);return marker(r.observation);}
export function selectionOf(raw:unknown){const r=fields(raw,['selectionKey']);return key(r.selectionKey);}
export function openedOf(raw:unknown){return Object.freeze({selectionKey:selectionOf(raw)});}
export type Observed=Readonly<{result:UploadResult;observation:string|null}>;
export function observedOf(raw:unknown,review:UploadReview):Observed{
 const r=fields(raw,['result','observation']);
 if(!r.result||typeof r.result!=='object')return bad();
 const d=Object.getOwnPropertyDescriptor(r.result,'status');if(!d||!Object.hasOwn(d,'value'))return bad();
 if(d.value==='ready'){
  const v=fields(r.result,['status','length','digest','contentType']);
  if(v.length!==review.length||v.digest!==review.digest||v.contentType!==review.contentType)return bad();
  return Object.freeze({result:Object.freeze({status:'ready',length:review.length,digest:review.digest,contentType:review.contentType}),observation:marker(r.observation)});
 }
 if(d.value!=='invalid'&&d.value!=='rejected'&&d.value!=='unknown')return bad();
 fields(r.result,['status']);if(r.observation!==null)return bad();
 return Object.freeze({result:Object.freeze({status:d.value}),observation:null});
}
export function sameReview(a:UploadReview,b:UploadReview){return a.requestKey===b.requestKey&&a.length===b.length&&a.digest===b.digest&&a.contentType===b.contentType;}
export const unknown:Observed=Object.freeze({result:Object.freeze({status:'unknown'}),observation:null});

export function workbookOf(raw:unknown,expectedKey:string){
 const r=fields(raw,['selectionKey','source']),selected=key(r.selectionKey);
 if(selected!==key(expectedKey)||typeof r.source!=='string'||!r.source.length||r.source.length>MAX_WORKBOOK||new TextEncoder().encode(r.source).byteLength>MAX_WORKBOOK)return bad();
 return Object.freeze({selectionKey:selected,source:r.source});
}
