import type {DisplayResult,ObservedAccount,Choice,RefreshRequest,SelectRequest} from '../../../apps/local/connector-accounts/index.ts';
import type {AccountSelectionAction} from '../../../apps/local/connector-account-selection/index.ts';
export type AccountPanelPort=Readonly<{read():Promise<unknown>;refresh(request:RefreshRequest):Promise<unknown>;select(request:SelectRequest):Promise<unknown>}>;
type Snapshot=Extract<DisplayResult,{status:'snapshot'}>;
const statuses=['pending','connected','expired','unavailable','revoked','unknown'] as const;
const failures=['denied','unavailable','broker-conflict','broker-changed','invalid','capacity'] as const;
function record(raw:unknown,keys:readonly string[]):Record<string,unknown>{
  if(!raw||typeof raw!=='object'||Array.isArray(raw))throw new Error('Invalid account view');
  const proto=Object.getPrototypeOf(raw),d=Object.getOwnPropertyDescriptors(raw);
  if((proto!==Object.prototype&&proto!==null)||Reflect.ownKeys(d).length!==keys.length||!keys.every(k=>Object.hasOwn(d,k)&&Object.hasOwn(d[k],'value')&&d[k].enumerable))throw new Error('Invalid account view');
  return Object.fromEntries(keys.map(k=>[k,d[k].value]));
}
function value(raw:unknown,key:string):unknown{
  if(!raw||typeof raw!=='object')throw new Error('Invalid account view');const d=Object.getOwnPropertyDescriptor(raw,key);
  if(!d||!Object.hasOwn(d,'value')||!d.enumerable)throw new Error('Invalid account view');return d.value;
}
function id(x:unknown):string{if(typeof x!=='string'||!/^[A-Za-z0-9_-]{1,96}(?![\s\S])/.test(x))throw new Error('Invalid account id');return x;}
function rev(x:unknown,zero=false):number{if(typeof x!=='number'||!Number.isSafeInteger(x)||x<(zero?0:1)||x>2147483647)throw new Error('Invalid revision');return x;}
function label(x:unknown):string{
  if(typeof x!=='string'||x.trim()===''||x.length>128||/[\x00-\x1f\x7f-\x9f\u200e\u200f\u2028-\u202e\u2066-\u2069]/u.test(x))throw new Error('Invalid label');
  const bytes=new TextEncoder().encode(x);if(bytes.length>128||new TextDecoder('utf-8',{ignoreBOM:true}).decode(bytes)!==x)throw new Error('Invalid label');return x;
}
function account(raw:unknown):ObservedAccount{
  const o=record(raw,['id','label','accountRevision','statusRevision','status']);
  if(!(statuses as readonly unknown[]).includes(o.status))throw new Error('Invalid status');
  return Object.freeze({id:id(o.id),label:label(o.label),accountRevision:rev(o.accountRevision),statusRevision:rev(o.statusRevision),status:o.status as ObservedAccount['status']});
}
function choice(raw:unknown,accounts:readonly ObservedAccount[]):Choice{
  const state=value(raw,'state'),connected=accounts.filter(a=>a.status==='connected');
  if(state==='selected'){
    const o=record(raw,['state','accountId','accountRevision','statusRevision']);const accountId=id(o.accountId),accountRevision=rev(o.accountRevision),statusRevision=rev(o.statusRevision);
    if(!connected.some(a=>a.id===accountId&&a.accountRevision===accountRevision&&a.statusRevision===statusRevision))throw new Error('Invalid choice');
    return Object.freeze({state,accountId,accountRevision,statusRevision});
  }
  if(state==='single-available'){
    const o=record(raw,['state','accountId']),accountId=id(o.accountId);
    if(connected.length!==1||connected[0].id!==accountId)throw new Error('Invalid suggestion');return Object.freeze({state,accountId});
  }
  record(raw,['state']);
  if(state==='invalidated'||state==='requires-choice'&&connected.length>1||state==='none-connected'&&connected.length===0)return Object.freeze({state});
  throw new Error('Invalid choice');
}
export function parseAccountView(raw:unknown):DisplayResult{
  const status=value(raw,'status');
  if(status==='refresh-required'){
    const o=record(raw,['status','localRevision','brokerRevision']);return Object.freeze({status,localRevision:rev(o.localRevision,true),brokerRevision:rev(o.brokerRevision)});
  }
  if((failures as readonly unknown[]).includes(status)){
    record(raw,['status']);return Object.freeze({status:status as typeof failures[number]});
  }
  if(status!=='snapshot')throw new Error('Invalid account view');
  const o=record(raw,['status','localRevision','brokerRevision','accounts','choice']);
  if(!Array.isArray(o.accounts)||o.accounts.length>64||Reflect.ownKeys(o.accounts).length!==o.accounts.length+1)throw new Error('Invalid account array');
  const accounts:ObservedAccount[]=[],seen=new Set<string>();
  for(let i=0;i<o.accounts.length;i++){
    const descriptor=Object.getOwnPropertyDescriptor(o.accounts,String(i));if(!descriptor||!Object.hasOwn(descriptor,'value')||!descriptor.enumerable)throw new Error('Invalid account array');
    const a=account(descriptor.value);if(seen.has(a.id))throw new Error('Duplicate account');seen.add(a.id);accounts.push(a);
  }
  return Object.freeze({status,localRevision:rev(o.localRevision),brokerRevision:rev(o.brokerRevision),accounts:Object.freeze(accounts),choice:choice(o.choice,accounts)});
}
function parseAction(raw:unknown,q:RefreshRequest|SelectRequest):AccountSelectionAction{
  const outcome=value(raw,'outcome');
  if(outcome==='changed'||outcome==='rejected'||outcome==='unknown'){record(raw,['outcome']);return {outcome};}
  if(outcome!=='confirmed')throw new Error('Invalid account action');
  const o=record(raw,['outcome','view']),view=parseAccountView(o.view);
  if(view.status!=='snapshot'||view.localRevision!==q.expectedLocalRevision+1||view.brokerRevision!==q.expectedBrokerRevision)throw new Error('Changed account view');
  if('accountId' in q&&(view.choice.state!=='selected'||view.choice.accountId!==q.accountId||view.choice.accountRevision!==q.accountRevision||view.choice.statusRevision!==q.statusRevision))throw new Error('Changed account choice');
  return {outcome,view};
}
let instance=0;
const statusName=(s:ObservedAccount['status'])=>s[0].toUpperCase()+s.slice(1);
export function mountAccountSelection(container:HTMLElement,port:AccountPanelPort){
  const d=container.ownerDocument,root=d.createElement('section'),name='nimmee-account-choice-'+ ++instance;
  root.className='account-selection';root.setAttribute('aria-label','Connector account choice');
  const heading=d.createElement('h1');heading.textContent='Choose a connector account';
  const description=d.createElement('p');description.textContent='This saves your local display preference. It does not connect an account or authorize connector actions.';
  const status=d.createElement('output');status.setAttribute('role','status');status.setAttribute('aria-live','polite');
  const reload=d.createElement('button');reload.type='button';reload.textContent='Reload status';
  const sync=d.createElement('button');sync.type='button';sync.textContent='Refresh metadata';
  const field=d.createElement('fieldset'),legend=d.createElement('legend');legend.textContent='Current accounts';
  const rows=d.createElement('div');rows.className='accounts';field.append(legend,rows);field.hidden=true;
  const save=d.createElement('button');save.type='button';save.textContent='Select account';
  root.append(heading,description,status,reload,sync,field,save);container.append(root);
  let current:DisplayResult|null=null,candidate:string|null=null,busy=false,disposed=false,generation=0;
  function selectable(){if(current?.status!=='snapshot'||candidate===null)return undefined;return current.accounts.find(a=>a.id===candidate&&a.status==='connected');}
  function controls(){
    reload.disabled=busy;sync.disabled=busy||!(current?.status==='snapshot'||current?.status==='refresh-required');
    field.disabled=busy;const a=selectable();save.disabled=busy||!a||current?.status==='snapshot'&&current.choice.state==='selected'&&current.choice.accountId===a.id;
    root.setAttribute('aria-busy',String(busy));
  }
  function clear(message:string,waiting=false){current=null;candidate=null;busy=waiting;rows.replaceChildren();field.hidden=true;status.textContent=message;controls();}
  function render(view:DisplayResult){
    current=view;candidate=null;busy=false;rows.replaceChildren();field.hidden=view.status!=='snapshot';
    if(view.status==='refresh-required'){status.textContent='Current account metadata needs refresh.';controls();return;}
    if(view.status!=='snapshot'){clear('Account status unavailable. Reload status to continue.');return;}
    const captured:Snapshot=view;
    if(view.choice.state==='selected'){const chosenId=view.choice.accountId;const chosen=view.accounts.find(a=>a.id===chosenId);candidate=chosen?.id??null;status.textContent='Selected account: '+(chosen?.label??'')+'.';}
    else if(view.choice.state==='single-available')status.textContent='One connected account is available. Select it explicitly.';
    else if(view.choice.state==='requires-choice')status.textContent='Several connected accounts are available. Choose one.';
    else if(view.choice.state==='invalidated')status.textContent='The previous choice is no longer current. Choose an available account.';
    else status.textContent='No connected account is available.';
    for(const a of view.accounts){
      const item=d.createElement('label'),radio=d.createElement('input'),text=d.createElement('span'),detail=d.createElement('small');
      radio.type='radio';radio.name=name;radio.value=a.id;radio.disabled=a.status!=='connected';radio.checked=a.id===candidate;
      text.textContent=a.label;text.dir='auto';detail.textContent=statusName(a.status);item.className='account-row';item.append(radio,text,detail);rows.append(item);
      radio.addEventListener('change',()=>{if(disposed||busy||current!==captured||!rows.contains(radio)||radio.disabled||!radio.checked||a.status!=='connected')return;candidate=a.id;controls();});
    }
    controls();
  }
  async function read(){
    if(disposed||busy)return false;const ticket=++generation;clear('Checking current account status.',true);
    try{const next=parseAccountView(await port.read());if(disposed||generation!==ticket)return false;render(next);return true;}
    catch{if(!disposed&&generation===ticket)clear('Account status unavailable. Reload status to continue.');return false;}
  }
  async function mutate(kind:'refresh'|'select'){
    if(disposed||busy||!(current?.status==='snapshot'||current?.status==='refresh-required'))return false;
    const base=current,a=selectable();if(kind==='select'&&(!a||base.status!=='snapshot'||base.choice.state==='selected'&&base.choice.accountId===a.id))return false;
    const ticket=++generation;
    let key:string;try{key=d.defaultView!.crypto.randomUUID();}catch{clear('Account change not accepted. Reload status to continue.');return false;}
    const expected={key,expectedLocalRevision:base.localRevision,expectedBrokerRevision:base.brokerRevision};
    const q=kind==='select'&&a?{...expected,accountId:a.id,accountRevision:a.accountRevision,statusRevision:a.statusRevision}:expected;
    clear(kind==='select'?'Saving explicit account choice.':'Refreshing account metadata.',true);
    try{
      const raw=kind==='select'&&'accountId' in q?await port.select(q):await port.refresh(q);
      if(disposed||generation!==ticket)return false;
      const result=parseAction(raw,q);
      if(result.outcome==='confirmed'){render(result.view);return true;}
      clear(result.outcome==='unknown'?'Outcome unknown. Reload status before taking another action.':result.outcome==='changed'?'Account status or preference changed. Reload status to continue.':'Account change not accepted. Reload status to continue.');return false;
    }catch{if(!disposed&&generation===ticket)clear('Outcome unknown. Reload status before taking another action.');return false;}
  }
  reload.addEventListener('click',()=>{void read();});sync.addEventListener('click',()=>{void mutate('refresh');});save.addEventListener('click',()=>{void mutate('select');});
  clear('Load current account status.');
  return {read,disconnect(){generation++;clear('Account status unavailable. Reload status to continue.');},dispose(){disposed=true;generation++;clear('');root.remove();}};
}
