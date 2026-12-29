import {types} from "node:util";
import {RoutineScheduler} from "../routine-scheduler/index.ts";
import {checkedInstant,instantText,nextSlot,onTimeMs,planDue,reviewedSchedule} from "../routine-scheduler/policy.ts";
import type {Authority} from "../routine-scheduler/index.ts";
import type {MissedPolicy,Schedule} from "../routine-scheduler/policy.ts";

export type RoutinePreviewBinding=Readonly<{
  workspaceId:string;subjectId:string;schedulerRef:string;routineId:string;expectedRevision:number;
  authorizationRevision:number;policyRevision:number;
}>;
type Phase="before-read"|"before-fresh-read"|"before-disclosure";
export type RoutinePreviewRequest=Readonly<{binding:RoutinePreviewBinding;scheduler:RoutineScheduler;sampleUtc:string;phase:Phase}>;
export type CurrentRoutinePreviewAuthority=Readonly<{binding:RoutinePreviewBinding;scheduler:RoutineScheduler;sampleUtc:string;allowed:boolean}>;
export type RoutinePreviewResolver=(request:RoutinePreviewRequest)=>CurrentRoutinePreviewAuthority|null;
type CandidateSlot=Readonly<{dueAt:string;classification:"on-time"|"late"}>;
type SkippedRange=Readonly<{firstDueAt:string;throughAt:string}>;
type Common=Readonly<{hypothetical:true;sampleUtc:string;revision:number;timeZone:string;missed:Readonly<MissedPolicy>}>;
type Idle=Readonly<{candidateSlots:readonly [];skippedRange:null}>;
export type RoutineMissedPreview=Readonly<Common&(
  |(Idle&{kind:"paused"|"exhausted";currentNextDue:null;illustrativeNextDue:null})
  |(Idle&{kind:"future";currentNextDue:string;illustrativeNextDue:string})
  |{kind:"due";currentNextDue:string;illustrativeNextDue:string|null;candidateSlots:readonly CandidateSlot[];skippedRange:SkippedRange|null}
)>;
type Saved=Readonly<{id:string;revision:number;enabled:boolean;nextDue:string|null;schedule:Schedule;signature:string}>;

