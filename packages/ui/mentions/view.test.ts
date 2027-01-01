import {test} from "node:test";
import assert from "node:assert/strict";
import {createMentionPicker} from "./model.ts";
import {mountMentionPicker} from "./view.ts";

class EventFixture {
  key="";keyCode=0;isComposing=false;defaultPrevented=false;stopped=false;
  constructor(input:Partial<EventFixture>={}){Object.assign(this,input);}
  preventDefault(){this.defaultPrevented=true;}
  stopPropagation(){this.stopped=true;}
}
class NodeFixture {
  readonly ownerDocument:DocumentFixture;
  readonly tag:string;
  children:NodeFixture[]=[];parent:NodeFixture|null=null;value="";type="";textContent="";className="";autocomplete="";disabled=false;hidden=false;tabIndex=0;maxLength=0;
  attributes=new Map<string,string>();events=new Map<string,((event:EventFixture)=>void)[]>();
  constructor(doc:DocumentFixture,tag:string){this.ownerDocument=doc;this.tag=tag;}
  setAttribute(name:string,value:string){this.attributes.set(name,value);}
  append(...nodes:NodeFixture[]){for(const node of nodes){node.parent=this;this.children.push(node);}}
  replaceChildren(){for(const node of this.children)node.parent=null;this.children=[];}
  contains(node:NodeFixture|null):boolean{return this===node||this.children.some(child=>child.contains(node));}
  focus(){if(!this.disabled)this.ownerDocument.activeElement=this;}
  remove(){if(this.parent)this.parent.children=this.parent.children.filter(n=>n!==this);this.parent=null;}
  addEventListener(name:string,action:(event:EventFixture)=>void){this.events.set(name,[...(this.events.get(name)??[]),action]);}
  emit(name:string,input:Partial<EventFixture>={}){const event=new EventFixture(input);for(const listener of this.events.get(name)??[])listener(event);return event;}
  all(predicate:(node:NodeFixture)=>boolean):NodeFixture[]{return [...(predicate(this)?[this]:[]),...this.children.flatMap(child=>child.all(predicate))];}
  text():string{return this.textContent+this.children.map(n=>n.text()).join(" ");}
}
class DocumentFixture{
  activeElement:NodeFixture|null=null;
  createElement(tag:string){return new NodeFixture(this,tag);}
}
const scope={viewer:"viewer",workspace:"workspace",thread:"thread",authorizationRevision:"1"};
const members=[{id:"one",name:"Asha <literal>",detail:"Design",mentionable:true},{id:"two",name:"Asha <literal>",detail:"Engineering",mentionable:true}];
function harness(){
  let current={scope:{...scope},rosterRevision:"1",members:[...members]};
  const doc=new DocumentFixture(),root=doc.createElement("main"),outside=doc.createElement("button");
  root.append(outside);
  const model=createMentionPicker({current:()=>current});
  const mount=mountMentionPicker(root as unknown as HTMLElement,model);
  const one=(tag:string,aria?:string)=>root.all(n=>n.tag===tag&&(!aria||n.attributes.get("aria-label")===aria))[0];
  const field=one("input"),results=one("ul","Matching members"),selected=one("ul","Selected mentions");
  const options=()=>results.all(n=>n.tag==="button");
  return {set:(next:typeof current)=>current=next,current:()=>current,doc,root,outside,model,mount,field,results,selected,options,one};
}
test("synthetic DOM: labelled native controls, literal text, arrow focus and explicit click selection",()=>{
  const f=harness();
  assert.equal(f.one("section","Mentions").tag,"section");
  assert.match(f.one("label").textContent,/Search by name/);
  assert.equal(f.field.type,"search");assert.equal(f.field.maxLength,160);
  assert.equal(f.root.all(n=>n.tag==="literal").length,0);
  assert.match(f.options()[0].textContent,/<literal> · Design/);
  assert.ok(f.options().every(b=>b.type==="button"));
  f.field.focus();
  assert.equal(f.field.emit("keydown",{key:"Enter"}).defaultPrevented,true);
  assert.deepEqual(f.model.project(f.model.view().version)?.mentions,[]);
  assert.equal(f.field.emit("keydown",{key:"ArrowDown"}).defaultPrevented,true);
  assert.equal(f.doc.activeElement,f.options()[0]);
  f.options()[0].emit("keydown",{key:"ArrowDown"});assert.equal(f.doc.activeElement,f.options()[1]);
  f.mount.refresh();assert.equal(f.doc.activeElement,f.options()[1]);
  f.options()[1].emit("click");
  assert.deepEqual(f.model.project(f.model.view().version)?.mentions,["two"]);
  assert.equal(f.doc.activeElement,f.field);
  const remove=f.selected.all(n=>n.tag==="button")[0];
  assert.match(remove.attributes.get("aria-label")!,/Remove Asha <literal>, Engineering/);
  remove.emit("click");assert.deepEqual(f.model.project(f.model.view().version)?.mentions,[]);
  assert.equal(f.field.emit("keydown",{key:"Tab"}).defaultPrevented,false);
});

