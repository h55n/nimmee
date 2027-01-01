import {mountRoutineMissedPreview} from './view.ts';
const sampleUtc='2027-01-01T00:10:00.000Z',currentNextDue='2027-01-01T00:00:00.000Z',illustrativeNextDue='2027-01-01T00:11:00.000Z';
const binding={workspaceId:'synthetic-workspace',subjectId:'synthetic-owner',schedulerRef:'synthetic-scheduler',routineId:'synthetic-due',expectedRevision:3,authorizationRevision:2,policyRevision:4};
const common={hypothetical:true,revision:3,sampleUtc,timeZone:'Asia/Kolkata',missed:{kind:'catch-up',graceSeconds:300,limit:2}};
const due={...common,kind:'due',currentNextDue,illustrativeNextDue,candidateSlots:[{dueAt:'2027-01-01T00:09:00.000Z',classification:'late'},{dueAt:sampleUtc,classification:'on-time'}],skippedRange:{firstDueAt:currentNextDue,throughAt:'2027-01-01T00:08:59.999Z'}};
const quiet=(kind:'paused'|'exhausted'|'future')=>({...common,kind,currentNextDue:kind==='future'?illustrativeNextDue:null,illustrativeNextDue:kind==='future'?illustrativeNextDue:null,candidateSlots:[],skippedRange:null});
const v=mountRoutineMissedPreview(document.getElementById('host')!);let retire=()=>{},reads=0;const releases:Array<()=>void>=[];
function select(kind:'due'|'paused'|'exhausted'|'future'|'deferred'|'malformed'|'reentrant'|'foreign'){
 const selected={binding:{...binding,routineId:'synthetic-'+kind},sampleUtc};
 retire=v.activate(selected,()=>{reads++;const envelope=(preview:unknown)=>({selection:selected,preview});
  if(kind==='deferred')return new Promise(resolve=>releases.push(()=>resolve(envelope(due))));
  if(kind==='malformed')return envelope({...due,revision:4});
  if(kind==='foreign')return {selection:{binding:{...selected.binding,routineId:'other'},sampleUtc},preview:due};
  if(kind==='reentrant')return envelope(new Proxy(due,{getOwnPropertyDescriptor(target,key){if(key==='revision')select('paused');return Reflect.getOwnPropertyDescriptor(target,key);}}));
  return envelope(kind==='due'?due:quiet(kind));
 });
}
const controls=document.getElementById('fixture')!;
for(const [kind,label] of [['due','Due example'],['paused','Paused example'],['exhausted','Exhausted example'],['future','Future example'],['deferred','Deferred example'],['malformed','Malformed example'],['reentrant','Reentrant example'],['foreign','Foreign example']] as const){const button=document.createElement('button');button.textContent=label;button.type='button';button.onclick=()=>select(kind);controls.append(button);}
const revoke=document.createElement('button');revoke.textContent='Retire selected example';revoke.type='button';revoke.onclick=()=>retire();controls.append(revoke);
Object.assign(window,{fixture:{select,reads:()=>reads,releases:()=>releases.length,resolve:()=>releases.shift()?.(),connection:v.connection,revoke:()=>retire()}});select('due');
