import { previewCalendar } from "../../core/src/calendar-occurrences.ts";
import type { CalendarRule, CalendarPreview, Occurrence } from "../../core/src/calendar-occurrences.ts";

export const kinds = ["once","interval","weekly","monthly","last-day","annual"] as const;
export type Kind = typeof kinds[number];
export type RuleDraft = Readonly<
  {kind:"once"; date:string; time:string} |
  {kind:"interval"; anchorUtc:string; everySeconds:string} |
  {kind:"weekly"; isoWeekday:string; time:string} |
  {kind:"monthly"; day:string; time:string} |
  {kind:"last-day"; time:string} |
  {kind:"annual"; month:string; day:string; time:string}
>;
export type Draft = Readonly<{ rule:RuleDraft; zone:string; afterUtc:string }>;
export type Result = Readonly<Omit<CalendarPreview,"occurrences"> & {occurrences:readonly Readonly<Occurrence>[]}>;
export type View = Readonly<{draft:Draft; status:"idle"|"invalid"|"ready"; result:Result|null; message:string}>;
const bound=(s:unknown,n:number):s is string=>typeof s==="string"&&s.length<=n&&!/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(s);
const validKind=(kind:unknown):kind is Kind=>kinds.some(k=>k===kind);
function blank(kind:Kind):RuleDraft{
  switch(kind){
    case "once":return Object.freeze({kind,date:"",time:""});
    case "interval":return Object.freeze({kind,anchorUtc:"",everySeconds:""});
    case "weekly":return Object.freeze({kind,isoWeekday:"",time:""});
    case "monthly":return Object.freeze({kind,day:"",time:""});
    case "last-day":return Object.freeze({kind,time:""});
    case "annual":return Object.freeze({kind,month:"",day:"",time:""});
  }
}
function edit(rule:RuleDraft,name:string,value:string):RuleDraft|null{
  if(name==="time"&&rule.kind!=="interval"&&bound(value,5)) return Object.freeze({...rule,time:value});
  if(rule.kind==="once"&&name==="date"&&bound(value,10))return Object.freeze({...rule,date:value});
  if(rule.kind==="interval"&&name==="anchorUtc"&&bound(value,24))return Object.freeze({...rule,anchorUtc:value});
  if(rule.kind==="interval"&&name==="everySeconds"&&bound(value,15))return Object.freeze({...rule,everySeconds:value});
  if(rule.kind==="weekly"&&name==="isoWeekday"&&bound(value,1))return Object.freeze({...rule,isoWeekday:value});
  if(rule.kind==="monthly"&&name==="day"&&bound(value,2))return Object.freeze({...rule,day:value});
  if(rule.kind==="annual"&&name==="month"&&bound(value,2))return Object.freeze({...rule,month:value});
  if(rule.kind==="annual"&&name==="day"&&bound(value,2))return Object.freeze({...rule,day:value});
  return null;
}
function integer(value:string):number|null{
  if(!/^\d{1,15}$/u.test(value))return null;
  const n=Number(value);return Number.isSafeInteger(n)?n:null;
}
function toRule(rule:RuleDraft):CalendarRule|null{
  switch(rule.kind){
    case "once":return {kind:rule.kind,date:rule.date,time:rule.time};
    case "interval":{const everySeconds=integer(rule.everySeconds);return everySeconds===null?null:{kind:rule.kind,anchorUtc:rule.anchorUtc,everySeconds};}
    case "weekly":{const isoWeekday=integer(rule.isoWeekday);return isoWeekday===null?null:{kind:rule.kind,isoWeekday,time:rule.time};}
    case "monthly":{const day=integer(rule.day);return day===null?null:{kind:rule.kind,day,time:rule.time};}
    case "last-day":return {kind:rule.kind,time:rule.time};
    case "annual":{const month=integer(rule.month),day=integer(rule.day);return month===null||day===null?null:{kind:rule.kind,month,day,time:rule.time};}
  }
}
export function offsetLabel(seconds:number){
  if(!Number.isInteger(seconds)||Math.abs(seconds)>24*3600)throw new RangeError("Invalid offset");
  const absolute=Math.abs(seconds),pad=(n:number)=>String(n).padStart(2,"0");
  const remainder=absolute%60;
  return "UTC"+(seconds<0?"-":"+")+pad(Math.floor(absolute/3600))+":"+pad(Math.floor(absolute/60)%60)+(remainder?":"+pad(remainder):"");
}
function copyRule(raw:RuleDraft):RuleDraft|null{
  if(!raw||!validKind(raw.kind))return null;
  let next=blank(raw.kind);
  for(const [key,value] of Object.entries(raw)){
    if(key==="kind")continue;
    if(typeof value!=="string")return null;
    const changed=edit(next,key,value);if(!changed)return null;next=changed;
  }
  if(Object.keys(raw).length!==Object.keys(next).length)return null;
  return next;
}
export function createCalendarPreview(initial?:Draft){
  const supplied=initial&&copyRule(initial.rule);
  let draft:Draft=initial&&supplied&&bound(initial.zone,100)&&bound(initial.afterUtc,24)
    ?Object.freeze({rule:supplied,zone:initial.zone,afterUtc:initial.afterUtc})
    :Object.freeze({rule:blank("once"),zone:"",afterUtc:""});
  let result:Result|null=null,status:View["status"]="idle",message="Enter a rule, time zone and exclusive UTC cursor. Preview does not schedule a run.";
  let disposed=false;
  const listeners=new Set<(v:View)=>void>();
  function view():View{return Object.freeze({draft,status,result,message});}
  function notify(){const v=view();for(const listener of listeners)listener(v);}
  function change(next:Draft){
    if(disposed)return false;
    if(JSON.stringify(next)===JSON.stringify(draft))return true;
    draft=Object.freeze(next);result=null;status="idle";message="Inputs changed. Preview the next runs again.";notify();return true;
  }
  function setKind(kind:Kind){return validKind(kind)&&change({...draft,rule:kind===draft.rule.kind?draft.rule:blank(kind)});}
  function setZone(zone:string){return bound(zone,100)&&change({...draft,zone});}
  function setCursor(afterUtc:string){return bound(afterUtc,24)&&change({...draft,afterUtc});}
  function setField(name:string,value:string){const rule=edit(draft.rule,name,value);return !!rule&&change({...draft,rule});}
  function calculate():Result|null{
    if(disposed)return null;
    result=null;
    const rule=toRule(draft.rule);
    if(!rule){status="invalid";message="Enter whole numbers in the recurrence fields.";notify();return null;}
    try{
      const preview=previewCalendar(rule,draft.zone,draft.afterUtc);
      result=Object.freeze({timeZone:preview.timeZone,gaps:preview.gaps,folds:preview.folds,
        occurrences:Object.freeze(preview.occurrences.map(o=>Object.freeze({...o})))});
      status="ready";message=result.occurrences.length
        ? result.occurrences.length+" future occurrence"+(result.occurrences.length===1?"":"s")+" in "+result.timeZone+"."
        : "No future occurrence in this rule after the supplied exclusive UTC cursor.";
    }catch{
      status="invalid";message="Check the named time zone, exact UTC cursor and explicit recurrence values.";
    }
    notify();return result;
  }
  return {view,setKind,setZone,setCursor,setField,calculate,
    subscribe(listener:(v:View)=>void){if(disposed)return()=>{};listeners.add(listener);listener(view());return()=>{listeners.delete(listener);};},
    dispose(){if(disposed)return;disposed=true;result=null;status="idle";draft=Object.freeze({rule:blank("once"),zone:"",afterUtc:""});listeners.clear();}
  };
}
