import {BODY_LIMIT,parseEditable,parseState,parseSave,parseSaved,type Editable,type State,type Save} from './shape.ts';
const el=<T extends HTMLElement>(id:string)=>document.getElementById(id) as T;
const status=el('status'),section=el('editor'),revision=el('revision'),form=el<HTMLFormElement>('form'),fields=el<HTMLFieldSetElement>('fields'),reload=el<HTMLButtonElement>('reload'),save=el<HTMLButtonElement>('save'),cancel=el<HTMLButtonElement>('cancel');
const session=document.querySelector<HTMLMetaElement>('meta[name="nimmee-fixture-session"]')?.content??'';
type Field=keyof Editable;const names=['to','cc','bcc','subject','body'] as const;
const input:Record<Field,HTMLInputElement|HTMLTextAreaElement>={to:el<HTMLTextAreaElement>('to'),cc:el<HTMLTextAreaElement>('cc'),bcc:el<HTMLTextAreaElement>('bcc'),subject:el<HTMLInputElement>('subject'),body:el<HTMLTextAreaElement>('body')};
let current:State|null=null,baseline=new Map<Field,string>(),busy=false,conflict=false;
class Failure extends Error{readonly kind:'forbidden'|'conflict'|'invalid';constructor(kind:'forbidden'|'conflict'|'invalid'){super(kind);this.kind=kind;}}
async function request(command?:Save):Promise<unknown>{
  if(!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(session))throw new Error('Unavailable');
  const response=await fetch('/fixture/draft',{method:command?'POST':'GET',cache:'no-store',redirect:'error',headers:{'x-nimmee-fixture-session':session,...(command?{'Content-Type':'application/json'}:{})},...(command?{body:JSON.stringify(command)}:{})});
  if(response.status===403)throw new Failure('forbidden');if(response.status===409)throw new Failure('conflict');if([413,415,422].includes(response.status))throw new Failure('invalid');
  if(!response.ok||!/^application\/json(?:;\s*charset=utf-8)?$/iu.test(response.headers.get('content-type')??'')||!response.body)throw new Error('Unavailable');
  const reader=response.body.getReader(),decoder=new TextDecoder('utf-8',{fatal:true});let count=0,text='';try{for(;;){const next=await reader.read();if(next.done)break;count+=next.value.byteLength;if(count>BODY_LIMIT){await reader.cancel();throw new Error('Unavailable');}text+=decoder.decode(next.value,{stream:true});}text+=decoder.decode();return JSON.parse(text);}finally{reader.releaseLock();}
}
function message(value:string){status.textContent=value;}
function dirty(){return !!current&&names.some(name=>input[name].value!==baseline.get(name));}
function controls(){fields.disabled=busy||!current||conflict;save.disabled=fields.disabled||!dirty();cancel.disabled=fields.disabled||!dirty();reload.disabled=busy;}
function display(next:State){current=next;conflict=false;baseline=new Map();for(const name of names){const value=next.content[name];input[name].value=typeof value==='string'?value:value.join('\n');baseline.set(name,input[name].value);}section.hidden=false;revision.hidden=false;revision.textContent='Saved revision '+next.revision;controls();}
function conceal(){current=null;conflict=false;baseline.clear();for(const name of names)input[name].value='';revision.textContent='';revision.hidden=true;section.hidden=true;controls();}
function recipients(name:'to'|'cc'|'bcc',saved:Editable){const value=input[name].value;return value===baseline.get(name)?saved[name]:value===''?[]:value.split('\n');}
function literal(name:'subject'|'body',saved:Editable){return input[name].value===baseline.get(name)?saved[name]:input[name].value;}
function draft(saved:Editable):Editable{return parseEditable({to:recipients('to',saved),cc:recipients('cc',saved),bcc:recipients('bcc',saved),subject:literal('subject',saved),body:literal('body',saved)});}
async function refresh(cancelled=false){if(busy)return;busy=true;controls();try{display(parseState(await request()));message(cancelled?'Edits cancelled.':'Saved draft loaded.');}catch{conceal();message('Draft unavailable. Reload to check access.');}finally{busy=false;controls();if(!current)reload.focus();else if(cancelled)input.subject.focus();}}
async function submit(){if(busy||!current||conflict||!dirty())return;const prior=current;let command:Save;
  try{command=parseSave({expectedRevision:prior.revision,key:crypto.randomUUID(),content:draft(prior.content)});}catch{message('Check mailbox addresses, duplicates and text limits.');return;}
  busy=true;controls();let committed=false;
  try{const result=parseSaved(await request(command));if(result.savedRevision!==prior.revision+1||(result.state.revision===result.savedRevision&&JSON.stringify(result.state.content)!==JSON.stringify(command.content)))throw new Error('Unavailable');display(result.state);committed=true;message(result.state.revision===result.savedRevision?'Draft saved.':'Saved earlier. Current draft loaded.');}
  catch(error){if(error instanceof Failure&&error.kind==='conflict'){conflict=true;revision.hidden=true;message('Draft changed. Reload saved draft before editing.');}else if(error instanceof Failure&&error.kind==='invalid'){message('Check mailbox addresses, duplicates and text limits.');}else{conceal();message(error instanceof Failure&&error.kind==='forbidden'?'Draft unavailable. Reload to check access.':'Save outcome unknown. Reload saved draft before editing.');}}
  finally{busy=false;controls();if(!current||conflict)reload.focus();else if(committed)input.subject.focus();}
}
form.addEventListener('input',()=>{if(!busy&&current&&!conflict){controls();message(dirty()?'Unsaved edits.':'Saved draft loaded.');}});form.addEventListener('submit',event=>{event.preventDefault();void submit();});reload.addEventListener('click',()=>void refresh());cancel.addEventListener('click',()=>void refresh(true));void refresh();