test("synthetic DOM: IME does not activate or filter until composition ends, stale composition is discarded",()=>{
  const f=harness();
  f.field.emit("compositionstart");f.field.value="Engineering";f.field.emit("input",{isComposing:true});
  assert.equal(f.options().length,2);
  assert.equal(f.field.emit("keydown",{key:"ArrowDown",isComposing:true}).defaultPrevented,false);
  f.field.emit("keydown",{key:"Enter",isComposing:true});assert.deepEqual(f.model.project(f.model.view().version)?.mentions,[]);
  f.field.emit("compositionend");assert.equal(f.options().length,1);
  assert.match(f.options()[0].textContent,/Engineering/);
  f.field.emit("compositionstart");f.field.value="old private query";
  const next={...f.current(),scope:{...scope,thread:"new"},members:[{id:"new",name:"New member",detail:"New team",mentionable:true}]};
  f.set(next);f.mount.refresh();
  f.field.value="old private query";f.field.emit("compositionend");assert.equal(f.field.value,"");
  f.field.value="old private query";f.field.emit("input");assert.equal(f.field.value,"");
  assert.equal(f.model.view().query,"");
  f.field.emit("pointerdown");f.field.value="New";f.field.emit("input");
  assert.equal(f.model.view().query,"New");
  assert.equal(f.options().length,1);
});

test("synthetic DOM: old controls refuse stale authority, unavailable names disappear and passive refresh preserves outside focus",()=>{
  const f=harness(); const old=f.options()[0];
  f.options()[1].emit("click");
  f.outside.focus();
  f.set({...f.current(),rosterRevision:"2",members:[members[0],{...members[1],mentionable:false}]});
  f.mount.refresh(); assert.equal(f.doc.activeElement,f.outside);
  assert.match(f.selected.text(),/Unavailable mention/); assert.ok(!f.root.text().includes("Engineering"));
  assert.equal(f.model.project(f.model.view().version),null);
  const status=f.root.all(n=>n.attributes.get("role")==="status")[0];assert.match(status.textContent,/Remove unavailable mentions/);
  old.emit("click");assert.equal(f.model.project(f.model.view().version),null);assert.equal(f.doc.activeElement,f.outside);
  const stale=f.options()[0];
  f.set({...f.current(),scope:{...scope,workspace:"other"},members:[{id:"three",name:"Other member",detail:"Other team",mentionable:true}]});
  stale.emit("click");assert.deepEqual(f.model.project(f.model.view().version)?.mentions,[]);
  assert.ok(!f.root.text().includes("Asha"));assert.equal(f.doc.activeElement,f.outside);
  f.mount.dispose();stale.emit("click");assert.equal(f.model.project(f.model.view().version),null);assert.equal(f.one("section","Mentions"),undefined);
});

test("synthetic DOM: after same-conversation authority changes the cleared selection needs explicit review",()=>{
  const f=harness();f.options()[1].emit("click");
  f.set({...f.current(),scope:{...scope,authorizationRevision:"2"},members:[members[0]]});
  f.mount.refresh();
  assert.equal(f.field.disabled,true);assert.equal(f.options().length,0);
  assert.equal(f.model.project(f.model.view().version),null);
  assert.ok(!f.selected.text().includes("Engineering"));
  const reset=f.root.all(n=>n.tag==="button"&&n.textContent==="Confirm cleared mentions")[0];
  assert.equal(reset.parent?.hidden,false);reset.emit("click");
  assert.equal(f.root.all(n=>n.tag==="button"&&n.textContent==="Confirm cleared mentions").length,0);assert.equal(f.field.disabled,false);
  assert.deepEqual(f.model.project(f.model.view().version)?.mentions,[]);
});
