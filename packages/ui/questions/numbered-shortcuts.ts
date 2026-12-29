import type {Question,View,createQuestionCard} from "./model.ts";

type Card=Pick<ReturnType<typeof createQuestionCard>,"view"|"choose">;
type Key=Readonly<Pick<KeyboardEvent,"key"|"isTrusted"|"defaultPrevented"|"repeat"|"isComposing"|"keyCode"|"altKey"|"ctrlKey"|"metaKey"|"shiftKey">>;
type Binding=Readonly<{id:string;input:HTMLInputElement;kind:"single"|"multiple"}>;
const limit=9;
export function numberedChoiceIndex(key:Key):number|null{
  if(!key.isTrusted||key.defaultPrevented||key.repeat||key.isComposing||key.keyCode===229||
    key.altKey||key.ctrlKey||key.metaKey||key.shiftKey||!/^[1-9]$/u.test(key.key))return null;
  return Number(key.key)-1;
}
function editable(view:View):boolean{
  const question=view.question;
  return !!question&&question.status==="open"&&question.available&&question.spec.kind!=="text"&&
    (view.state==="open"||view.state==="refused");
}
export function numberedQuestionShortcuts(form:HTMLFormElement,model:Card,isComposing:()=>boolean){
  const doc=form.ownerDocument,hint=doc.createElement("p");
  hint.className="question-shortcut-hint";hint.hidden=true;
  let question:Question|null=null,bindings:readonly Binding[]=[];
  function update(view:View,choices:ReadonlyMap<string,HTMLInputElement>,controls:HTMLElement){
    question=view.question;bindings=[];
    const spec=question?.spec;
    const options=spec&&spec.kind!=="text"?spec.options:[];
    const count=Math.min(limit,options.length),enabled=editable(view)&&!isComposing();
    const mapped:Binding[]=[];
    for(let index=0;index<options.length;index++){
      const option=options[index],input=choices.get(option.id),label=input?.parentElement;
      if(!input||!label||label.tagName!=="LABEL"||!form.contains(input))continue;
      let marker=label.querySelector<HTMLElement>("kbd[data-numbered-choice]");
      const shortcut=index<count&&enabled&&!input.matches(":disabled");
      if(index<count){
        if(!marker){
          marker=doc.createElement("kbd");marker.className="question-shortcut";
          marker.setAttribute("data-numbered-choice","");marker.setAttribute("aria-hidden","true");input.after(marker);
        }
        const number=String(index+1);
        if(marker.textContent!==number)marker.textContent=number;
        marker.hidden=!shortcut;
        if(shortcut){
          if(input.getAttribute("aria-keyshortcuts")!==number)input.setAttribute("aria-keyshortcuts",number);
          if(spec?.kind==="single"||spec?.kind==="multiple")mapped[index]=Object.freeze({id:option.id,input,kind:spec.kind});
        }
      }else if(marker)marker.hidden=true;
      if(!shortcut&&input.hasAttribute("aria-keyshortcuts"))input.removeAttribute("aria-keyshortcuts");
    }
    bindings=mapped;
    if(hint.nextElementSibling!==controls)controls.before(hint);
    hint.hidden=!(enabled&&count>0&&mapped.filter(Boolean).length===count);
    const text=count===0?"":"Press 1–"+count+" to "+(spec?.kind==="multiple"?"toggle options":"select an option")+" when focus is in this question and outside text entry.";
    if(hint.textContent!==text)hint.textContent=text;
  }
  form.addEventListener("keydown",event=>{
    const index=numberedChoiceIndex(event),active=doc.activeElement;
    if(index===null||isComposing()||!form.isConnected||!active||event.target!==active||!form.contains(active)||
      active.matches('textarea, select, input:not([type="radio"]):not([type="checkbox"])')||
      active.closest('[role="textbox"], [role="combobox"]')||active instanceof HTMLElement&&active.isContentEditable)return;
    const current=model.view(),spec=current.question?.spec,binding=bindings[index];
    if(current.question!==question||!editable(current)||!binding||!spec||spec.kind==="text"||
      spec.kind!==binding.kind||spec.options[index]?.id!==binding.id||!binding.input.isConnected||
      !form.contains(binding.input)||binding.input.matches(":disabled")||binding.input.value!==binding.id||
      binding.input.type!==(binding.kind==="single"?"radio":"checkbox"))return;
    const selected=binding.kind==="single"||!current.draft.choices.includes(binding.id);
    if(model.choose(binding.id,selected)){event.preventDefault();event.stopPropagation();}
  });
  return {update};
}
