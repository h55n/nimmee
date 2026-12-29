import { createComposer } from "./model.ts";
import { mountComposer } from "./view.ts";
import type { Context } from "./model.ts";
const room=document.querySelector<HTMLElement>("#room")!, message=document.querySelector<HTMLElement>("#message")!;
const count=document.querySelector<HTMLElement>("#count")!, connection=document.querySelector<HTMLButtonElement>("#connection")!;
const availability=document.querySelector<HTMLButtonElement>("#available")!, hold=document.querySelector<HTMLButtonElement>("#hold")!, finish=document.querySelector<HTMLButtonElement>("#finish")!;
let online=true, available=true, other=false, revision=0, sent=0, shouldHold=false;
let resolveHeld: (()=>void)|undefined;
function current():Context|null {
  return online ? {scope:{viewer:"synthetic",workspace:"demo",thread:other?"review":"design",revision:"r"+revision},
    available,reason:available?"":"Provider unavailable."}:null;
}
function arm() { shouldHold=true;hold.disabled=true; }
const model=createComposer({current,async submit(request,signal){
  if(shouldHold){shouldHold=false;finish.disabled=false;await new Promise<void>(resolve=>{resolveHeld=resolve;});}
  const next=current();
  if(signal.aborted||!next?.available||JSON.stringify(next.scope)!==JSON.stringify(request.scope))return "refused";
  message.textContent=request.text;sent++;count.textContent="Submitted: "+sent;return "accepted";
}});
model.refresh();mountComposer(document.querySelector<HTMLElement>("#composer")!,model);
function reset(){revision++;message.textContent="No message submitted.";sent=0;count.textContent="Submitted: 0";}
document.querySelector("#switch")!.addEventListener("click",()=>{
  other=!other;reset();room.textContent=other?"Review notes":"Design notes";model.refresh();
});
connection.addEventListener("click",()=>{
  online=!online;reset();if(online)model.refresh();else model.disconnect();
  connection.textContent=online?"Disconnect":"Reconnect";
});
availability.addEventListener("click",()=>{
  available=!available;model.refresh();availability.textContent=available?"Disable send":"Enable send";
});
hold.addEventListener("click",arm);
finish.addEventListener("click",()=>{resolveHeld?.();resolveHeld=undefined;finish.disabled=true;hold.disabled=false;});
