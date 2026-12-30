import {test} from "node:test";
import assert from "node:assert/strict";
import type {Scope,PreferenceStore,createSidebarLayout,LayoutView} from "./model.ts";
const scope:Scope={viewer:"fixture-viewer",workspace:"fixture-a",device:"fixture-device",revision:"r1"};
type Model=ReturnType<typeof createSidebarLayout>;
function memory(){
 const map=new Map<string,string>(),writes:{key:string;expected:string|null;next:string}[]=[],reads:string[]=[];
 let failRead=false,failWrite=false,refuse=false,afterWrite:(()=>void)|null=null;
 const store:PreferenceStore={
  read(key){reads.push(key);if(failRead)throw Error("fixture read unavailable");return map.get(key)??null},
  replace(key,expected,next){writes.push({key,expected,next});if(failWrite)throw Error("fixture write unavailable");if(refuse||(map.get(key)??null)!==expected)return false;map.set(key,next);afterWrite?.();return true}
 };
 return {store,map,writes,reads,readFailure:(v:boolean)=>{failRead=v},writeFailure:(v:boolean)=>{failWrite=v},refuse:(v:boolean)=>{refuse=v},afterWrite:(cb:(()=>void)|null)=>{afterWrite=cb}};
}
async function setup(width=1440,mem=memory()){
 const {createSidebarLayout,preferenceKey,LIMITS}=await import("./model.ts");
 let current:Scope|null=scope;
 const model=createSidebarLayout({current:()=>current},mem.store);
 model.setViewport(width);model.refresh();
 return {model,mem,key:preferenceKey(scope),LIMITS,setScope:(s:Scope|null)=>{current=s},current:()=>current,preferenceKey,createSidebarLayout};
}
function toggle(c:Model){return c.toggle(c.view().generation)}
function key(c:Model,k:string){return c.resizeKey(k,c.view().generation)}
function start(c:Model,x=250){return c.beginDrag(x,c.view().generation)??assert.fail("drag could not start")}
function pref(v:LayoutView,w:number,hidden=false){assert.equal(v.preferredWidth,w);assert.equal(v.desktopHidden,hidden)}
test("missing preference does not write; hide/show and width persist across new controller",async()=>{
 const {model,mem,key:storageKey,createSidebarLayout}=await setup();
 const initial=model.view();assert.equal(initial.status,"ready");pref(initial,280);assert.equal(initial.visible,true);assert.equal(mem.writes.length,0);
 assert.equal(key(model,"ArrowRight"),true);pref(model.view(),296);
 assert.equal(toggle(model),true);pref(model.view(),296,true);assert.equal(model.view().visible,false);assert.equal(mem.writes.length,2);
 model.dispose();
 const restarted=createSidebarLayout({current:()=>scope},mem.store);restarted.setViewport(1440);assert.equal(restarted.refresh(),true);
 pref(restarted.view(),296,true);assert.equal(restarted.view().visible,false);assert.equal(toggle(restarted),true);
 pref(restarted.view(),296);assert.equal(restarted.view().displayWidth,296);assert.equal(mem.writes.length,3);
 assert.deepEqual(JSON.parse(mem.map.get(storageKey)!),{schema:1,revision:3,width:296,hidden:false});
});
test("scope-specific key isolates viewer, workspace and device; scope revision does not erase preference",async()=>{
 const {model,mem,setScope,preferenceKey}=await setup();
 assert.equal(key(model,"End"),true);pref(model.view(),480);
 for(const next of [{...scope,workspace:"fixture-b"},{...scope,device:"other-device"},{...scope,viewer:"other-viewer"}]){
  const before=mem.reads.length;setScope(next);assert.equal(model.view().status,"disconnected");
  assert.equal(mem.reads.length,before);assert.equal(model.view().preferredWidth,null);
  assert.equal(model.refresh(),true);pref(model.view(),280);assert.notEqual(preferenceKey(next),preferenceKey(scope));
 }
 setScope({...scope,revision:"r2"});assert.equal(model.view().status,"disconnected");model.refresh();pref(model.view(),480);
 assert.equal(mem.writes.length,1);
});
test("responsive clamps and compact overlay never persist over desktop preferred width",async()=>{
 const {model,mem}=await setup();
 assert.equal(key(model,"End"),true);pref(model.view(),480);assert.equal(mem.writes.length,1);
 model.setViewport(768);pref(model.view(),480);assert.equal(model.view().displayWidth,392);assert.equal(model.view().maxWidth,392);
 assert.equal(key(model,"End"),false);pref(model.view(),480);assert.equal(mem.writes.length,1);
 model.setViewport(390);assert.equal(model.view().compact,true);assert.equal(model.view().visible,false);
 assert.equal(toggle(model),true);assert.equal(model.view().visible,true);assert.equal(model.view().displayWidth,358);pref(model.view(),480);
 assert.equal(toggle(model),true);assert.equal(model.view().visible,false);assert.equal(mem.writes.length,1);
 assert.equal(key(model,"ArrowRight"),false);assert.equal(model.beginDrag(50,model.view().generation),null);
 model.setViewport(1440);assert.equal(model.view().displayWidth,480);pref(model.view(),480);assert.equal(mem.writes.length,1);
});
test("keyboard bounds deliberate user actions and no writes at limits or for unsupported keys",async()=>{
 const {model,mem}=await setup();
 assert.equal(key(model,"Home"),true);pref(model.view(),220);assert.equal(key(model,"ArrowLeft"),false);
 assert.equal(key(model,"End"),true);pref(model.view(),480);assert.equal(key(model,"ArrowRight"),false);
 assert.equal(key(model,"PageDown"),false);assert.equal(mem.writes.length,2);
 assert.equal(toggle(model),true);assert.equal(key(model,"Home"),false);assert.equal(mem.writes.length,3);
 model.setViewport(320);assert.equal(toggle(model),true);assert.equal(model.view().visible,true);pref(model.view(),480,true);
 model.setViewport(1440);assert.equal(model.view().visible,false);pref(model.view(),480,true);
});
test("pointer drag previews bounded width, commits once on release, and no-op release keeps stored preference",async()=>{
 const {model,mem}=await setup();
 const token=start(model,300);assert.equal(model.moveDrag(token,350),true);assert.equal(model.view().displayWidth,330);pref(model.view(),280);
 assert.equal(model.moveDrag(token,999),true);assert.equal(model.view().displayWidth,480);assert.equal(mem.writes.length,0);
 assert.equal(model.finishDrag(token,400),true);pref(model.view(),380);assert.equal(mem.writes.length,1);
 assert.equal(model.finishDrag(token,500),false);assert.equal(mem.writes.length,1);
 const noOp=start(model,380);assert.equal(model.finishDrag(noOp,380),false);assert.equal(mem.writes.length,1);pref(model.view(),380);
 model.setViewport(768);const clamped=start(model,400);assert.equal(model.finishDrag(clamped,400),false);pref(model.view(),380);
});
test("pointer cancel, viewport change and stale pointer ID never commit",async()=>{
 const {model,mem}=await setup();
 const token=start(model);model.moveDrag(token,330);assert.equal(model.view().displayWidth,360);
 assert.equal(model.cancelDrag(token),true);assert.equal(model.view().displayWidth,280);assert.equal(model.finishDrag(token,340),false);
 const second=start(model);assert.notEqual(second,token);assert.equal(model.moveDrag(token,450),false);
 model.moveDrag(second,350);model.setViewport(390);assert.equal(model.finishDrag(second,370),false);
 model.setViewport(1440);pref(model.view(),280);assert.equal(mem.writes.length,0);
});
test("fresh revocation or changed scope fences a shown keyboard action and drag",async()=>{
 const {model,mem,setScope}=await setup();
 const shown=model.view().generation,token=start(model);model.moveDrag(token,350);
 const before=mem.reads.length;setScope(null);assert.equal(model.finishDrag(token,370),false);
 assert.equal(model.toggle(shown),false);assert.equal(model.view().status,"disconnected");assert.equal(model.view().preferredWidth,null);
 assert.equal(mem.reads.length,before);assert.equal(mem.writes.length,0);
 setScope({...scope,workspace:"fixture-b",revision:"r2"});assert.equal(model.view().status,"disconnected");
 model.refresh();pref(model.view(),280);assert.equal(model.toggle(shown),false);assert.equal(mem.writes.length,0);
});
test("external stored revision change cancels drag; old presentation cannot write a new record",async()=>{
 const {model,mem,key:storageKey}=await setup();
 assert.equal(key(model,"ArrowRight"),true);
 const shown=model.view().generation,token=start(model);model.moveDrag(token,320);
 mem.map.set(storageKey,JSON.stringify({schema:1,revision:2,width:345,hidden:false}));
 assert.equal(model.finishDrag(token,340),false);pref(model.view(),345);
 assert.equal(model.resizeKey("End",shown),false);assert.equal(mem.writes.length,1);
 assert.equal(key(model,"ArrowRight"),true);pref(model.view(),361);assert.equal(mem.writes.length,2);
});
test("corrupt and oversized local records fail closed and are never overwritten",async()=>{
 const {model,mem,key:storageKey}=await setup();
 for(const raw of ['not json','{}','{"schema":1,"revision":1,"width":219,"hidden":false}',
   '{"schema":1,"revision":1,"width":280,"hidden":false,"extra":true}',
   '{"schema":1,"revision":1,"width":280,"width":300,"hidden":false}',
   '{"schema":1,"revision":1,"width":280,"hidden":false} ', "x".repeat(300)]){
  mem.map.set(storageKey,raw);model.refresh();assert.equal(model.view().status,"corrupt");assert.equal(model.view().preferredWidth,null);
  assert.equal(toggle(model),true);assert.equal(model.view().visible,false);assert.equal(key(model,"End"),false);assert.equal(mem.map.get(storageKey),raw);
 }
 assert.equal(mem.writes.length,0);
});
test("unavailable storage, refused write, thrown write and unconfirmed read-back keep truthful state",async()=>{
 const {model,mem,key:storageKey}=await setup();
 mem.readFailure(true);assert.equal(model.view().status,"unavailable");assert.equal(toggle(model),true);assert.equal(model.view().visible,false);assert.equal(mem.writes.length,0);
 mem.readFailure(false);model.refresh();mem.refuse(true);assert.equal(key(model,"End"),false);
 pref(model.view(),280);assert.equal(model.view().notice,"write-refused");assert.equal(mem.writes.length,1);
 mem.refuse(false);mem.writeFailure(true);assert.equal(toggle(model),false);assert.equal(model.view().notice,"write-unconfirmed");
 pref(model.view(),280);assert.equal(mem.writes.length,2);
 mem.writeFailure(false);mem.afterWrite(()=>{mem.map.set(storageKey,JSON.stringify({schema:1,revision:2,width:310,hidden:false}))});
 assert.equal(key(model,"End"),false);assert.equal(model.view().notice,"write-unconfirmed");pref(model.view(),310);assert.equal(mem.writes.length,3);
});
test("second fresh scope fence immediately before storage write and revocation after write",async()=>{
 const {createSidebarLayout}=await import("./model.ts");const mem=memory();let current:Scope|null=scope,armed=false,n=0;
 const c=createSidebarLayout({current:()=>{if(armed&&++n===2)return null;return current}},mem.store);
 c.setViewport(1440);c.refresh();const seen=c.view().generation;
 armed=true;assert.equal(c.toggle(seen),false);assert.equal(mem.writes.length,0);assert.equal(c.view().status,"disconnected");
 armed=false;current=scope;c.refresh();mem.afterWrite(()=>{current=null});
 assert.equal(key(c,"ArrowRight"),false);assert.equal(mem.writes.length,1);assert.equal(c.view().preferredWidth,null);assert.equal(c.view().status,"disconnected");
});
test("actual Storage-like adapter only touches canonical scoped key and exact record; no deletion",async()=>{
 const {createLocalPreferenceStore,preferenceKey}=await import("./model.ts");
 const map=new Map<string,string>(),calls:string[]=[];
 const raw={getItem(k:string){calls.push("get:"+k);return map.get(k)??null},setItem(k:string,v:string){calls.push("set:"+k);map.set(k,v)}};
 const a=createLocalPreferenceStore(raw),k=preferenceKey(scope),v='{"schema":1,"revision":1,"width":300,"hidden":false}';
 assert.equal(a.read(k),null);assert.equal(a.replace(k,null,v),true);assert.equal(a.read(k),v);assert.equal(a.replace(k,null,v),false);
 assert.throws(()=>a.read("arbitrary"));assert.throws(()=>a.replace(k,v,"{}"));
 assert.equal(map.size,1);assert.equal(map.get(k),v);assert.ok(calls.every(x=>x.endsWith(k)));
});
test("revocation during a preference read cannot expose the previous scope layout",async()=>{
 const {createSidebarLayout}=await import("./model.ts");
 const mem=memory();let current:Scope|null=scope,armed=false;
 const c=createSidebarLayout({current:()=>current},{read(k){const raw=mem.store.read(k);if(armed)current=null;return raw},replace:mem.store.replace});
 c.refresh();assert.equal(key(c,"End"),true);pref(c.view(),480);
 armed=true;assert.equal(c.view().status,"disconnected");assert.equal(c.view().preferredWidth,null);assert.equal(mem.writes.length,1);
});
test("invalid pointer release cancels preview, never leaves a stuck drag or persists",async()=>{
 const {model,mem}=await setup();const token=start(model);model.moveDrag(token,320);
 assert.equal(model.view().resizing,true);assert.equal(model.finishDrag(token,NaN),false);
 assert.equal(model.view().resizing,false);pref(model.view(),280);assert.equal(model.view().displayWidth,280);assert.equal(mem.writes.length,0);
});
test("scope accessors and exhausted local revision are refused without read or write",async()=>{
 const {model,mem,setScope,key:storageKey}=await setup();
 const raw=JSON.stringify({schema:1,revision:Number.MAX_SAFE_INTEGER,width:280,hidden:false});
 mem.map.set(storageKey,raw);model.refresh();assert.equal(key(model,"End"),false);assert.equal(model.view().notice,"revision-limit");
 assert.equal(mem.map.get(storageKey),raw);assert.equal(mem.writes.length,0);
 let getterReads=0;const invalid=Object.defineProperty({...scope},"viewer",{get(){getterReads++;return scope.viewer}}) as Scope;
 const before=mem.reads.length;setScope(invalid);assert.equal(model.refresh(),false);
 assert.equal(model.view().status,"disconnected");assert.equal(getterReads,0);assert.equal(mem.reads.length,before);
});
test("authorized scope with corrupt or unavailable preference keeps a temporary usable default without repair",async()=>{
 const {model,mem,key:storageKey,setScope}=await setup();
 const invalid="preserve malformed fixture";mem.map.set(storageKey,invalid);assert.equal(model.refresh(),false);
 let v=model.view();assert.equal(v.status,"corrupt");assert.equal(v.temporary,true);assert.equal(v.visible,true);assert.equal(v.displayWidth,280);assert.equal(v.preferredWidth,null);
 assert.equal(toggle(model),true);assert.equal(model.view().visible,false);assert.equal(toggle(model),true);assert.equal(model.view().visible,true);
 assert.equal(key(model,"End"),false);assert.equal(mem.map.get(storageKey),invalid);assert.equal(mem.writes.length,0);
 model.setViewport(390);assert.equal(model.view().visible,false);assert.equal(toggle(model),true);assert.equal(model.view().displayWidth,280);
 model.setViewport(1440);mem.readFailure(true);v=model.view();assert.equal(v.status,"unavailable");assert.equal(v.temporary,true);assert.equal(v.visible,true);
 assert.equal(toggle(model),true);assert.equal(model.view().visible,false);assert.equal(mem.writes.length,0);
 setScope(null);assert.equal(model.view().visible,false);assert.equal(model.view().temporary,false);
 setScope(scope);mem.readFailure(false);mem.map.set(storageKey,JSON.stringify({schema:1,revision:9,width:340,hidden:true}));
 assert.equal(model.refresh(),true);v=model.view();assert.equal(v.temporary,false);pref(v,340,true);assert.equal(v.visible,false);assert.equal(mem.writes.length,0);
});
