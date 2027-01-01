import { LIMITS,type MentionPicker } from "./model.ts";

export function mountMentionPicker(container:HTMLElement,model:MentionPicker){
  const doc=container.ownerDocument;
  const panel=doc.createElement("section");panel.className="mention-picker";panel.setAttribute("aria-label","Mentions");
  const heading=doc.createElement("h2");heading.textContent="Mention people";heading.tabIndex=-1;
  const label=doc.createElement("label");label.textContent="Search by name or team";
  const field=doc.createElement("input");field.type="search";field.autocomplete="off";field.maxLength=LIMITS.query;
  label.append(field);
  const status=doc.createElement("p");status.setAttribute("role","status");status.setAttribute("aria-live","polite");status.setAttribute("aria-atomic","true");
  const selected=doc.createElement("ul");selected.setAttribute("aria-label","Selected mentions");
  const results=doc.createElement("ul");results.setAttribute("aria-label","Matching members");
  const resetSlot=doc.createElement("div");resetSlot.hidden=true;
  panel.append(heading,label,status,resetSlot,selected,results);container.append(panel);

  let latest=model.view(),composing=false,compositionVersion=-1,dropComposition=false,disposed=false;
  let buttons:HTMLButtonElement[]=[],renderedVersion:number|null=null;
  function button(text:string){
    const node=doc.createElement("button");node.type="button";node.textContent=text;return node;
  }
  function refresh(){
    if(disposed)return;
    const view=model.view();
    if(composing&&view.version!==compositionVersion){composing=false;dropComposition=true;}
    const lostFocus=results.contains(doc.activeElement)||selected.contains(doc.activeElement)||resetSlot.contains(doc.activeElement)||
      ((!view.connected||view.needsReset)&&doc.activeElement===field);
    latest=view;
    if(!composing)field.value=view.query;
    field.disabled=!view.connected||view.needsReset;
    if(renderedVersion===view.version)return;
    renderedVersion=view.version;
    resetSlot.replaceChildren();resetSlot.hidden=!view.needsReset;
    const reset=button("Confirm cleared mentions");
    if(view.needsReset){
      reset.addEventListener("click",()=>{
        const success=!disposed&&model.acknowledgeReset(view.version);
        if(!disposed){refresh();if(success)field.focus();}
      });
      resetSlot.append(reset);
    }
    selected.replaceChildren();results.replaceChildren();buttons=[];
    view.selected.forEach((person,index)=>{
      const row=doc.createElement("li");
      const name=person.available?person.name+", "+person.detail:"Unavailable mention "+(index+1);
      const text=doc.createElement("span");text.textContent=name;
      const remove=button("Remove");remove.setAttribute("aria-label","Remove "+name);
      remove.addEventListener("click",()=>{
        const success=!disposed&&model.remove(view.version,index);
        if(!disposed){refresh();if(success)field.focus();}
      });
      row.append(text,remove);selected.append(row);
    });
    view.rows.forEach((person,index)=>{
      const row=doc.createElement("li"),choose=button(person.name+" · "+person.detail);
      choose.disabled=!view.canSelect;
      choose.addEventListener("click",()=>{
        const success=!disposed&&!composing&&!dropComposition&&model.choose(view.version,index);
        if(!disposed){refresh();if(success)field.focus();}
      });
      choose.addEventListener("keydown",event=>{
        if(event.isComposing||composing||dropComposition||event.keyCode===229)return;
        if(event.key!=="ArrowDown"&&event.key!=="ArrowUp"&&event.key!=="Escape")return;
        event.preventDefault();event.stopPropagation();
        if(model.view().version!==view.version){refresh();return;}
        if(event.key==="Escape"){field.focus();return;}
        const next=buttons[index+(event.key==="ArrowDown"?1:-1)];
        if(next&&!next.disabled)next.focus();else field.focus();
      });
      buttons.push(choose);row.append(choose);results.append(row);
    });
    status.textContent=!view.connected?"Mentions unavailable.":view.needsReset?"Access changed. Confirm cleared mentions before continuing.":!view.canProject?"Remove unavailable mentions before continuing.":
      !view.canSelect?"Selection limit reached. Remove a mention to add another.":
      view.matching===0?"No matching people.":
      "Showing "+view.rows.length+" of "+view.matching+" matches. "+view.selected.length+" selected.";
    if(lostFocus){if(view.needsReset)reset.focus();else if(view.connected)field.focus();else heading.focus();}
  }
  function commit(){
    if(disposed||composing||dropComposition)return;
    model.setQuery(latest.version,field.value);refresh();
  }
  field.addEventListener("input",event=>{
    if(dropComposition){refresh();return;}
    if(composing||(event as InputEvent).isComposing)return;
    commit();
  });
  field.addEventListener("compositionstart",()=>{
    if(disposed)return;
    const current=model.view();
    if(current.version!==latest.version){refresh();dropComposition=true;return;}
    composing=true;dropComposition=false;compositionVersion=latest.version;
  });
  field.addEventListener("compositionend",()=>{
    if(disposed)return;
    const version=compositionVersion;
    const ignored=!composing||dropComposition||model.view().version!==version;
    composing=false;dropComposition=ignored;compositionVersion=-1;
    if(!ignored)model.setQuery(version,field.value);
    refresh();
  });
  field.addEventListener("pointerdown",()=>{
    if(!disposed&&!composing){dropComposition=false;refresh();}
  });
  field.addEventListener("keydown",event=>{
    if(disposed)return;
    if(event.key==="Enter"){event.stopPropagation();if(!event.isComposing&&!composing&&event.keyCode!==229)event.preventDefault();}
    if(event.isComposing||composing||event.keyCode===229)return;
    if(dropComposition){
      if(event.key.length===1||event.key==="Backspace"||event.key==="Delete")dropComposition=false;
      refresh();return;
    }
    if(event.key!=="ArrowDown"&&event.key!=="ArrowUp"&&event.key!=="Escape")return;
    event.preventDefault();event.stopPropagation();
    if(model.view().version!==latest.version){refresh();return;}
    if(event.key==="Escape"){model.setQuery(latest.version,"");refresh();return;}
    const available=buttons.filter(b=>!b.disabled);
    if(event.key==="ArrowDown")available[0]?.focus();else available.at(-1)?.focus();
  });
  refresh();
  function dispose(){
    if(disposed)return;
    disposed=true;model.dispose();field.value="";selected.replaceChildren();results.replaceChildren();panel.remove();
  }
  return Object.freeze({refresh,dispose});
}
