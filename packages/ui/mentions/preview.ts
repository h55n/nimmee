import {createMentionPicker} from "./model.ts";
import {mountMentionPicker} from "./view.ts";
const scope={viewer:"synthetic-viewer",workspace:"synthetic-workspace",thread:"room-one",authorizationRevision:"auth-one"};
let online=true,revision=1;
const initial=[
  {id:"person-one",name:"Asha",detail:"Design",mentionable:true},
  {id:"person-two",name:"Asha",detail:"Engineering",mentionable:true},
  {id:"person-three",name:"नमस्ते",detail:"Architecture",mentionable:true},
  {id:"person-four",name:"Café <literal>",detail:"Research",mentionable:true},
];
let members=structuredClone(initial);
const picker=createMentionPicker({current:()=>online?{scope,rosterRevision:String(revision),members}:null});
const view=mountMentionPicker(document.querySelector<HTMLElement>("#picker")!,picker);
const output=document.querySelector<HTMLElement>("#output")!;
function changed(){revision++;output.textContent="No projection requested.";view.refresh();}
document.querySelector("#rename")!.addEventListener("click",()=>{members=members.map(m=>m.id==="person-two"?{...m,name:"Renamed"}:m);changed();});
document.querySelector("#revoke")!.addEventListener("click",()=>{members=members.map(m=>m.id==="person-two"?{...m,mentionable:false}:m);changed();});
document.querySelector("#switch")!.addEventListener("click",()=>{
  scope.thread=scope.thread==="room-one"?"room-two":"room-one";
  members=scope.thread==="room-two"?[{id:"other",name:"Different person",detail:"Other team",mentionable:true}]:structuredClone(initial);
  changed();
});
const connection=document.querySelector<HTMLElement>("#disconnect")!;
connection.addEventListener("click",()=>{
  online=!online;scope.authorizationRevision="auth-"+(revision+1);
  if(online)picker.resume();else picker.disconnect();
  connection.textContent=online?"Disconnect":"Reconnect";changed();
});
document.querySelector("#theme")!.addEventListener("click",()=>{
  document.documentElement.dataset.theme=document.documentElement.dataset.theme==="dark"?"light":"dark";
});
document.querySelector("#project")!.addEventListener("click",()=>{
  const projection=picker.project(picker.view().version);
  output.textContent=projection?JSON.stringify(projection.mentions):"Projection unavailable.";
  view.refresh();
});
