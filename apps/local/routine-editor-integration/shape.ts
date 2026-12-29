import type {CalendarRule,CalendarPreview,Occurrence} from '../../../packages/core/src/calendar-occurrences.ts';
import type {MissedPolicy} from '../routine-scheduler/policy.ts';
export const BODY_LIMIT=4096;
export type Spec=Readonly<{rule:CalendarRule;timeZone:string;missed:MissedPolicy}>;
export type State=Readonly<{revision:number;enabled:boolean;nextDue:string|null;schedule:Spec}>;
export type Review=Readonly<{id:string;expectedRevision:number;enabled:boolean;spec:Spec;preview:CalendarPreview}>;
const bad=():never=>{throw new TypeError('Invalid routine fixture data');};
export function exact(value:unknown,keys:readonly string[]):Record<string,unknown>{
  if(!value||typeof value!=='object'||Array.isArray(value))return bad();const entries=Object.getOwnPropertyDescriptors(value);
  if(Object.getOwnPropertySymbols(value).length||Object.keys(entries).length!==keys.length||keys.some(k=>!Object.hasOwn(entries,k)||!Object.hasOwn(entries[k],'value')))return bad();
  return Object.fromEntries(keys.map(k=>[k,entries[k].value]));
}
export function integer(value:unknown,min:number,max=Number.MAX_SAFE_INTEGER):number{return typeof value==='number'&&Number.isSafeInteger(value)&&value>=min&&value<=max?value:bad();}
export function bool(value:unknown):boolean{return typeof value==='boolean'?value:bad();}
export function utc(value:unknown):string{if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u.test(value))return bad();const ms=Date.parse(value);return Number.isFinite(ms)&&ms>=0&&new Date(ms).toISOString()===value?value:bad();}
function date(value:unknown):string{if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/u.test(value))return bad();utc(value+'T00:00:00.000Z');return value;}
function time(value:unknown):string{return typeof value==='string'&&/^(?:[01]\d|2[0-3]):[0-5]\d$/u.test(value)?value:bad();}
function zone(value:unknown):string{return typeof value==='string'&&value.length<=100&&/^[A-Za-z_][A-Za-z0-9_.+-]*(?:\/[-A-Za-z0-9_.+]+)*$/u.test(value)?value:bad();}
function rule(value:unknown):CalendarRule{
  if(!value||typeof value!=='object')return bad();const kind=Object.getOwnPropertyDescriptor(value,'kind')?.value;let r;
  switch(kind){
    case 'once':r=exact(value,['kind','date','time']);return Object.freeze({kind,date:date(r.date),time:time(r.time)});
    case 'interval':r=exact(value,['kind','anchorUtc','everySeconds']);return Object.freeze({kind,anchorUtc:utc(r.anchorUtc),everySeconds:integer(r.everySeconds,1,253402300799)});
    case 'weekly':r=exact(value,['kind','isoWeekday','time']);return Object.freeze({kind,isoWeekday:integer(r.isoWeekday,1,7),time:time(r.time)});
    case 'monthly':r=exact(value,['kind','day','time']);return Object.freeze({kind,day:integer(r.day,1,31),time:time(r.time)});
    case 'last-day':r=exact(value,['kind','time']);return Object.freeze({kind,time:time(r.time)});
    case 'annual':r=exact(value,['kind','month','day','time']);return Object.freeze({kind,month:integer(r.month,1,12),day:integer(r.day,1,31),time:time(r.time)});
    default:return bad();
  }
}
function missed(value:unknown):MissedPolicy{
  if(!value||typeof value!=='object')return bad();const kind=Object.getOwnPropertyDescriptor(value,'kind')?.value;
  if(kind==='skip'){exact(value,['kind']);return Object.freeze({kind});}
  if(kind==='latest'){const r=exact(value,['kind','graceSeconds']);return Object.freeze({kind,graceSeconds:integer(r.graceSeconds,30,604800)});}
  if(kind==='catch-up'){const r=exact(value,['kind','graceSeconds','limit']);return Object.freeze({kind,graceSeconds:integer(r.graceSeconds,30,604800),limit:integer(r.limit,1,16)});}
  return bad();
}
export function parseSpec(value:unknown):Spec{const r=exact(value,['rule','timeZone','missed']);return Object.freeze({rule:rule(r.rule),timeZone:zone(r.timeZone),missed:missed(r.missed)});}
export function parseState(value:unknown):State{const r=exact(value,['revision','enabled','nextDue','schedule']),enabled=bool(r.enabled),nextDue=r.nextDue===null?null:utc(r.nextDue);if(!enabled&&nextDue!==null)return bad();return Object.freeze({revision:integer(r.revision,1),enabled,nextDue,schedule:parseSpec(r.schedule)});}
export function parsePreview(value:unknown):CalendarPreview{
  const p=exact(value,['timeZone','gaps','folds','occurrences']);if(p.gaps!=='skip'||p.folds!=='earlier'||!Array.isArray(p.occurrences)||p.occurrences.length>3)return bad();
  let previous='';const occurrences:Occurrence[]=Array.from(p.occurrences).map(value=>{const o=exact(value,['utc','local','offsetSeconds']),instant=utc(o.utc),offsetSeconds=integer(o.offsetSeconds,-86400,86400);if(instant<=previous||typeof o.local!=='string'||new Date(Date.parse(instant)+offsetSeconds*1000).toISOString().slice(0,-1)!==o.local)return bad();previous=instant;return Object.freeze({utc:instant,local:o.local,offsetSeconds});});
  return {timeZone:zone(p.timeZone),gaps:'skip',folds:'earlier',occurrences};
}
function id(value:unknown):string{return typeof value==='string'&&/^[0-9a-f-]{36}$/u.test(value)?value:bad();}
export function parseReview(value:unknown):Review{const r=exact(value,['id','expectedRevision','enabled','spec','preview']);return Object.freeze({id:id(r.id),expectedRevision:integer(r.expectedRevision,1),enabled:bool(r.enabled),spec:parseSpec(r.spec),preview:parsePreview(r.preview)});}
export function previewRequest(value:unknown){const r=exact(value,['expectedRevision','spec']);return {expectedRevision:integer(r.expectedRevision,1),spec:parseSpec(r.spec)};}
export function saveRequest(value:unknown){const r=exact(value,['expectedRevision','reviewId']);return {expectedRevision:integer(r.expectedRevision,1),reviewId:id(r.reviewId)};}
export function enabledRequest(value:unknown){const r=exact(value,['expectedRevision','enabled']);return {expectedRevision:integer(r.expectedRevision,1),enabled:bool(r.enabled)};}
