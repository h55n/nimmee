import {BODY_LIMIT,parseEditable,parseState,parseSave,parseSaved,type Editable,type State,type Save} from './shape.ts';
const el=<T extends HTMLElement>(id:string)=>document.getElementById(id) as T;
const status=el('status'),section=el('editor'),revision=el('revision'),form=el<HTMLFormElement>('form'),fields=el<HTMLFieldSetElement>('fields'),reload=el<HTMLButtonElement>('reload'),save=el<HTMLButtonElement>('save'),cancel=el<HTMLButtonElement>('cancel'),latestButton=el<HTMLButtonElement>('review-latest'),apply=el<HTMLButtonElement>('apply-edits');
const comparisonPanel=el('conflict-review'),comparisonHeading=el('conflict-heading'),latestRevision=el('latest-revision'),comparisons=el('comparisons');
const session=document.querySelector<HTMLMetaElement>('meta[name="nimmee-fixture-session"]')?.content??'';
type Field=keyof Editable;const names=['to','cc','bcc','subject','body'] as const;
const input:Record<Field,HTMLInputElement|HTMLTextAreaElement>={to:el<HTMLTextAreaElement>('to'),cc:el<HTMLTextAreaElement>('cc'),bcc:el<HTMLTextAreaElement>('bcc'),subject:el<HTMLInputElement>('subject'),body:el<HTMLTextAreaElement>('body')};
type Pending=Readonly<{prior:State;attempted:Editable}>;
type Choice='mine'|'latest';
type Comparison=Readonly<{pending:Pending;latest:State;choices:Map<Field,Choice>}>;
const labels:Record<Field,string>={to:'To',cc:'Cc',bcc:'Bcc',subject:'Subject',body:'Body'};
let current:State|null=null,working:Editable|null=null,baseline=new Map<Field,string>(),busy=false,conflict=false;
let retained:Pending|null=null,comparison:Comparison|null=null;
const equal=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);
class Failure extends Error{readonly kind:'forbidden'|'conflict'|'invalid';constructor(kind:'forbidden'|'conflict'|'invalid'){super(kind);this.kind=kind;}}
async function request(command?:Save):Promise<unknown>{
  if(!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(session))throw new Error('Unavailable');
  const response=await fetch('/fixture/draft',{method:command?'POST':'GET',cache:'no-store',redirect:'error',headers:{'x-nimmee-fixture-session':session,...(command?{'Content-Type':'application/json'}:{})},...(command?{body:JSON.stringify(command)}:{})});
  if(response.status===403)throw new Failure('forbidden');if(response.status===409)throw new Failure('conflict');if([413,415,422].includes(response.status))throw new Failure('invalid');
  if(!response.ok||!/^application\/json(?:;\s*charset=utf-8)?$/iu.test(response.headers.get('content-type')??'')||!response.body)throw new Error('Unavailable');
  const reader=response.body.getReader(),decoder=new TextDecoder('utf-8',{fatal:true});let count=0,text='';try{for(;;){const next=await reader.read();if(next.done)break;count+=next.value.byteLength;if(count>BODY_LIMIT){await reader.cancel();throw new Error('Unavailable');}text+=decoder.decode(next.value,{stream:true});}text+=decoder.decode();return JSON.parse(text);}finally{reader.releaseLock();}
}
function message(value:string){status.textContent=value;}
function dirty(){return !!current&&!!working&&(!equal(working,current.content)||names.some(name=>input[name].value!==baseline.get(name)));}
function controls(){
  fields.disabled=busy||!current||conflict;save.disabled=fields.disabled||!dirty();cancel.disabled=fields.disabled||!dirty();reload.disabled=busy;
  latestButton.hidden=!retained||!!comparison;latestButton.disabled=busy||!retained||!!comparison;
  apply.disabled=busy||!comparison||comparison.choices.size!==names.length;
}
function clearComparison(){comparison=null;retained=null;comparisonPanel.hidden=true;latestRevision.textContent='';comparisons.replaceChildren();}
function clearInputs(){working=null;baseline.clear();for(const name of names)input[name].value='';}
function display(next:State,edits:Editable=next.content){
  clearComparison();current=next;working=edits;conflict=false;baseline=new Map();
  for(const name of names){const value=edits[name];input[name].value=typeof value==='string'?value:value.join('\n');baseline.set(name,input[name].value);}
  section.hidden=false;revision.hidden=false;revision.textContent='Saved revision '+next.revision;controls();
}
function conceal(){current=null;conflict=false;clearComparison();clearInputs();revision.textContent='';revision.hidden=true;section.hidden=true;controls();}
function node<K extends keyof HTMLElementTagNameMap>(tag:K,text?:string){
  const element=document.createElement(tag);if(text!==undefined)element.textContent=text;return element;
}
function versionLine(name:Field,description:string,value:Editable[Field],list:HTMLDListElement){
  const heading=node('dt',description),details=node('dd'),literal=node('pre',typeof value==='string'?value:value.join('\n'));
  if(name==='body'&&typeof value==='string'){
    const crlf=(value.match(/\r\n/gu)??[]).length,lf=(value.match(/\n/gu)??[]).length-crlf,cr=(value.match(/\r/gu)??[]).length-crlf;
    const note=node('p',`Line endings: ${crlf} CRLF · ${lf} LF · ${cr} CR`);note.className='version-note';details.append(note);
  }
  if(value.length===0)details.append(node('p','Empty'));
  else{literal.tabIndex=0;literal.setAttribute('aria-label',description+' '+labels[name]);details.append(literal);}
  list.append(heading,details);
}
function showComparison(pending:Pending,latest:State){
  const selected:Comparison={pending,latest,choices:new Map()};
  comparison=selected;clearInputs();section.hidden=true;revision.hidden=true;revision.textContent='';
  latestRevision.textContent='Latest saved revision '+latest.revision;
  const fragment=document.createDocumentFragment();
  for(const name of names){
    const original=pending.prior.content[name],mine=pending.attempted[name],fresh=latest.content[name];
    const mineChanged=!equal(mine,original),latestChanged=!equal(fresh,original),different=!equal(mine,fresh);
    const group=node('fieldset'),legend=node('legend',labels[name]),versions=node('dl');group.append(legend);
    const needsChoice=mineChanged&&latestChanged&&different,hasOptions=mineChanged&&different;
    group.append(node('p',needsChoice?'Both changed. Choose a version.':hasOptions?'Your change is proposed. You can choose the latest instead.':'Latest value will be retained.'));
    versionLine(name,'Original saved',original,versions);versionLine(name,'My attempted edit',mine,versions);versionLine(name,'Latest saved',fresh,versions);group.append(versions);
    if(!hasOptions)selected.choices.set(name,'latest');
    else{
      if(!needsChoice)selected.choices.set(name,'mine');
      for(const choice of ['mine','latest'] as const){
        const label=node('label'),radio=node('input');radio.type='radio';radio.name='merge-'+name;radio.value=choice;radio.checked=selected.choices.get(name)===choice;
        label.append(radio,node('span',(choice==='mine'?'Keep my ':'Use latest ')+labels[name]));group.append(label);
        radio.addEventListener('change',()=>{
          if(comparison!==selected||retained!==pending||busy||!radio.isConnected||comparisonPanel.hidden||!radio.checked)return;
          selected.choices.set(name,choice);controls();message('Review selections before applying edits.');
        });
      }
    }
    fragment.append(group);
  }
  comparisons.replaceChildren(fragment);comparisonPanel.hidden=false;controls();
}
async function reviewLatest(){
  if(busy||!conflict||!retained||comparison||current!==retained.prior)return;
  const pending=retained;busy=true;controls();let shown=false;
  try{
    const fresh=parseState(await request());
    if(retained!==pending||current!==pending.prior||fresh.revision<=pending.prior.revision)throw new Error('Unavailable');
    showComparison(pending,fresh);shown=true;message('Latest draft loaded. Review selections before applying edits.');
  }catch{conceal();message('Draft unavailable. Reload to check access.');}
  finally{busy=false;controls();if(shown)comparisonHeading.focus();else reload.focus();}
}
function applySelected(){
  const selected=comparison;
  if(busy||!selected||retained!==selected.pending||current!==selected.pending.prior||comparisonPanel.hidden||selected.choices.size!==names.length)return;
  try{
    const content=parseEditable(Object.fromEntries(names.map(name=>[name,(selected.choices.get(name)==='mine'?selected.pending.attempted:selected.latest.content)[name]])));
    display(selected.latest,content);
    message(dirty()?'Selected edits applied. Review the draft and save when ready.':'Latest saved draft loaded. No unsaved edits.');
    input.subject.focus();
  }catch{message('Combined edits are invalid. Check recipient duplicates and text limits; choose another version or reload.');}
}
function recipients(name:'to'|'cc'|'bcc',saved:Editable){const value=input[name].value;return value===baseline.get(name)?saved[name]:value===''?[]:value.split('\n');}
function literal(name:'subject'|'body',saved:Editable){return input[name].value===baseline.get(name)?saved[name]:input[name].value;}
function draft(saved:Editable):Editable{return parseEditable({to:recipients('to',saved),cc:recipients('cc',saved),bcc:recipients('bcc',saved),subject:literal('subject',saved),body:literal('body',saved)});}
async function refresh(cancelled=false){if(busy)return;busy=true;if(conflict)conceal();controls();try{display(parseState(await request()));message(cancelled?'Edits cancelled.':'Saved draft loaded.');}catch{conceal();message('Draft unavailable. Reload to check access.');}finally{busy=false;controls();if(!current)reload.focus();else if(cancelled)input.subject.focus();}}
async function submit(){if(busy||!current||conflict||!dirty())return;const prior=current,seed=working;if(!seed)return;let command:Save;
  try{command=parseSave({expectedRevision:prior.revision,key:crypto.randomUUID(),content:draft(seed)});}catch{message('Check mailbox addresses, duplicates and text limits.');return;}
  busy=true;controls();let committed=false;
  try{const result=parseSaved(await request(command));if(result.savedRevision!==prior.revision+1||(result.state.revision===result.savedRevision&&JSON.stringify(result.state.content)!==JSON.stringify(command.content)))throw new Error('Unavailable');display(result.state);committed=true;message(result.state.revision===result.savedRevision?'Draft saved.':'Saved earlier. Current draft loaded.');}
  catch(error){if(error instanceof Failure&&error.kind==='conflict'){retained=Object.freeze({prior,attempted:command.content});conflict=true;revision.hidden=true;revision.textContent='';message('Draft changed. Review latest draft or reload to discard edits.');}else if(error instanceof Failure&&error.kind==='invalid'){message('Check mailbox addresses, duplicates and text limits.');}else{conceal();message(error instanceof Failure&&error.kind==='forbidden'?'Draft unavailable. Reload to check access.':'Save outcome unknown. Reload saved draft before editing.');}}
  finally{busy=false;controls();if(!current||conflict)(retained?latestButton:reload).focus();else if(committed)input.subject.focus();}
}
form.addEventListener('input',()=>{if(!busy&&current&&!conflict){controls();message(dirty()?'Unsaved edits.':'Saved draft loaded.');}});form.addEventListener('submit',event=>{event.preventDefault();void submit();});reload.addEventListener('click',()=>void refresh());cancel.addEventListener('click',()=>void refresh(true));latestButton.addEventListener('click',()=>void reviewLatest());apply.addEventListener('click',applySelected);void refresh();
