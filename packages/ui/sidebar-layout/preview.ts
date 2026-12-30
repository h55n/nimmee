import {createSidebarLayout,createLocalPreferenceStore,preferenceKey} from "./model.ts";
import type {Scope} from "./model.ts";
import {mountSidebarLayout} from "./view.ts";

let workspace:"fixture-a"|"fixture-b"="fixture-a",device:"fixture-device"|"fixture-other"="fixture-device",allowed=true,revision=1,
    writes=0,refuseNext=false,storageUnavailable=false;
function current(): Scope | null {
  return allowed ? {viewer:"fixture-viewer",workspace,device,revision:"r"+revision} : null;
}
const underlying=createLocalPreferenceStore({getItem:key=>localStorage.getItem(key),setItem:(key,value)=>localStorage.setItem(key,value)});
const model=createSidebarLayout({current},{
  read(key){if(storageUnavailable)throw Error("Fixture preference storage unavailable");return underlying.read(key)},
  replace(key,expected,next){
    if(refuseNext){refuseNext=false;return false}
    const ok=underlying.replace(key,expected,next);
    if(ok)document.querySelector("#writes")!.textContent=String(++writes);
    return ok;
  }
});
const label=document.querySelector<HTMLElement>("#scope-label")!;
function labelScope(){label.textContent=allowed?(workspace==="fixture-a"?"Fixture A":"Fixture B")+" · "+(device==="fixture-device"?"Device 1":"Device 2"):"Unavailable"}
model.refresh();
const view=mountSidebarLayout({
  container:document.querySelector<HTMLElement>("#layout")!,sidebar:document.querySelector<HTMLElement>("#navigation")!,
  content:document.querySelector<HTMLElement>("#content")!,toggle:document.querySelector<HTMLButtonElement>("#toggle")!,
  status:document.querySelector<HTMLElement>("#status")!
},model);
labelScope();
document.querySelector("#workspace")!.addEventListener("click",()=>{workspace=workspace==="fixture-a"?"fixture-b":"fixture-a";revision++;view.update();model.refresh();labelScope()});
document.querySelector("#device")!.addEventListener("click",()=>{device=device==="fixture-device"?"fixture-other":"fixture-device";revision++;view.update();model.refresh();labelScope()});
document.querySelector("#revocation")!.addEventListener("click",()=>{allowed=false;revision++;view.update();labelScope()});
document.querySelector("#restore")!.addEventListener("click",()=>{allowed=true;revision++;model.refresh();labelScope()});
document.querySelector("#failure")!.addEventListener("click",()=>{refuseNext=true});
document.querySelector("#unavailable")!.addEventListener("click",()=>{storageUnavailable=!storageUnavailable;view.update()});
document.querySelector("#corrupt")!.addEventListener("click",()=>{
  const s=current();if(!s)return;
  const key=preferenceKey(s);
  if(localStorage.getItem(key)===null){localStorage.setItem(key,"invalid fixture record");view.update()}
});
