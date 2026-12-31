import type {DisplayResult,ObservedAccount,Choice,RefreshRequest,SelectRequest} from '../../../apps/local/connector-accounts/index.ts';
import type {AccountSelectionAction} from '../../../apps/local/connector-account-selection/index.ts';
export type AccountPanelPort=Readonly<{read(signal:AbortSignal):Promise<unknown>;refresh(request:RefreshRequest,signal:AbortSignal):Promise<unknown>;select(request:SelectRequest,signal:AbortSignal):Promise<unknown>}>;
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
  const d=container.ownerDocument,w=d.defaultView,root=d.createElement('section'),name='nimmee-account-choice-'+ ++instance;if(!w)throw new Error('Account selection unavailable');
  root.className='account-selection';root.setAttribute('aria-label','Connector account choice');
  const heading=d.createElement('h1');heading.textContent='Choose a connector account';
  const description=d.createElement('p');description.textContent='This saves your local display preference. It does not connect an account or authorize connector actions.';
  const status=d.createElement('output');status.setAttribute('role','status');status.setAttribute('aria-live','polite');status.tabIndex=-1;
  const reload=d.createElement('button');reload.type='button';reload.textContent='Reload status';
  const sync=d.createElement('button');sync.type='button';sync.textContent='Refresh metadata';
  const field=d.createElement('fieldset'),legend=d.createElement('legend');legend.textContent='Current accounts';
  const rows=d.createElement('div');rows.className='accounts';field.append(legend,rows);field.hidden=true;
  const save=d.createElement('button');save.type='button';save.textContent='Select account';
  root.append(heading,description,status,reload,sync,field,save);container.append(root);
  let current:DisplayResult|null=null,candidate:string|null=null,busy=false,disposed=false,generation=0;
  let online=w.navigator.onLine,pageActive=true,controller:AbortController|null=null,pendingMutation=false,needsReconcile=false;
  const unknownMessage='Outcome unknown. Reload status before taking another action.',unavailableMessage='Account status unavailable. Reload status to continue.';
  function available(){return !disposed&&pageActive&&online&&w!.navigator.onLine}
  function interruptedMessage(){const uncertain=pendingMutation||needsReconcile;if(!online||!w!.navigator.onLine)return uncertain?'Offline. Account change outcome unknown. Reconnect, then reload status before taking another action.':'Offline. Reconnect, then reload account status.';if(uncertain)return unknownMessage;return pageActive?'Connection restored. Reload account status.':'Reload account status to continue.'}
  function recoverFocus(){(reload.disabled?status:reload).focus()}
  function selectable(){if(current?.status!=='snapshot'||candidate===null)return undefined;return current.accounts.find(a=>a.id===candidate&&a.status==='connected');}
  function controls(){
    const active=d.activeElement,blocked=busy||!available();
    reload.disabled=blocked;sync.disabled=blocked||needsReconcile||!(current?.status==='snapshot'||current?.status==='refresh-required');
    field.disabled=blocked;const a=selectable();save.disabled=blocked||needsReconcile||!a||current?.status==='snapshot'&&current.choice.state==='selected'&&current.choice.accountId===a.id;
    root.setAttribute('aria-busy',String(busy));
    if(active===reload&&reload.disabled||active===sync&&sync.disabled||active===save&&save.disabled)recoverFocus();
  }
  function clear(message:string,waiting=false){const lost=rows.contains(d.activeElement);current=null;candidate=null;busy=waiting;rows.replaceChildren();field.hidden=true;status.textContent=message;controls();if(lost)recoverFocus();}
  function invalidate(message:string){generation++;needsReconcile=needsReconcile||pendingMutation;pendingMutation=false;controller?.abort();controller=null;clear(message);}
  function connectionChanged(){online=w!.navigator.onLine;invalidate(interruptedMessage());}
  function pagehide(){pageActive=false;invalidate(interruptedMessage());}
  function pageshow(event:PageTransitionEvent){const fresh=!pageActive||event.persisted||online!==w!.navigator.onLine;pageActive=true;online=w!.navigator.onLine;if(fresh)invalidate(interruptedMessage());else controls();}
  function isCurrent(ticket:number,request:AbortController){return available()&&generation===ticket&&controller===request&&!request.signal.aborted}
  function finish(ticket:number,request:AbortController){if(controller!==request)return;if(!available()){invalidate(interruptedMessage());return}if(generation===ticket){controller=null;pendingMutation=false;}}
  function render(view:DisplayResult){
    current=view;candidate=null;busy=false;rows.replaceChildren();field.hidden=view.status!=='snapshot';
    if(view.status==='refresh-required'){status.textContent='Current account metadata needs refresh.';controls();return;}
    if(view.status!=='snapshot'){clear(needsReconcile?unknownMessage:unavailableMessage);return;}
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
      radio.addEventListener('change',()=>{if(!available()||busy||current!==captured||!rows.contains(radio)||radio.disabled||!radio.checked||a.status!=='connected')return;candidate=a.id;controls();});
    }
    controls();
  }
  async function read(){
    if(disposed)return false;if(!available()){invalidate(interruptedMessage());return false}if(busy)return false;
    const ticket=++generation,request=new AbortController();controller=request;clear('Checking current account status.',true);
    try{const next=parseAccountView(await port.read(request.signal));if(!isCurrent(ticket,request))return false;
      if(next.status==='snapshot'||next.status==='refresh-required')needsReconcile=false;render(next);return true;}
    catch{if(isCurrent(ticket,request))clear(needsReconcile?unknownMessage:unavailableMessage);return false;}
    finally{finish(ticket,request)}
  }
  async function mutate(kind:'refresh'|'select'){
    if(disposed)return false;if(!available()){invalidate(interruptedMessage());return false}
    if(busy||needsReconcile||!(current?.status==='snapshot'||current?.status==='refresh-required'))return false;
    const base=current,a=selectable();if(kind==='select'&&(!a||base.status!=='snapshot'||base.choice.state==='selected'&&base.choice.accountId===a.id))return false;
    let key:string;try{key=w!.crypto.randomUUID();}catch{clear('Account change not accepted. Reload status to continue.');return false;}
    const ticket=++generation,request=new AbortController();controller=request;pendingMutation=true;
    const expected={key,expectedLocalRevision:base.localRevision,expectedBrokerRevision:base.brokerRevision};
    const q=kind==='select'&&a?{...expected,accountId:a.id,accountRevision:a.accountRevision,statusRevision:a.statusRevision}:expected;
    clear(kind==='select'?'Saving explicit account choice.':'Refreshing account metadata.',true);
    try{
      const raw=kind==='select'&&'accountId' in q?await port.select(q,request.signal):await port.refresh(q,request.signal);
      if(!isCurrent(ticket,request))return false;
      const result=parseAction(raw,q);pendingMutation=false;
      if(result.outcome==='confirmed'){needsReconcile=false;render(result.view);return true;}
      needsReconcile=result.outcome==='unknown';
      clear(needsReconcile?unknownMessage:result.outcome==='changed'?'Account status or preference changed. Reload status to continue.':'Account change not accepted. Reload status to continue.');return false;
    }catch{if(isCurrent(ticket,request)){pendingMutation=false;needsReconcile=true;clear(unknownMessage)}return false;}
    finally{finish(ticket,request)}
  }
  reload.addEventListener('click',()=>{void read();});sync.addEventListener('click',()=>{void mutate('refresh');});save.addEventListener('click',()=>{void mutate('select');});
  w.addEventListener('offline',connectionChanged);w.addEventListener('online',connectionChanged);w.addEventListener('pagehide',pagehide);w.addEventListener('pageshow',pageshow);
  clear(available()?'Load current account status.':interruptedMessage());
  return {read,disconnect(){if(!disposed)invalidate(pendingMutation||needsReconcile?unknownMessage:unavailableMessage);},dispose(){disposed=true;w.removeEventListener('offline',connectionChanged);w.removeEventListener('online',connectionChanged);w.removeEventListener('pagehide',pagehide);w.removeEventListener('pageshow',pageshow);invalidate('');root.remove();}};
}
