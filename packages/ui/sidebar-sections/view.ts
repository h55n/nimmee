import type { Scope,Move,View,createSidebarSections } from "./model.ts";
type Sidebar=ReturnType<typeof createSidebarSections>;
type Drag={scope:Scope;kind:"section";sectionId:string}|{scope:Scope;kind:"item";sectionId:string;itemId:string};
let sequence=0;
const key=(...parts:string[])=>JSON.stringify(parts);
const scopeEquals=(a:Scope,b:Scope)=>a.viewer===b.viewer&&a.workspace===b.workspace&&a.revision===b.revision;
export function mountSidebarSections(container:HTMLElement,model:Sidebar){
  const doc=container.ownerDocument,id="nimmee-sidebar-"+ ++sequence;
  const root=doc.createElement("nav");root.className="nimmee-sections";root.setAttribute("aria-label","Conversation sections");
  const status=doc.createElement("output");status.setAttribute("role","status");status.setAttribute("aria-live","polite");
  const body=doc.createElement("div");body.className="sidebar-groups";
  root.append(status,body);container.append(root);
  let latest=model.view(),drag:Drag|null=null,intentFocus:string|null=null,focusFallback:string|null=null;
  const nodes=new Map<string,HTMLElement>();
  let inputSequence=0;
  function focusable(node:HTMLElement,focusKey:string){node.dataset.focusKey=focusKey;nodes.set(focusKey,node);return node;}
  function button(label:string,focusKey:string,enabled:boolean,action:()=>void,visibleLabel=label){
    const node=doc.createElement("button");node.type="button";node.textContent=visibleLabel;node.setAttribute("aria-label",label);node.disabled=!enabled;
    focusable(node,focusKey);node.addEventListener("click",action);return node;
  }
  function move(scope:Scope,operation:Move,focusKey:string,fallback:string){
    intentFocus=focusKey;focusFallback=fallback;void model.request(scope,operation).then(clearFocus);
  }
  function clearFocus(){if(model.view().state!=="pending"){intentFocus=null;focusFallback=null;}}
  function moveRelative(scope:Scope,sectionId:string,itemId:string|null,step:-1|1,focusKey:string,fallback:string){
    if(!latest.available)return;
    intentFocus=focusKey;focusFallback=fallback;
    if(itemId)void model.moveItem(scope,sectionId,itemId,step).then(clearFocus);else void model.moveSection(scope,sectionId,step).then(clearFocus);
  }
  function arrow(event:KeyboardEvent,action:(step:-1|1)=>void){
    const target=event.target;
    if(!event.altKey||event.ctrlKey||event.metaKey||event.isComposing||event.repeat||
      (target instanceof HTMLSelectElement)||(target instanceof HTMLInputElement))return;
    if(event.key==="ArrowUp"||event.key==="ArrowDown"){event.preventDefault();event.stopPropagation();action(event.key==="ArrowUp"?-1:1);}
  }
  function source(node:HTMLElement,token:Drag,label:string){
    node.draggable=latest.available;node.className="sidebar-drag-handle";node.textContent="Drag";node.setAttribute("role","img");node.setAttribute("aria-label",label);
    node.addEventListener("dragstart",event=>{
      if(!latest.available||!latest.scope||!scopeEquals(token.scope,latest.scope)||!event.dataTransfer){event.preventDefault();return;}
      drag=token;event.dataTransfer.effectAllowed="move";event.dataTransfer.setData("text/plain","nimmee-local-section-move");
      event.stopPropagation();
    });
    node.addEventListener("dragend",()=>{drag=null;});
  }
  function target(node:HTMLElement,makeMove:(token:Drag)=>Move|null,focus:string,fallback:string){
    const allowed=()=>drag&&latest.scope&&latest.available&&scopeEquals(drag.scope,latest.scope)?makeMove(drag):null;
    node.addEventListener("dragover",event=>{if(allowed()){event.preventDefault();event.stopPropagation();if(event.dataTransfer)event.dataTransfer.dropEffect="move";}});
    node.addEventListener("drop",event=>{
      const operation=allowed(),scope=drag?.scope;if(!operation||!scope)return;
      event.preventDefault();event.stopPropagation();drag=null;move(scope,operation,focus,fallback);
    });
  }
  function render(view:View){
    let current=doc.activeElement instanceof HTMLElement&&root.contains(doc.activeElement)?doc.activeElement.dataset.focusKey??null:null;
    if(drag&&(!view.scope||!scopeEquals(drag.scope,view.scope)||!view.available||JSON.stringify(latest.groups)!==JSON.stringify(view.groups)))drag=null;
    if(latest.scope&&view.scope&&(latest.scope.viewer!==view.scope.viewer||latest.scope.workspace!==view.scope.workspace)){intentFocus=null;focusFallback=null;current=null;}
    latest=view;nodes.clear();body.replaceChildren();root.setAttribute("aria-busy",String(view.state==="pending"));
    status.textContent=view.message;
    if(!view.scope||view.groups.length===0){intentFocus=null;focusFallback=null;const empty=doc.createElement("p");empty.textContent=view.scope?"No visible sections.":"No authorized sections.";body.append(empty);return;}
    const scope=view.scope;
    for(const [index,group] of view.groups.entries()){
      const section=doc.createElement("section");section.className="sidebar-section";
      const sectionKey=key("section",group.id,"row");section.tabIndex=-1;focusable(section,sectionKey);
      const heading=doc.createElement("h2");heading.textContent=group.name;heading.id=id+"-heading-"+index;section.setAttribute("aria-labelledby",heading.id);
      const header=doc.createElement("div");header.className="sidebar-heading";header.append(heading);
      const collapseKey=key("section",group.id,"collapse");
      const collapse=button((group.collapsed?"Expand ":"Collapse ")+group.name,collapseKey,true,()=>{model.toggle(scope,group.id);});
      collapse.setAttribute("aria-expanded",String(!group.collapsed));collapse.setAttribute("aria-controls",id+"-items-"+index);
      const upKey=key("section",group.id,"up"),downKey=key("section",group.id,"down");
      const up=button("Move "+group.name+" section up",upKey,view.available&&index>0,()=>moveRelative(scope,group.id,null,-1,upKey,sectionKey),"Up");
      const down=button("Move "+group.name+" section down",downKey,view.available&&index<view.groups.length-1,()=>moveRelative(scope,group.id,null,1,downKey,sectionKey),"Down");
      const actions=doc.createElement("div");actions.className="sidebar-actions";actions.append(collapse,up,down);header.append(actions);
      header.addEventListener("keydown",event=>arrow(event,step=>moveRelative(scope,group.id,null,step,sectionKey,sectionKey)));
      const sectionHandle=doc.createElement("span");source(sectionHandle,{scope,kind:"section",sectionId:group.id},"Drag "+group.name+" section");header.prepend(sectionHandle);
      target(header,token=>token.kind==="section"?{kind:"section",sectionId:token.sectionId,beforeSectionId:group.id}:
        {kind:"item",itemId:token.itemId,fromSectionId:token.sectionId,toSectionId:group.id,beforeItemId:null},sectionKey,sectionKey);
      section.append(header);
      if(group.collapsed){
        const hidden=doc.createElement("p");hidden.className="hidden-unread";hidden.id=id+"-items-"+index;hidden.textContent=group.hiddenUnread+" unread hidden";section.append(hidden);
      }else{
        const list=doc.createElement("ul");list.id=id+"-items-"+index;list.setAttribute("aria-label",group.name+" conversations");
        for(const [itemIndex,item] of group.items.entries()){
          const row=doc.createElement("li"),rowKey=key("item",item.id,"row"); row.tabIndex=0;focusable(row,rowKey);
          const name=doc.createElement("strong");name.textContent=item.label;
          const detail=doc.createElement("span");detail.textContent=(item.kind==="contact"?"Contact":"Room")+" · "+item.unread+" unread";
          row.append(name,detail);
          const controls=doc.createElement("div");controls.className="sidebar-actions";
          const itemUp=key("item",item.id,"up"),itemDown=key("item",item.id,"down");
          controls.append(button("Move "+item.label+" up",itemUp,view.available&&itemIndex>0,()=>moveRelative(scope,group.id,item.id,-1,itemUp,rowKey),"Up"),
            button("Move "+item.label+" down",itemDown,view.available&&itemIndex<group.items.length-1,()=>moveRelative(scope,group.id,item.id,1,itemDown,rowKey),"Down"));
          const field=doc.createElement("select"),fieldId=id+"-move-"+ ++inputSequence;
          field.id=fieldId;field.disabled=!view.available;
          const moveLabel=doc.createElement("label");moveLabel.htmlFor=fieldId;moveLabel.textContent="Move "+item.label+" to section";
          const placeholder=doc.createElement("option");placeholder.value="";placeholder.textContent="Choose section";field.append(placeholder);
          for(const candidate of view.groups.filter(s=>s.id!==group.id)){
            const option=doc.createElement("option");option.value=candidate.id;option.textContent=candidate.name;field.append(option);
          }
          const fieldKey=key("item",item.id,"destination");focusable(field,fieldKey);
          const moveKey=key("item",item.id,"move");
          const go=button("Move "+item.label+" to selected section",moveKey,false,()=>{
            if(field.value)move(scope,{kind:"item",itemId:item.id,fromSectionId:group.id,toSectionId:field.value,beforeItemId:null},moveKey,rowKey);
          },"Move");
          field.addEventListener("change",()=>{go.disabled=!view.available||!field.value;});
          const chooser=doc.createElement("div");chooser.className="sidebar-chooser";chooser.append(moveLabel,field,go);controls.append(chooser);
          row.append(controls);
          row.addEventListener("keydown",event=>arrow(event,step=>moveRelative(scope,group.id,item.id,step,rowKey,rowKey)));
          const itemHandle=doc.createElement("span");source(itemHandle,{scope,kind:"item",sectionId:group.id,itemId:item.id},"Drag "+item.label);row.prepend(itemHandle);
          target(row,token=>token.kind==="item"?{kind:"item",itemId:token.itemId,fromSectionId:token.sectionId,toSectionId:group.id,beforeItemId:item.id}:null,rowKey,rowKey);
          list.append(row);
        }
        if(!group.items.length){const empty=doc.createElement("li");empty.textContent="No conversations in this section.";list.append(empty);}
        section.append(list);
      }
      body.append(section);
    }
    const end=doc.createElement("div");end.className="sidebar-drop-end";end.textContent="Drop section here to move it to the end";
    target(end,token=>token.kind==="section"?{kind:"section",sectionId:token.sectionId,beforeSectionId:null}:null,key("section","end"),key("section","end"));body.append(end);
    const preferred=intentFocus??current,active=preferred?nodes.get(preferred):undefined;
    const fallback=focusFallback?nodes.get(focusFallback):undefined;
    if(active&&!("disabled" in active&&active.disabled))active.focus({preventScroll:true});
    else if(fallback)fallback.focus({preventScroll:true});
    if(view.state!=="pending"){intentFocus=null;focusFallback=null;}
  }
  const unsubscribe=model.subscribe(render);
  return {dispose(){drag=null;unsubscribe();root.remove();model.dispose();}};
}