export class RoutinePreviewUnavailable extends Error{
  readonly code="unavailable" as const;
  constructor(){super("Routine preview unavailable");this.name="RoutinePreviewUnavailable";}
}
function need(ok:unknown):asserts ok{if(!ok)throw new RoutinePreviewUnavailable();}
function exact(raw:unknown,keys:readonly string[]):Record<string,unknown>{
  need(raw!==null&&typeof raw==="object"&&!types.isProxy(raw)&&!Array.isArray(raw));
  const prototype=Object.getPrototypeOf(raw);need(prototype===Object.prototype||prototype===null);
  const supplied=Reflect.ownKeys(raw);need(supplied.length===keys.length&&keys.every(k=>supplied.includes(k)));
  const result:Record<string,unknown>=Object.create(null);
  for(const key of keys){
    const descriptor=Object.getOwnPropertyDescriptor(raw,key);
    need(descriptor&&descriptor.enumerable===true&&Object.hasOwn(descriptor,"value"));result[key]=descriptor.value;
  }
  return result;
}
function ident(raw:unknown):string{
  need(typeof raw==="string"&&raw.length>=1&&raw.length<=512&&/^[^\u0000-\u001f\u007f\uD800-\uDFFF]+(?![\s\S])/u.test(raw)&&Array.from(raw).length<=256);return raw;
}
function integer(raw:unknown,min:number):number{need(typeof raw==="number"&&Number.isSafeInteger(raw)&&raw>=min);return raw;}
function utc(raw:unknown):string{
  need(typeof raw==="string"&&raw.length===24&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(raw)&&instantText(checkedInstant(Date.parse(raw)))===raw);
  return raw;
}
function variant(raw:unknown):unknown{
  need(raw!==null&&typeof raw==="object"&&!types.isProxy(raw)&&!Array.isArray(raw));
  const d=Object.getOwnPropertyDescriptor(raw,"kind");need(d&&d.enumerable===true&&Object.hasOwn(d,"value"));return d.value;
}
function ruleOf(raw:unknown):Record<string,unknown>{
  switch(variant(raw)){
    case "once":return exact(raw,["kind","date","time"]);
    case "interval":return exact(raw,["kind","anchorUtc","everySeconds"]);
    case "weekly":return exact(raw,["kind","isoWeekday","time"]);
    case "monthly":return exact(raw,["kind","day","time"]);
    case "last-day":return exact(raw,["kind","time"]);
    case "annual":return exact(raw,["kind","month","day","time"]);
    default:throw new RoutinePreviewUnavailable();
  }
}
function missedOf(raw:unknown):Record<string,unknown>{
  switch(variant(raw)){
    case "skip":return exact(raw,["kind"]);
    case "latest":return exact(raw,["kind","graceSeconds"]);
    case "catch-up":return exact(raw,["kind","graceSeconds","limit"]);
    default:throw new RoutinePreviewUnavailable();
  }
}
const bindingKeys=["workspaceId","subjectId","schedulerRef","routineId","expectedRevision","authorizationRevision","policyRevision"] as const;
function bindingOf(raw:unknown):RoutinePreviewBinding{
  const v=exact(raw,bindingKeys);
  return Object.freeze({workspaceId:ident(v.workspaceId),subjectId:ident(v.subjectId),schedulerRef:ident(v.schedulerRef),routineId:ident(v.routineId),
    expectedRevision:integer(v.expectedRevision,1),authorizationRevision:integer(v.authorizationRevision,0),policyRevision:integer(v.policyRevision,0)});
}
function sameBinding(a:RoutinePreviewBinding,b:RoutinePreviewBinding):boolean{return bindingKeys.every(k=>a[k]===b[k]);}
function savedOf(raw:unknown,binding:RoutinePreviewBinding,sample:number):Saved{
  const v=exact(raw,["id","revision","enabled","nextDue","schedule"]);
  need(v.id===binding.routineId&&v.revision===binding.expectedRevision&&typeof v.enabled==="boolean");
  const nextDue=v.nextDue===null?null:utc(v.nextDue),s=exact(v.schedule,["rule","timeZone","missed"]);
  need(typeof s.timeZone==="string"&&(v.enabled||nextDue===null));
  const {schedule}=reviewedSchedule(ruleOf(s.rule),s.timeZone,missedOf(s.missed),sample);
  need(schedule.timeZone===s.timeZone);
  if(nextDue!==null){const firstDue=Date.parse(nextDue);need(firstDue>0&&nextSlot(schedule,firstDue-1)===firstDue);}
  return {id:binding.routineId,revision:binding.expectedRevision,enabled:v.enabled,nextDue,schedule,signature:JSON.stringify(schedule)};
}
const empty=Object.freeze([] as const);
function calculate(saved:Saved,sampleUtc:string,sample:number):RoutineMissedPreview{
  const common:Common=Object.freeze({hypothetical:true,sampleUtc,revision:saved.revision,timeZone:saved.schedule.timeZone,missed:Object.freeze({...saved.schedule.missed})});
  if(!saved.enabled||saved.nextDue===null)return Object.freeze({...common,kind:saved.enabled?"exhausted":"paused",currentNextDue:null,
    illustrativeNextDue:null,candidateSlots:empty,skippedRange:null});
  const first=Date.parse(saved.nextDue);
  if(first>sample)return Object.freeze({...common,kind:"future",currentNextDue:saved.nextDue,illustrativeNextDue:saved.nextDue,candidateSlots:empty,skippedRange:null});
  const plan=planDue(saved.schedule,first,sample),limit=saved.schedule.missed.kind==="catch-up"?saved.schedule.missed.limit:1;
  need(Array.isArray(plan.slots)&&plan.slots.length<=limit&&plan.slots.length<=16);
  let prior=first-1;
  const candidateSlots=Object.freeze(plan.slots.map(slot=>{
    checkedInstant(slot);need(slot>=first&&slot<=sample&&slot>prior);prior=slot;
    return Object.freeze({dueAt:instantText(slot),classification:sample-slot<=onTimeMs?"on-time" as const:"late" as const});
  }));
  const through=plan.slots.length?plan.slots[0]-1:sample;
  need(through>=first?plan.skipped!==null&&plan.skipped.from===first&&plan.skipped.through===through:plan.skipped===null);
  const skippedRange=plan.skipped?Object.freeze({firstDueAt:instantText(checkedInstant(plan.skipped.from)),throughAt:instantText(checkedInstant(plan.skipped.through))}):null;
  if(plan.next!==null){checkedInstant(plan.next);need(plan.next>sample);}
  return Object.freeze({...common,kind:"due",currentNextDue:saved.nextDue,illustrativeNextDue:plan.next===null?null:instantText(plan.next),candidateSlots,skippedRange});
}

export function previewSavedRoutineMissedRuns(scheduler:RoutineScheduler,rawBinding:RoutinePreviewBinding,rawSampleUtc:string,authorize:RoutinePreviewResolver):RoutineMissedPreview{
  try{
    need(scheduler!==null&&typeof scheduler==="object"&&!types.isProxy(scheduler)&&Object.getPrototypeOf(scheduler)===RoutineScheduler.prototype&&typeof authorize==="function"&&!types.isProxy(authorize));
    const binding=bindingOf(rawBinding),sampleUtc=utc(rawSampleUtc),sample=Date.parse(sampleUtc);
    const owner:Authority=Object.freeze({workspaceId:binding.workspaceId,subjectId:binding.subjectId,revision:binding.authorizationRevision,role:"owner"});
    function fence(phase:Phase):void{
      const proof=exact(authorize(Object.freeze({binding,scheduler,sampleUtc,phase})),["binding","scheduler","sampleUtc","allowed"]);
      need(proof.allowed===true&&proof.scheduler===scheduler&&proof.sampleUtc===sampleUtc&&sameBinding(binding,bindingOf(proof.binding)));
    }
    function read():Saved{return savedOf(RoutineScheduler.prototype.get.call(scheduler,owner,binding.routineId),binding,sample);}
    fence("before-read");const initial=read(),preview=calculate(initial,sampleUtc,sample);
    fence("before-fresh-read");const current=read();
    need(current.id===initial.id&&current.revision===initial.revision&&current.enabled===initial.enabled&&current.nextDue===initial.nextDue&&current.signature===initial.signature);
    fence("before-disclosure");return preview;
  }catch{throw new RoutinePreviewUnavailable();}
}
