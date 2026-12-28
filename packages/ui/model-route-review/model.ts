export const unavailableReasons=['invalid','stale','missing_route','binding_changed','unavailable','privacy','location','features','quota','price','cost','measurement','quality','latency','no_eligible_route','observation-changed','observation-unavailable'] as const;
export type UnavailableReason=typeof unavailableReasons[number];
export type SelectionReason='primary'|'explicit_fallback'|'ranked';
export type RouteMode='Economy'|'Balanced'|'Intelligence';
export type RouteReview={kind:'denied'}|{kind:'unavailable';reason:UnavailableReason}|{kind:'selected';provider:string;model:string;mode:RouteMode;pinned:boolean;reason:SelectionReason;maximumMicroUsd:number;p95Ms:number;quality:number};
function record(value:unknown,keys:readonly string[]):Record<string,unknown>|undefined{
  if(typeof value!=='object'||value===null||Array.isArray(value))return;
  const p=Object.getPrototypeOf(value);if(p!==Object.prototype&&p!==null)return;
  const own=Reflect.ownKeys(value);if(own.length!==keys.length||!keys.every(k=>own.includes(k)))return;
  const result:Record<string,unknown>=Object.create(null);
  for(const k of keys){const d=Object.getOwnPropertyDescriptor(value,k);if(!d||!d.enumerable||!Object.hasOwn(d,'value'))return;result[k]=d.value;}
  return result;
}
const id=(v:unknown):v is string=>typeof v==='string'&&v.length>0&&v.length<=96&&/^[A-Za-z0-9]/.test(v)&&!/[^A-Za-z0-9_.:-]/.test(v);
const amount=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0;
export function decodeRouteReview(value:unknown):RouteReview|undefined{
  try{
    const denied=record(value,['kind']);if(denied?.kind==='denied')return {kind:'denied'};
    const unavailable=record(value,['kind','reason']);
    if(unavailable?.kind==='unavailable'&&typeof unavailable.reason==='string'){
      const reason=unavailableReasons.find(r=>r===unavailable.reason);return reason?{kind:'unavailable',reason}:undefined;
    }
    const r=record(value,['kind','provider','model','mode','pinned','reason','maximumMicroUsd','p95Ms','quality']);
    if(!r||r.kind!=='selected'||!id(r.provider)||!id(r.model)||(r.mode!=='Economy'&&r.mode!=='Balanced'&&r.mode!=='Intelligence')||typeof r.pinned!=='boolean'||(r.reason!=='primary'&&r.reason!=='explicit_fallback'&&r.reason!=='ranked')||(r.pinned&&r.reason!=='primary')||!amount(r.maximumMicroUsd)||!amount(r.p95Ms)||r.p95Ms===0||!amount(r.quality)||r.quality>1000)return;
    return {kind:'selected',provider:r.provider,model:r.model,mode:r.mode,pinned:r.pinned,reason:r.reason,maximumMicroUsd:r.maximumMicroUsd,p95Ms:r.p95Ms,quality:r.quality};
  }catch{return;}
}
export function quotedUsd(microUsd:number):string{
  if(!amount(microUsd))throw new Error('Invalid quoted amount.');
  const units=BigInt(microUsd);return `USD ${units/1000000n}.${(units%1000000n).toString().padStart(6,'0')}`;
}
