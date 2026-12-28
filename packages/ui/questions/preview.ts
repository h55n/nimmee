import { createQuestionCard } from "./model.ts";
import { mountQuestions } from "./view.ts";
import type { Question,Receipt } from "./model.ts";
const received=document.querySelector<HTMLElement>("#received")!,summary=document.querySelector<HTMLElement>("#summary")!;
const connection=document.querySelector<HTMLButtonElement>("#connection")!,hold=document.querySelector<HTMLButtonElement>("#hold")!;
const finish=document.querySelector<HTMLButtonElement>("#finish")!,revoke=document.querySelector<HTMLButtonElement>("#revoke")!;
let kind:"single"|"multiple"|"text"="single",online=true,available=true,version=0,answered=false;
let held=false,resume:(()=>void)|undefined,count=0;
const options=[{id:"a",label:"Review the layout <literal>",recommended:true},{id:"b",label:"Check the budget",recommended:false},{id:"c",label:"Inspect the schedule",recommended:false}];
function current():Question|null {
  if(!online)return null;
  const base={scope:{viewer:"demo-viewer",workspace:"demo-workspace",thread:"review",question:"question-"+kind,version:"v"+version,revision:"r"+version},
    prompt:kind==="text"?"What should the assistant review?":"What should the assistant examine next?",notesAllowed:true,
    status:answered?"resolved" as const:"open" as const,available:!answered&&available,
    reason:answered||available?"":"Temporarily offline",resolvedBy:answered?"Synthetic reviewer":null};
  if(kind==="single")return {...base,spec:{kind,options}};
  if(kind==="multiple")return {...base,spec:{kind,options,min:1,max:2}};
  return {...base,spec:{kind,maxLength:200}};
}
const model=createQuestionCard({current,async answer(request,signal):Promise<Receipt>{
  if(held){held=false;finish.disabled=false;await new Promise<void>(resolve=>{resume=resolve;});}
  const now=current();
  if(signal.aborted||!now?.available||JSON.stringify(now.scope)!==JSON.stringify(request.scope))return {scope:request.scope,outcome:"refused"};
  count++;received.textContent="Answers received: "+count;
  summary.textContent=request.answer.kind==="text"?request.answer.text:request.answer.kind==="single"?request.answer.optionId:request.answer.optionIds.join(", ");
  answered=true;
  return {scope:request.scope,outcome:"accepted",resolvedBy:"Synthetic reviewer"};
}});
model.refresh();mountQuestions(document.querySelector<HTMLElement>("#question")!,model);
function reset(next:typeof kind){kind=next;version++;answered=false;count=0;received.textContent="Answers received: 0";summary.textContent="";model.refresh();}
document.querySelector("#single")!.addEventListener("click",()=>reset("single"));
document.querySelector("#multiple")!.addEventListener("click",()=>reset("multiple"));
document.querySelector("#text")!.addEventListener("click",()=>reset("text"));
connection.addEventListener("click",()=>{online=!online;if(online)model.refresh();else model.disconnect();connection.textContent=online?"Disconnect":"Reconnect";});
revoke.addEventListener("click",()=>{available=!available;model.refresh();revoke.textContent=available?"Disable answer":"Enable answer";});
hold.addEventListener("click",()=>{held=true;hold.disabled=true;});
finish.addEventListener("click",()=>{resume?.();resume=undefined;finish.disabled=true;hold.disabled=false;});
