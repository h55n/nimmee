export type TaskScope=Readonly<{workspaceId:string;actorId:string;membershipRevision:string;policyRevision:string;taskId:string}>;
export type TaskSelection=Readonly<{show(input:unknown):boolean;unavailable():void}>;
export type TaskInspectionView=Readonly<{select(input:unknown):TaskSelection;clear():void}>;
const id=/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,95}(?![\s\S])/u;
const ordinal=/^(?:0|[1-9][0-9]{0,17})(?![\s\S])/u;
const utc=/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z(?![\s\S])/u;
const controls=/[\u0000-\u001f\u007f-\u009f\p{Bidi_Control}\p{Surrogate}]/u;
const statuses=['offered','accepted','blocked','completed'] as const;
const reasons=['waiting-input','missing-evidence','unavailable','other'] as const;
type State=(typeof statuses)[number];type Reason=(typeof reasons)[number];
type Row=Readonly<{revision:number;generation:number;state:State;recordedAt:string}>;
type Projection=Readonly<{label:string;dueAt:string;overdue:boolean;reason:Reason|null;current:Row;history:readonly Row[]|null}>;
const statusText:Record<State,string>={offered:'Offered',accepted:'Accepted',blocked:'Blocked',completed:'Completed'};
const reasonText:Record<Reason,string>={'waiting-input':'Waiting for input','missing-evidence':'Missing evidence',unavailable:'Unavailable',other:'Other recorded blocker'};
const keys=['workspaceId','actorId','membershipRevision','policyRevision','taskId'] as const;
function own(value:unknown,key:string):unknown{
 if(!value||typeof value!=='object'||Array.isArray(value))throw new TypeError('Invalid inspection data');
 const proto=Object.getPrototypeOf(value),d=Object.getOwnPropertyDescriptor(value,key);
 if((proto!==Object.prototype&&proto!==null)||!d||!('value' in d))throw new TypeError('Invalid inspection data');
 return d.value;
}
function requireValue(ok:unknown):asserts ok{if(!ok)throw new TypeError('Invalid inspection data');}
function identity(value:unknown,pattern:RegExp=id):string{requireValue(typeof value==='string'&&pattern.test(value));return value;}
function scope(value:unknown):TaskScope{
 requireValue(value!==null&&typeof value==='object'&&Reflect.ownKeys(value).length===keys.length&&keys.every(k=>Object.hasOwn(value,k)));
 const workspaceId=identity(own(value,'workspaceId')),actorId=identity(own(value,'actorId')),membershipRevision=identity(own(value,'membershipRevision'),ordinal),policyRevision=identity(own(value,'policyRevision'),ordinal),taskId=identity(own(value,'taskId'));
 return Object.freeze({workspaceId,actorId,membershipRevision,policyRevision,taskId});
}
function stamp(v:unknown):string{requireValue(typeof v==='string'&&utc.test(v));const ms=Date.parse(v);requireValue(Number.isFinite(ms)&&ms>=0&&new Date(ms).toISOString()===v);return v;}
function whole(v:unknown):number{requireValue(typeof v==='number'&&Number.isSafeInteger(v)&&v>=1);return v;}
function row(value:unknown):Row{
 const revision=whole(own(value,'revision')),generation=whole(own(value,'generation')),state=own(value,'state'),recordedAt=stamp(own(value,'recordedAt'));
 requireValue(generation<=revision&&typeof state==='string'&&statuses.some(v=>v===state));
 return Object.freeze({revision,generation,state:state as State,recordedAt});
}
function project(input:unknown,selected:TaskScope):Projection{
 const supplied=scope(own(input,'scope'));requireValue(keys.every(k=>supplied[k]===selected[k]));
 const inspection=own(input,'inspection'),task=own(inspection,'task'),overdue=own(inspection,'overdue');
 requireValue(identity(own(task,'taskId'))===selected.taskId&&typeof overdue==='boolean');
 const ownerId=identity(own(task,'ownerId')),assigneeId=identity(own(task,'assigneeId'));
 requireValue(selected.actorId===ownerId||selected.actorId===assigneeId);
 if(selected.actorId!==ownerId)requireValue(identity(own(task,'assigneeRevision'),ordinal)===selected.membershipRevision);
 const label=own(task,'label'),current=row(task),dueAt=stamp(own(task,'dueAt')),reason=own(task,'reason');
 requireValue(typeof label==='string'&&label.trim().length>0&&label.length<=240&&Array.from(label).length<=120);
 requireValue((current.state==='blocked'&&typeof reason==='string'&&reasons.some(x=>x===reason))||(current.state!=='blocked'&&reason===null));
 requireValue(current.state!=='completed'||!overdue);
 const rawHistory=own(input,'history');let history:readonly Row[]|null=null;
 if(rawHistory!==null){
  requireValue(selected.actorId===ownerId&&Array.isArray(rawHistory)&&Object.getPrototypeOf(rawHistory)===Array.prototype&&rawHistory.length<=64);
  const records:Row[]=[];
  for(let i=0;i<rawHistory.length;i++){
   const d=Object.getOwnPropertyDescriptor(rawHistory,String(i));requireValue(d&&'value' in d);
   const item=row(d.value),previous=records.at(-1);
   requireValue(item.revision<=current.revision&&item.generation<=current.generation&&(!previous||(item.revision===previous.revision+1&&item.generation>=previous.generation&&item.generation<=previous.generation+1)));
   if(item.revision===current.revision)requireValue(item.state===current.state&&item.generation===current.generation&&item.recordedAt===current.recordedAt);
   records.push(item);
  }
  history=Object.freeze(records);
 }
 return Object.freeze({label:controls.test(label)?'Task label unavailable for safe display':label,dueAt,overdue,reason:reason as Reason|null,current,history});
}
export function mountHumanTaskInspection(root:HTMLElement):TaskInspectionView{
 const doc=root.ownerDocument;
 function element<K extends keyof HTMLElementTagNameMap>(tag:K,text?:string):HTMLElementTagNameMap[K]{const node=doc.createElement(tag);if(text!==undefined)node.textContent=text;return node;}
 const section=element('section'),title=element('h2','Human task inspection'),status=element('p');let body=element('div');
 section.className='nhti';section.setAttribute('aria-label','Human task inspection');title.tabIndex=-1;status.setAttribute('role','status');section.append(title,status,body);root.replaceChildren(section);
 let active:object|undefined;let lifecycle=0;
 function reset(message:string){const epoch=++lifecycle,old=body,focused=old.contains(doc.activeElement);body=element('div');section.append(body);old.remove();if(epoch!==lifecycle)return;status.textContent=message;if(focused&&epoch===lifecycle)title.focus({preventScroll:true});}
 function render(value:Projection,token:object):boolean{
  const target=body,epoch=lifecycle;const heading=element('h3',value.label);heading.dir='auto';
  const fact=element('dl');fact.className='nhti-facts';
  function add(label:string,text:string){fact.append(element('dt',label),element('dd',text));}
  add('Recorded state',statusText[value.current.state]);add('Assignment generation',String(value.current.generation));add('Recorded revision',String(value.current.revision));add('Planned due time (UTC)',value.dueAt);add('Recorded at (UTC)',value.current.recordedAt);add('Overdue indicator',value.overdue?'Reported overdue by host':'Not reported overdue by host');
  if(value.reason)add('Recorded blocker',reasonText[value.reason]);
  const caution=element('p','Recorded local human-work state only. It does not verify attendance, completion evidence, or notification delivery.');
  const historyTitle=element('h3','Recorded history');const region=element('div');region.className='nhti-history';region.tabIndex=0;region.setAttribute('role','region');region.setAttribute('aria-label','Recorded history');
  if(value.history===null)region.append(element('p','No history was supplied for this selection.'));
  else if(!value.history.length)region.append(element('p','No history entries on this supplied page.'));
  else{const list=element('ol');for(const row of value.history){const item=element('li');item.append(element('strong',statusText[row.state]),element('p','Revision '+row.revision+' · Generation '+row.generation),element('p',row.recordedAt+' (UTC)'));list.append(item);}region.append(list);}
  if(active!==token||target!==body||epoch!==lifecycle)return false;
  target.replaceChildren(heading,fact,caution,historyTitle,region);if(active!==token||target!==body||epoch!==lifecycle)return false;status.textContent='Selected task ready.';return true;
 }
 function select(input:unknown):TaskSelection{
  const token={};active=token;reset('Waiting for the selected task.');let selected:TaskScope|undefined;
  try{selected=scope(input);}catch{if(active===token){active=undefined;reset('Choose a valid visible task.');}}
  let settled=false;
  return Object.freeze({show(input:unknown){if(!selected||active!==token||settled)return false;settled=true;let ok=false;try{ok=render(project(input,selected),token);}catch{ok=false;}if(active!==token)return false;if(!ok){active=undefined;reset('Unable to show the selected task.');}return ok;},unavailable(){if(active===token){active=undefined;reset('Unable to show the selected task.');}}});
 }
 function clear(){active=undefined;reset('Choose a visible human task.');}
 clear();return Object.freeze({select,clear});
}
