export const LIMITS = Object.freeze({options:32,prompt:2000,label:180,text:4000,notes:1000,reason:200,attempts:128});
export type Scope = Readonly<{ viewer:string; workspace:string; thread:string; question:string; version:string; revision:string }>;
export type Option = Readonly<{id:string; label:string; recommended:boolean}>;
type ChoiceSpec = Readonly<{kind:"single"; options:readonly Option[]}> |
  Readonly<{kind:"multiple";options:readonly Option[]; min:number; max:number}>;
type TextSpec = Readonly<{kind:"text"; maxLength:number}>;
export type Question = Readonly<{scope:Scope; prompt:string; notesAllowed:boolean; spec:ChoiceSpec|TextSpec;
  status:"open"|"resolved"; available:boolean; reason:string; resolvedBy:string|null}>;
export type Answer = Readonly<({kind:"single"; optionId:string}|{kind:"multiple";optionIds:readonly string[]}|{kind:"text";text:string}) & {notes?:string}>;
export type Receipt = Readonly<{scope:Scope; outcome:"accepted"; resolvedBy:string}|{scope:Scope;outcome:"refused"}>;
export type Host = {current(): Question|null; answer(request:Readonly<{scope:Scope;answer:Answer}>,signal:AbortSignal):Promise<Receipt>};
type Draft = Readonly<{choices:readonly string[];text:string;notes:string}>;
export type View = Readonly<{question:Question|null;draft:Draft;state:"open"|"pending"|"refused"|"uncertain"|"resolved";resolvedBy:string|null;
  validation:string;canSubmit:boolean}>;

