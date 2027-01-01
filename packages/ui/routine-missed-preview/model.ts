import type {RoutineMissedPreview,RoutinePreviewBinding} from '../../../apps/local/routine-missed-preview/index.ts';
export type Selection=Readonly<{binding:RoutinePreviewBinding;sampleUtc:string}>;
type Policy=RoutineMissedPreview['missed'];
const bindingKeys=['workspaceId','subjectId','schedulerRef','routineId','expectedRevision','authorizationRevision','policyRevision'] as const;
const invalid=()=>{throw new Error('Unavailable preview');};
function record(raw:unknown,keys:readonly string[]):Record<string,unknown>{
 if(raw===null||typeof raw!=='object'||Array.isArray(raw))return invalid();
 const proto=Object.getPrototypeOf(raw);if(proto!==Object.prototype&&proto!==null)return invalid();
 const all=Reflect.ownKeys(raw);if(all.length!==keys.length||!keys.every(k=>all.includes(k)))return invalid();
 const result:Record<string,unknown>=Object.create(null);
 for(const k of keys){const d=Object.getOwnPropertyDescriptor(raw,k);if(!d||!d.enumerable||!Object.hasOwn(d,'value'))return invalid();result[k]=d.value;}
 return result;
}
function utc(v:unknown):string{
 if(typeof v!=='string'||v.length!==24||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(v))return invalid();
 const n=Date.parse(v);if(!Number.isFinite(n)||n<0||new Date(n).toISOString()!==v)return invalid();return v;
}
function int(v:unknown,min:number,max=Number.MAX_SAFE_INTEGER):number{if(typeof v!=='number'||!Number.isSafeInteger(v)||v<min||v>max)return invalid();return v;}
function ident(v:unknown):string{if(typeof v!=='string'||v.length<1||v.length>512||!/^[^\u0000-\u001f\u007f\uD800-\uDFFF]+(?![\s\S])/u.test(v)||Array.from(v).length>256)return invalid();return v;}
function field(raw:unknown,k:string):unknown{if(!raw||typeof raw!=='object')return invalid();const d=Object.getOwnPropertyDescriptor(raw,k);if(!d||!d.enumerable||!Object.hasOwn(d,'value'))return invalid();return d.value;}
function missed(raw:unknown):Policy{
 const kind=field(raw,'kind');
 if(kind==='skip'){if(record(raw,['kind']).kind!==kind)return invalid();return Object.freeze({kind});}
 if(kind==='latest'){const v=record(raw,['kind','graceSeconds']);if(v.kind!==kind)return invalid();return Object.freeze({kind,graceSeconds:int(v.graceSeconds,30,604800)});}
 if(kind==='catch-up'){const v=record(raw,['kind','graceSeconds','limit']);if(v.kind!==kind)return invalid();return Object.freeze({kind,graceSeconds:int(v.graceSeconds,30,604800),limit:int(v.limit,1,16)});}
 return invalid();
}
function slots(raw:unknown):readonly unknown[]{
 if(!Array.isArray(raw))return invalid();const length=Object.getOwnPropertyDescriptor(raw,'length');if(!length||!Object.hasOwn(length,'value'))return invalid();
 const n=int(length.value,0,16),keys=Reflect.ownKeys(raw);if(keys.length!==n+1)return invalid();const out:unknown[]=[];
 for(let i=0;i<n;i++)out.push(field(raw,String(i)));return out;
}
export function selectionOf(raw:unknown):Selection|null{
 try{const v=record(raw,['binding','sampleUtc']),b=record(v.binding,bindingKeys);return Object.freeze({sampleUtc:utc(v.sampleUtc),binding:Object.freeze({workspaceId:ident(b.workspaceId),subjectId:ident(b.subjectId),schedulerRef:ident(b.schedulerRef),routineId:ident(b.routineId),expectedRevision:int(b.expectedRevision,1),authorizationRevision:int(b.authorizationRevision,0),policyRevision:int(b.policyRevision,0)})});}catch{return null;}
}
export function decodePreview(raw:unknown,selected:Selection):RoutineMissedPreview|null{
 try{
  const envelope=record(raw,['selection','preview']),observed=selectionOf(envelope.selection);
  if(!observed||observed.sampleUtc!==selected.sampleUtc||!bindingKeys.every(k=>observed.binding[k]===selected.binding[k]))return null;
  const v=record(envelope.preview,['hypothetical','sampleUtc','revision','timeZone','missed','kind','currentNextDue','illustrativeNextDue','candidateSlots','skippedRange']);
  const sampleUtc=utc(v.sampleUtc),revision=int(v.revision,1),p=missed(v.missed),timeZone=v.timeZone;
  if(v.hypothetical!==true||sampleUtc!==selected.sampleUtc||revision!==selected.binding.expectedRevision||typeof timeZone!=='string'||timeZone.length>100||!timeZone.length||!/^[A-Za-z0-9_+/-]+$/.test(timeZone)||/^[+-]/.test(timeZone))return null;
  new Intl.DateTimeFormat('en',{timeZone});
  const common={hypothetical:true as const,sampleUtc,revision,timeZone,missed:p};
  const items=slots(v.candidateSlots),kind=v.kind;
  if(kind==='paused'||kind==='exhausted'){
   if(items.length||v.skippedRange!==null||v.currentNextDue!==null||v.illustrativeNextDue!==null)return null;
   return Object.freeze({...common,kind,currentNextDue:null,illustrativeNextDue:null,candidateSlots:Object.freeze([] as const),skippedRange:null});
  }
  const currentNextDue=utc(v.currentNextDue),sample=Date.parse(sampleUtc),first=Date.parse(currentNextDue);
  if(kind==='future'){
   if(items.length||v.skippedRange!==null||v.illustrativeNextDue!==currentNextDue||first<=sample)return null;
   return Object.freeze({...common,kind,currentNextDue,illustrativeNextDue:currentNextDue,candidateSlots:Object.freeze([] as const),skippedRange:null});
  }
  if(kind!=='due'||first<=0||first>sample||items.length>(p.kind==='catch-up'?p.limit:1))return null;
  const illustrativeNextDue=v.illustrativeNextDue===null?null:utc(v.illustrativeNextDue);
  if(illustrativeNextDue!==null&&Date.parse(illustrativeNextDue)<=sample)return null;
  const grace=(p.kind==='skip'?30:p.graceSeconds)*1000;if(!items.length&&sample-first<=grace)return null;let prior=first-1;
  const candidateSlots=Object.freeze(items.map(i=>{const x=record(i,['dueAt','classification']),dueAt=utc(x.dueAt),due=Date.parse(dueAt);const classification=sample-due<=30000?'on-time' as const:'late' as const;
   if(due<first||due>sample||due<=prior||sample-due>grace||classification!==x.classification)return invalid();prior=due;return Object.freeze({dueAt,classification});}));
  if(p.kind==='catch-up'&&sample-first<=grace&&candidateSlots.length<p.limit&&candidateSlots[0]?.dueAt!==currentNextDue)return null;
  const through=candidateSlots.length?Date.parse(candidateSlots[0]!.dueAt)-1:sample;
  let skippedRange:Readonly<{firstDueAt:string;throughAt:string}>|null=null;
  if(through>=first){const r=record(v.skippedRange,['firstDueAt','throughAt']);if(r.firstDueAt!==currentNextDue||utc(r.throughAt)!==new Date(through).toISOString())return null;skippedRange=Object.freeze({firstDueAt:currentNextDue,throughAt:utc(r.throughAt)});}else if(v.skippedRange!==null)return null;
  return Object.freeze({...common,kind,currentNextDue,illustrativeNextDue,candidateSlots,skippedRange});
 }catch{return null;}
}
