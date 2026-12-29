import { kinds,offsetLabel } from "./model.ts";
import type { Kind,View,createCalendarPreview } from "./model.ts";
type Model=ReturnType<typeof createCalendarPreview>;
let sequence=0;
const names:Record<Kind,string>={once:"One time",interval:"Elapsed UTC interval",weekly:"Weekly",monthly:"Monthly","last-day":"Last calendar day",annual:"Annual"};

export function mountCalendarPreview(container:HTMLElement,model:Model){
  const doc=container.ownerDocument,id="nimmee-calendar-"+ ++sequence;
  const form=doc.createElement("form");form.className="nimmee-calendar";form.noValidate=true;form.setAttribute("aria-label","Calendar preview");
  const title=doc.createElement("h2");title.textContent="Preview next runs";
  const intro=doc.createElement("p");intro.textContent="Preview only. No routine will be created, saved or run.";
  const layout=doc.createElement("div");layout.className="calendar-fields";
  let controlSequence=0;
  function label(text:string,control:HTMLElement){
    const wrapper=doc.createElement("div");wrapper.className="calendar-control";
    const l=doc.createElement("label");control.id=id+"-field-"+ ++controlSequence;l.htmlFor=control.id;l.textContent=text;
    wrapper.append(l,control);return wrapper;
  }
  function field(name:string,max:number,placeholder:string,change:(value:string)=>boolean){
    const input=doc.createElement("input");input.type="text";input.maxLength=max;input.placeholder=placeholder;input.autocomplete="off";
    input.addEventListener("input",()=>{if(!change(input.value))update(model.view());});
    return {input,wrapper:label(name,input)};
  }
  const zone=field("Time zone (IANA name)",100,"Asia/Kolkata",value=>model.setZone(value));
  zone.input.setAttribute("list",id+"-zones");zone.input.spellcheck=false;
  const zones=doc.createElement("datalist");zones.id=id+"-zones";
  for(const name of ["UTC","Asia/Kolkata","Asia/Kathmandu","America/New_York","Europe/Berlin","Australia/Lord_Howe","Pacific/Apia"]){
    const option=doc.createElement("option");option.value=name;zones.append(option);
  }
  const cursor=field("After instant (UTC, exclusive)",24,"2024-03-03T07:29:00.000Z",value=>model.setCursor(value));cursor.input.spellcheck=false;
  const select=doc.createElement("select");
  for(const kind of kinds){const option=doc.createElement("option");option.value=kind;option.textContent=names[kind];select.append(option);}
  select.addEventListener("change",()=>{model.setKind(select.value as Kind);update(model.view());});
  const ruleFields=doc.createElement("div");ruleFields.className="calendar-rule";
  const policy=doc.createElement("p");policy.className="calendar-policy";
  layout.append(label("Rule",select),zone.wrapper,zones,cursor.wrapper,ruleFields);
  const button=doc.createElement("button");button.type="submit";button.textContent="Preview next runs";
  const status=doc.createElement("output");status.setAttribute("role","status");status.setAttribute("aria-live","polite");status.setAttribute("aria-atomic","true");
  const result=doc.createElement("section");result.className="calendar-result";result.setAttribute("aria-label","Next occurrences");result.hidden=true;
  form.append(title,intro,layout,policy,button,status,result);container.append(form);
  const controls=new Map<string,HTMLInputElement|HTMLSelectElement>();
  let shown:Kind|undefined;
  function ruleInput(key:string,labelText:string,max:number,placeholder:string,numeric=false,type="text"){
    const f=field(labelText,max,placeholder,value=>model.setField(key,value));
    f.input.type=type;if(type==="time")f.input.step="60";if(numeric)f.input.inputMode="numeric";
    controls.set(key,f.input);ruleFields.append(f.wrapper);
  }
  function rebuild(kind:Kind){
    controls.clear();ruleFields.replaceChildren();shown=kind;
    if(kind==="once")ruleInput("date","Local date",10,"YYYY-MM-DD",false,"date");
    if(kind==="interval"){
      ruleInput("anchorUtc","Interval anchor (UTC)",24,"2024-03-03T07:30:00.000Z");ruleInput("everySeconds","Elapsed seconds between runs",15,"3600",true);
    }
    if(kind==="weekly"){
      const weekdays=doc.createElement("select");
      const empty=doc.createElement("option");empty.value="";empty.textContent="Choose a weekday";weekdays.append(empty);
      for(const [i,name] of ["Monday","Tuesday","Wednesday","Thursday","Friday","Saturday","Sunday"].entries()){
        const option=doc.createElement("option");option.value=String(i+1);option.textContent=name;weekdays.append(option);
      }
      weekdays.addEventListener("change",()=>{model.setField("isoWeekday",weekdays.value);update(model.view());});
      controls.set("isoWeekday",weekdays);ruleFields.append(label("Weekday",weekdays));
    }
    if(kind==="annual")ruleInput("month","Month (1–12)",2,"2",true);
    if(kind==="monthly"||kind==="annual")ruleInput("day","Calendar day",2,"29",true);
    if(kind!=="interval")ruleInput("time","Local time",5,"HH:MM",false,"time");
  }
  function item(name:string,value:string,dl:HTMLElement){
    const term=doc.createElement("dt");term.textContent=name;
    const definition=doc.createElement("dd");definition.textContent=value;dl.append(term,definition);
  }
  function update(view:View){
    const {draft}=view;
    if(shown!==draft.rule.kind)rebuild(draft.rule.kind);
    select.value=draft.rule.kind;
    if(zone.input.value!==draft.zone)zone.input.value=draft.zone;
    if(cursor.input.value!==draft.afterUtc)cursor.input.value=draft.afterUtc;
    for(const [name,value] of Object.entries(draft.rule)){
      const control=controls.get(name);if(control&&control.value!==value)control.value=value;
    }
    policy.textContent=draft.rule.kind==="interval"
      ?"Intervals use elapsed UTC seconds from the anchor. Local clock times can change when the zone offset changes."
      :"Calendar rules use local wall time. Missing times or dates are skipped; repeated times use the earlier occurrence. The cursor is exclusive.";
    status.textContent=view.message;
    form.dataset.status=view.status;
    result.replaceChildren();result.hidden=!view.result;
    if(!view.result)return;
    const heading=doc.createElement("h3");heading.textContent="Time zone: "+view.result.timeZone+(view.result.timeZone!==draft.zone?" (entered: "+draft.zone+")":"");
    result.append(heading);
    if(view.result.occurrences.length===0){
      const empty=doc.createElement("p");empty.textContent="No future occurrence.";result.append(empty);return;
    }
    const list=doc.createElement("ol");list.className="calendar-occurrences";
    for(const occurrence of view.result.occurrences){
      const row=doc.createElement("li"),details=doc.createElement("dl");
      item("Local time",occurrence.local,details);item("UTC",occurrence.utc,details);item("Offset",offsetLabel(occurrence.offsetSeconds),details);
      row.append(details);list.append(row);
    }
    result.append(list);
  }
  form.addEventListener("submit",event=>{event.preventDefault();model.calculate();});
  const unsubscribe=model.subscribe(update);
  return {dispose(){unsubscribe();form.remove();model.dispose();}};
}
