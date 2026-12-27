import {createMessagePresentation} from "./model.ts";
import {mountMessagePresentation} from "./view.ts";
import type{VisibleSnapshot,Envelope,Receipt}from "./model.ts";
const count=document.querySelector<HTMLElement>("#count")!,connect=document.querySelector<HTMLButtonElement>("#connect")!,hold=document.querySelector<HTMLButtonElement>("#hold")!,finish=document.querySelector<HTMLButtonElement>("#finish")!;
const row=(id:string,author:string,timestamp:string,text:string,edited=false,delivery="delivered"):Envelope=>({id,recoverable:true,message:{author,timestamp,text,edited,delivery}});
const first=row("m1","Atlas","2024-03-10T04:30:00.000Z","Synthetic literal <img src=x>.");
const malformed:Envelope={id:"recover",recoverable:true,message:{author:null,timestamp:"wrong",text:"INTERNAL_SYNTHETIC_MALFORMED_PAYLOAD"}};
const second=row("m2","Iris","2024-03-10T07:30:00.000Z","The layout is ready.",true,"sent");
const last=row("m3","Atlas","2024-03-10T08:30:00.000Z","One item needs attention.",false,"failed");
const original=[first,malformed,second,last],alternate=[row("other","Review assistant","2024-03-11T08:30:00.000Z","Separate authorized conversation.")];
let rows=original,other=false,online=true,revision=0,recovered=0,held=false,resume:(()=>void)|undefined;
function current():VisibleSnapshot|null{return online?{scope:{viewer:"demo",workspace:"workspace",thread:other?"other":"design",revision:"a1",snapshot:"s"+revision},rows}:null;}
const model=createMessagePresentation({current,async recover(request,signal):Promise<Receipt>{
  if(held){held=false;finish.disabled=false;await new Promise<void>(resolve=>{resume=resolve;});}
  const now=current();
  if(signal.aborted||!now||JSON.stringify(now.scope)!==JSON.stringify(request.scope)||request.messageId!=="recover"||!rows.includes(malformed))
    return{scope:request.scope,outcome:"refused"};
  rows=rows.map(r=>r===malformed?row("recover","Atlas","2024-03-10T06:30:00.000Z","Recovered synthetic message.",false,"received"):r);
  revision++;recovered++;count.textContent="Recovered: "+recovered;
  return{scope:request.scope,outcome:"accepted",snapshot:"s"+revision};
}},"America/New_York");
model.refresh();mountMessagePresentation(document.querySelector<HTMLElement>("#messages")!,model);
function reset(){rows=other?alternate:original;revision++;recovered=0;count.textContent="Recovered: 0";model.refresh();}
document.querySelector("#switch")!.addEventListener("click",()=>{other=!other;reset();});
document.querySelector("#reset")!.addEventListener("click",reset);
connect.addEventListener("click",()=>{online=!online;if(online){revision++;model.refresh();}else model.disconnect();connect.textContent=online?"Disconnect":"Reconnect";});
hold.addEventListener("click",()=>{held=true;hold.disabled=true;});
finish.addEventListener("click",()=>{resume?.();resume=undefined;finish.disabled=true;hold.disabled=false;});
