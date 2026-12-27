import {createSidebarSections,applyMove} from "./model.ts";
import {mountSidebarSections} from "./view.ts";
import type {Snapshot,Section,Receipt} from "./model.ts";
const first:readonly Section[]=[
  {id:"design",name:"Design",items:[{id:"atlas",label:"Atlas <literal>",kind:"contact",unread:2},{id:"planning",label:"Planning room",kind:"room",unread:3},{id:"review",label:"Review room",kind:"room",unread:0}]},
  {id:"operations",name:"Operations",items:[{id:"iris",label:"Iris",kind:"contact",unread:7}]},
  {id:"archive",name:"Archive",items:[]},
];
const second:readonly Section[]=[{id:"another",name:"Separate workspace",items:[{id:"other",label:"Independent room",kind:"room",unread:1}]}];
const count=document.querySelector<HTMLElement>("#count")!,connection=document.querySelector<HTMLButtonElement>("#connection")!;
const hold=document.querySelector<HTMLButtonElement>("#hold")!,finish=document.querySelector<HTMLButtonElement>("#finish")!;
let other=false,online=true,revision=0,sections=first,updates=0,holding=false,resume:(()=>void)|undefined;
function current():Snapshot|null{return online?{scope:{viewer:"demo",workspace:other?"other":"main",revision:"r"+revision},sections,available:true,reason:""}:null;}
const model=createSidebarSections({current,async move(request,signal):Promise<Receipt>{
  if(holding){holding=false;finish.disabled=false;await new Promise<void>(resolve=>{resume=resolve;});}
  const now=current();
  if(signal.aborted||!now||JSON.stringify(now.scope)!==JSON.stringify(request.scope))return {scope:request.scope,outcome:"refused"};
  const next=applyMove(now,request.move);if(!next)return {scope:request.scope,outcome:"refused"};
  sections=next;revision++;updates++;count.textContent="Updates: "+updates;
  return {scope:request.scope,outcome:"accepted",revision:"r"+revision};
}});
model.refresh();mountSidebarSections(document.querySelector<HTMLElement>("#sidebar")!,model);
document.querySelector("#switch")!.addEventListener("click",()=>{other=!other;sections=other?second:first;revision++;updates=0;count.textContent="Updates: 0";model.refresh();});
connection.addEventListener("click",()=>{online=!online;if(online){revision++;model.refresh();}else model.disconnect();connection.textContent=online?"Disconnect":"Reconnect";});
hold.addEventListener("click",()=>{holding=true;hold.disabled=true;});
finish.addEventListener("click",()=>{resume?.();resume=undefined;finish.disabled=true;hold.disabled=false;});