const id = (v:unknown):v is string => typeof v==="string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(v);
const text = (v:unknown,max:number):v is string => typeof v==="string" && v.length<=max &&
  !/[\u0000-\u0008\u000b\u000c\u000d-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(v);
const line = (v:unknown,max:number):v is string => text(v,max)&& !/[\n\t]/u.test(v);
const number = (v:unknown,min:number,max:number):v is number => typeof v==="number" && Number.isInteger(v) && v>=min && v<=max;
function scopeOf(raw:Scope|null|undefined):Scope|null {
  if(!raw||![raw.viewer,raw.workspace,raw.thread,raw.question,raw.version,raw.revision].every(id))return null;
  return Object.freeze({viewer:raw.viewer,workspace:raw.workspace,thread:raw.thread,question:raw.question,version:raw.version,revision:raw.revision});
}
const sameScope = (a:Scope,b:Scope) => a.viewer===b.viewer&&a.workspace===b.workspace&&a.thread===b.thread&&a.question===b.question&&a.version===b.version&&a.revision===b.revision;
const targetKey=(s:Scope)=>JSON.stringify([s.viewer,s.workspace,s.thread,s.question,s.version]);
const same = (a:Question,b:Question) => JSON.stringify(a)===JSON.stringify(b);
function parse(raw:Question|null):Question|null {
  if(!raw||typeof raw!=="object")return null;
  const scope=scopeOf(raw.scope);
  if(!scope||!text(raw.prompt,LIMITS.prompt)||!raw.prompt.trim()||typeof raw.notesAllowed!=="boolean"||
    !raw.spec||typeof raw.available!=="boolean"||!line(raw.reason,LIMITS.reason))return null;
  if(raw.status==="open"){
    if(raw.resolvedBy!==null||(raw.available?raw.reason!=="" : !raw.reason.trim()))return null;
  }else if(raw.status==="resolved"){
    if(raw.available||raw.reason!==""||!line(raw.resolvedBy,LIMITS.label)||!raw.resolvedBy.trim())return null;
  }else return null;
  let spec:Question["spec"];
  if(raw.spec.kind==="text"){
    if(!number(raw.spec.maxLength,1,LIMITS.text))return null;
    spec=Object.freeze({kind:"text",maxLength:raw.spec.maxLength});
  }else if(raw.spec.kind==="single"||raw.spec.kind==="multiple"){
    if(!Array.isArray(raw.spec.options)||raw.spec.options.length<2||raw.spec.options.length>LIMITS.options)return null;
    const seen=new Set<string>(), options:Option[]=[];
    for(const option of raw.spec.options){
      if(!option||!id(option.id)||seen.has(option.id)||!line(option.label,LIMITS.label)||!option.label.trim()||
        typeof option.recommended!=="boolean")return null;
      seen.add(option.id);options.push(Object.freeze({id:option.id,label:option.label,recommended:option.recommended}));
    }
    if(raw.spec.kind==="single")spec=Object.freeze({kind:"single",options:Object.freeze(options)});
    else{
      if(!number(raw.spec.min,0,options.length)||!number(raw.spec.max,Math.max(1,raw.spec.min),options.length))return null;
      spec=Object.freeze({kind:"multiple",options:Object.freeze(options),min:raw.spec.min,max:raw.spec.max});
    }
  }else return null;
  return Object.freeze({scope,prompt:raw.prompt,notesAllowed:raw.notesAllowed,spec,status:raw.status,available:raw.available,reason:raw.reason,resolvedBy:raw.resolvedBy});
}
const makeDraft=(choices:readonly string[]=[] ,textValue="",notes=""):Draft =>
  Object.freeze({choices:Object.freeze([...choices]),text:textValue,notes});
function validation(q:Question|null,draft:Draft):string {
  if(!q||q.status==="resolved")return "";
  if(q.spec.kind==="text")return draft.text.trim()&&text(draft.text,q.spec.maxLength)?"":"Enter an answer.";
  if(q.spec.kind==="single")return draft.choices.length===1?"":"Select one option.";
  return draft.choices.length<q.spec.min?"Select at least "+q.spec.min+" options." :
    draft.choices.length>q.spec.max?"Select at most "+q.spec.max+" options.":"";
}
function encode(q:Question,draft:Draft):Answer|null {
  if(validation(q,draft)||(!q.notesAllowed&&draft.notes)||!text(draft.notes,LIMITS.notes))return null;
  const notes=draft.notes.trim()?{notes:draft.notes}:{};
  if(q.spec.kind==="text")return Object.freeze({kind:"text",text:draft.text,...notes});
  const allowed = q.spec.options.filter(o=>draft.choices.includes(o.id)).map(o=>o.id);
  if(allowed.length!==draft.choices.length)return null;
  if(q.spec.kind==="single")return Object.freeze({kind:"single",optionId:allowed[0],...notes});
  return Object.freeze({kind:"multiple",optionIds:Object.freeze(allowed),...notes});
}

export function createQuestionCard(host:Host){
  let question:Question|null=null,draft=makeDraft(),state:View["state"]="open",resolvedBy:string|null=null;
  let disconnected=true,disposed=false,active:AbortController|null=null,generation=0;
  const observers=new Set<(v:View)=>void>();
  const attempted=new Set<string>();
  function read(){try{return parse(host.current());}catch{return null;}}
  function view():View{
    const capped=attempted.size>=LIMITS.attempts&&state!=="resolved";
    return Object.freeze({question,draft,state,resolvedBy,validation:capped?"This session reached its answer limit. Ask the host to reconcile before starting another session.":validation(question,draft),
      canSubmit:!!question&&question.available&&question.status==="open"&&(state==="open"||state==="refused")&&attempted.size<LIMITS.attempts&&!attempted.has(targetKey(question.scope))&&!!encode(question,draft)});
  }
  function notify(){const v=view();for(const o of observers)o(v);}
  function abort(){generation++;const old=active;active=null;old?.abort();}
  function replace(next:Question|null){
    const pendingSame=question&&next&&sameScope(question.scope,next.scope)&&(state==="pending"||state==="uncertain")&&next.status==="open";
    question=next;draft=makeDraft();state=next?.status==="resolved"?"resolved":pendingSame||!!next&&attempted.has(targetKey(next.scope))?"uncertain":"open";resolvedBy=next?.resolvedBy??null;abort();notify();
  }
  function sync(){
    if(disposed||disconnected)return false;
    const next=read();
    if(!question||!next||!same(question,next))replace(next);
    return !!question;
  }
  function refresh(){if(disposed)return false;disconnected=false;return sync();}
  function disconnect(){disconnected=true;replace(null);}
  function editable(){
    const old=question;
    if(disposed||disconnected||!old||!old.available||state==="pending"||state==="uncertain"||state==="resolved"||!sync()||
      !question||!same(old,question)||!question.available||active||!["open","refused"].includes(view().state))return null;
    return question;
  }
  function changed(next:Draft){draft=next;state="open";notify();return true;}
  function choose(optionId:string,selected:boolean){
    const q=editable();
    if(!q||q.spec.kind==="text"||!q.spec.options.some(o=>o.id===optionId)||typeof selected!=="boolean")return false;
    let choices:string[];
    if(q.spec.kind==="single")choices=selected?[optionId]:draft.choices.filter(v=>v!==optionId);
    else choices=selected?[...new Set([...draft.choices,optionId])]:draft.choices.filter(v=>v!==optionId);
    return changed(makeDraft(choices,"",draft.notes));
  }
  function setText(value:string){const q=editable();return !!q&&q.spec.kind==="text"&&text(value,q.spec.maxLength)&&changed(makeDraft([],value,draft.notes));}
  function setNotes(value:string){const q=editable();return !!q&&q.notesAllowed&&text(value,LIMITS.notes)&&changed(makeDraft(draft.choices,draft.text,value));}
  async function submit():Promise<boolean>{
    if(disposed||disconnected||!question||!view().canSubmit)return false;
    const original=question,answer=encode(original,draft);
    if(!answer)return false;
    const now=read();
    if(!now||!same(original,now)){replace(now);return false;}
    const controller=new AbortController(),sequence=++generation;
    active=controller;state="pending";notify();
    const live=()=>!disposed&&!disconnected&&sequence===generation&&active===controller&&question===original&&!controller.signal.aborted;
    if(!live())return false;
    const final=read();
    if(!final||!same(original,final)){replace(final);return false;}
    const target=targetKey(original.scope);attempted.add(target);
    let receipt:Receipt|undefined;
    try{receipt=await host.answer(Object.freeze({scope:original.scope,answer}),controller.signal);}catch{receipt=undefined;}
    if(!live())return false;
    const latest=read();
    if(!latest||!same(original,latest)){replace(latest);return false;}
    active=null;
    let confirmed:Receipt|undefined;
    try {
      const returned=scopeOf(receipt?.scope);
      if(returned&&sameScope(original.scope,returned)){
        if(receipt?.outcome==="accepted"&&line(receipt.resolvedBy,LIMITS.label)&&receipt.resolvedBy.trim())
          confirmed={scope:returned,outcome:"accepted",resolvedBy:receipt.resolvedBy};
        else if(receipt?.outcome==="refused")confirmed={scope:returned,outcome:"refused"};
      }
    }catch{confirmed=undefined;}
    if(confirmed?.outcome==="accepted"){
      state="resolved";resolvedBy=confirmed.resolvedBy;draft=makeDraft();notify();return true;
    }
    if(confirmed?.outcome==="refused"){attempted.delete(target);state="refused";}else state="uncertain";notify();return false;
  }
  return {view,refresh,disconnect,choose,setText,setNotes,submit,
    subscribe(observer:(v:View)=>void){if(disposed)return()=>{};observers.add(observer);observer(view());return()=>{observers.delete(observer);};},
    dispose(){if(disposed)return;disposed=true;disconnected=true;question=null;draft=makeDraft();resolvedBy=null;state="open";abort();attempted.clear();observers.clear();}
  };
}
