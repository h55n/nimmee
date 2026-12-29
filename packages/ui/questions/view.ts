import { LIMITS } from "./model.ts";
import {numberedQuestionShortcuts} from "./numbered-shortcuts.ts";
import type { View,createQuestionCard } from "./model.ts";
type Card=ReturnType<typeof createQuestionCard>;
let sequence=0;
export function mountQuestions(container:HTMLElement,model:Card){
  const doc=container.ownerDocument,id="nimmee-question-"+ ++sequence;
  const form=doc.createElement("form");form.className="nimmee-question";form.setAttribute("aria-label","Question");
  const shortcuts=numberedQuestionShortcuts(form,model,()=>composing.size>0);
  const title=doc.createElement("h2");title.id=id+"-title";title.textContent="Question";
  const prompt=doc.createElement("p");prompt.id=id+"-prompt";prompt.className="question-prompt";
  const fields=doc.createElement("fieldset");fields.setAttribute("aria-describedby",id+"-validation");
  const legend=doc.createElement("legend");fields.append(legend);
  const controls=doc.createElement("div");controls.className="question-options";
  const validation=doc.createElement("p");validation.id=id+"-validation";validation.setAttribute("aria-live","polite");
  const status=doc.createElement("output");status.setAttribute("role","status");status.setAttribute("aria-live","polite");status.setAttribute("aria-atomic","true");
  const send=doc.createElement("button");send.type="submit";send.textContent="Submit answer";
  fields.append(controls);form.append(title,prompt,fields,validation,status,send);container.append(form);
  const choices=new Map<string,HTMLInputElement>();
  let answerText:HTMLTextAreaElement|null=null,notes:HTMLTextAreaElement|null=null;
  let signature="",latest=model.view(),composing=new Set<HTMLTextAreaElement>(),controlGeneration=0;
  function currentControl(generation:number,input:HTMLElement){
    return generation===controlGeneration&&controls.contains(input);
  }
  function textarea(labelText:string,max:number,change:(value:string)=>boolean,generation:number){
    const label=doc.createElement("label");label.textContent=labelText;
    const input=doc.createElement("textarea");input.maxLength=max;input.rows=3;
    input.addEventListener("compositionstart",()=>{if(!currentControl(generation,input))return;composing.add(input);update(model.view());});
    input.addEventListener("compositionend",()=>{if(!currentControl(generation,input)||!composing.has(input))return;composing.delete(input);change(input.value);update(model.view());});
    input.addEventListener("input",event=>{
      if(currentControl(generation,input)&&!composing.has(input)&&!(event as InputEvent).isComposing){change(input.value);update(model.view());}
    });
    label.append(input);controls.append(label);return input;
  }
  function rebuild(view:View){
    const generation=++controlGeneration;
    controls.replaceChildren();choices.clear();composing.clear();answerText=null;notes=null;
    const q=view.question;
    if(!q){legend.textContent="No question";return;}
    const spec=q.spec;
    if(spec.kind==="text"){
      legend.textContent="Free-text answer";
      answerText=textarea("Answer",spec.maxLength,value=>model.setText(value),generation);
    }else{
      legend.textContent=spec.kind==="single"?"Choose one option":"Choose "+spec.min+" to "+spec.max+" options";
      for(const option of spec.options){
        const label=doc.createElement("label");label.className="question-choice";
        const input=doc.createElement("input");input.type=spec.kind==="single"?"radio":"checkbox";
        input.name=id+"-choices";input.value=option.id;
        const description=doc.createElement("span");description.textContent=option.label;
        label.append(input,description);
        if(option.recommended){
          const recommended=doc.createElement("small");recommended.textContent="Recommended";label.append(recommended);
        }
        input.addEventListener("change",()=>{if(!currentControl(generation,input))return;model.choose(option.id,input.checked);update(model.view());});
        choices.set(option.id,input);controls.append(label);
      }
    }
    if(q.notesAllowed)notes=textarea("Optional notes",LIMITS.notes,value=>model.setNotes(value),generation);
  }
  function update(view:View){
    latest=view;
    const next=JSON.stringify(view.question);
    if(next!==signature){signature=next;rebuild(view);}
    const q=view.question;
    prompt.textContent=q?.prompt??"No currently available question.";
    const resolved=view.state==="resolved";
    fields.disabled=!q?.available||view.state==="pending"||view.state==="uncertain"||resolved;
    fields.hidden=!q||resolved;
    for(const [option,input] of choices)input.checked=view.draft.choices.includes(option);
    shortcuts.update(view,choices,controls);
    if(answerText&&!composing.has(answerText)&&answerText.value!==view.draft.text)answerText.value=view.draft.text;
    if(notes&&!composing.has(notes)&&notes.value!==view.draft.notes)notes.value=view.draft.notes;
    validation.textContent=resolved||!q?"":view.validation;
    send.hidden=!q||resolved;
    send.disabled=!view.canSubmit||composing.size>0;
    form.setAttribute("aria-busy",String(view.state==="pending"));
    status.textContent=resolved?"Resolved by "+(view.resolvedBy??"the host") :
      view.state==="pending"?"Submitting answer." :
      view.state==="uncertain"?"Answer status is uncertain. Wait for the host to reconcile." :
      view.state==="refused"?"The answer was refused. Review your response." :
      q&&!q.available?q.reason:"";
  }
  form.addEventListener("submit",event=>{event.preventDefault();if(latest.canSubmit&&!composing.size)void model.submit();});
  const unsubscribe=model.subscribe(update);
  return {dispose(){controlGeneration++;unsubscribe();form.remove();model.dispose();}};
}
