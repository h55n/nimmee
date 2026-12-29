import type {SettingsAction,SettingsCommand,SettingsRead,SettingsView} from '../../../apps/local/conversation-presentation-settings/index.ts';
import type {Preferences} from '../../../apps/local/conversation-view-state/spec.ts';
export type PresentationPort=Readonly<{read():Promise<unknown>;apply(request:SettingsCommand):Promise<unknown>}>;
const keys=['pinned','muted','hidden','archived'] as const;
const labels={pinned:'Pin conversation',muted:'Mute conversation',hidden:'Hide conversation',archived:'Archive presentation'} as const;
function exact(raw:unknown,fields:readonly string[]):Record<string,unknown>{
  if(!raw||typeof raw!=='object'||Array.isArray(raw))throw new Error('Invalid settings view');
  const proto=Object.getPrototypeOf(raw),d=Object.getOwnPropertyDescriptors(raw);
  if((proto!==Object.prototype&&proto!==null)||Reflect.ownKeys(d).length!==fields.length||fields.some(k=>!Object.hasOwn(d,k)||!Object.hasOwn(d[k],'value')||!d[k].enumerable))throw new Error('Invalid settings view');
  return Object.fromEntries(fields.map(k=>[k,d[k].value]));
}
function own(raw:unknown,k:string):unknown{if(!raw||typeof raw!=='object')throw new Error('Invalid settings view');const d=Object.getOwnPropertyDescriptor(raw,k);if(!d||!Object.hasOwn(d,'value')||!d.enumerable)throw new Error('Invalid settings view');return d.value;}
function revision(raw:unknown):string{if(typeof raw!=='string'||!/^(?:0|[1-9][0-9]{0,17})(?![\s\S])/.test(raw))throw new Error('Invalid revision');return raw;}
function flag(raw:unknown):boolean{if(typeof raw!=='boolean')throw new Error('Invalid flag');return raw;}
export function parseSettings(raw:unknown):SettingsRead{
  const status=own(raw,'status');
  if(status==='unavailable'){exact(raw,['status']);return Object.freeze({status});}
  if(status!=='current')throw new Error('Invalid settings status');
  const o=exact(raw,['status','epoch','visibilityRevision','preferences','preferencesRevision','manualUnread','manualRevision','hasUnread']);
  const p=exact(o.preferences,keys),manualUnread=flag(o.manualUnread),hasUnread=flag(o.hasUnread);
  if(manualUnread&&!hasUnread)throw new Error('Inconsistent unread state');
  return Object.freeze({status,epoch:revision(o.epoch),visibilityRevision:revision(o.visibilityRevision),preferences:Object.freeze({pinned:flag(p.pinned),muted:flag(p.muted),hidden:flag(p.hidden),archived:flag(p.archived)}),preferencesRevision:revision(o.preferencesRevision),manualUnread,manualRevision:revision(o.manualRevision),hasUnread});
}
function parseAction(raw:unknown,q:SettingsCommand):SettingsAction{
  const outcome=own(raw,'outcome');
  if(outcome==='unknown'||outcome==='changed'||outcome==='rejected'){exact(raw,['outcome']);return {outcome};}
  if(outcome!=='confirmed')throw new Error('Invalid settings outcome');
  const o=exact(raw,['outcome','view']),view=parseSettings(o.view),expected=(BigInt(q.expected)+1n).toString();
  if(view.status!=='current'||view.epoch!==q.epoch||view.visibilityRevision!==q.visibilityRevision)throw new Error('Changed viewing scope');
  if(q.kind==='preferences'){
    if(view.preferencesRevision!==expected||keys.some(k=>Object.hasOwn(q.patch,k)&&view.preferences[k]!==q.patch[k]))throw new Error('Changed preferences');
  }else if(view.manualRevision!==expected||view.manualUnread!==q.unread)throw new Error('Changed unread status');
  return {outcome,view};
}
export function mountConversationPresentation(container:HTMLElement,port:PresentationPort){
  const d=container.ownerDocument,root=d.createElement('section');root.className='presentation-settings';root.setAttribute('aria-label','Conversation presentation settings');
  const heading=d.createElement('h1');heading.textContent='Conversation presentation';
  const description=d.createElement('p');description.textContent='These controls save only your local presentation preferences. Hiding or archiving does not remove conversation history. Muting here does not change notification delivery.';
  const status=d.createElement('output');status.setAttribute('role','status');status.setAttribute('aria-live','polite');
  const reload=d.createElement('button');reload.type='button';reload.textContent='Reload settings';
  const field=d.createElement('fieldset'),legend=d.createElement('legend'),rows=d.createElement('div');legend.textContent='Presentation preferences';rows.className='present-rows';field.append(legend,rows);field.hidden=true;
  const save=d.createElement('button'),cancel=d.createElement('button'),manual=d.createElement('button');for(const b of [save,cancel,manual])b.type='button';
  save.textContent='Save preferences';cancel.textContent='Cancel changes';manual.textContent='Mark unread';
  const unread=d.createElement('p');unread.className='unread-summary';unread.hidden=true;
  root.append(heading,description,status,reload,field,save,cancel,unread,manual);container.append(root);
  let current:SettingsView|null=null,draft:{-readonly [K in keyof Preferences]:Preferences[K]}|null=null,busy=false,disposed=false,generation=0;
  function changed(){return !!(current&&draft&&keys.some(k=>current!.preferences[k]!==draft![k]));}
  function controls(){
    reload.disabled=busy;field.disabled=busy;save.disabled=cancel.disabled=busy||!changed();manual.disabled=busy||!current||changed();root.setAttribute('aria-busy',String(busy));
  }
  function clear(message:string,waiting=false){current=null;draft=null;busy=waiting;rows.replaceChildren();field.hidden=true;unread.hidden=true;unread.textContent='';manual.textContent='Mark unread';status.textContent=message;controls();}
  function render(view:SettingsRead,message='Current conversation presentation settings.'){
    if(view.status!=='current'){clear('Conversation settings unavailable. Reload settings to continue.');return;}
    current=view;draft={...view.preferences};busy=false;rows.replaceChildren();field.hidden=false;unread.hidden=false;
    status.textContent=message;manual.textContent=view.manualUnread?'Clear manual unread':'Mark unread';
    unread.textContent=view.manualUnread?'Manually marked unread.':view.hasUnread?'Unread activity remains.':'No unread activity in the current visible state.';
    const captured=view;
    for(const k of keys){
      const row=d.createElement('label'),box=d.createElement('input'),text=d.createElement('span');box.type='checkbox';box.checked=view.preferences[k];text.textContent=labels[k];row.append(box,text);rows.append(row);
      box.addEventListener('change',()=>{if(disposed||busy||current!==captured||!draft||!rows.contains(box)||box.disabled)return;draft[k]=box.checked;controls();});
    }
    controls();
  }
  async function read(){
    if(disposed||busy)return false;const ticket=++generation;clear('Checking current conversation settings.',true);
    try{const view=parseSettings(await port.read());if(disposed||generation!==ticket)return false;render(view);return view.status==='current';}
    catch{if(!disposed&&generation===ticket)clear('Conversation settings unavailable. Reload settings to continue.');return false;}
  }
  async function apply(kind:'preferences'|'manual-unread'){
    if(disposed||busy||!current||!draft||kind==='preferences'&&!changed()||kind==='manual-unread'&&changed())return false;
    const base=current,local=draft,ticket=++generation;let key:string;
    try{key=d.defaultView!.crypto.randomUUID();}catch{clear('Action unavailable. Reload settings to continue.');return false;}
    const common={key,epoch:base.epoch,visibilityRevision:base.visibilityRevision};
    const q:SettingsCommand=kind==='preferences'?{...common,kind,expected:base.preferencesRevision,patch:Object.fromEntries(keys.filter(k=>local[k]!==base.preferences[k]).map(k=>[k,local[k]]))}:{...common,kind,expected:base.manualRevision,unread:!base.manualUnread};
    clear(kind==='preferences'?'Saving presentation preferences.':'Saving manual unread setting.',true);
    try{
      const raw=await port.apply(q);if(disposed||generation!==ticket)return false;
      const result=parseAction(raw,q);
      if(result.outcome==='confirmed'){render(result.view,kind==='preferences'?'Preferences saved.':'Manual unread setting saved.');return true;}
      clear(result.outcome==='unknown'?'Outcome unknown. Reload settings before taking another action.':result.outcome==='changed'?'Conversation settings changed. Reload settings to continue.':'Change not accepted. Reload settings to continue.');return false;
    }catch{if(!disposed&&generation===ticket)clear('Outcome unknown. Reload settings before taking another action.');return false;}
  }
  reload.addEventListener('click',()=>{void read();});save.addEventListener('click',()=>{void apply('preferences');});manual.addEventListener('click',()=>{void apply('manual-unread');});
  cancel.addEventListener('click',()=>{if(!disposed&&!busy&&current&&changed())render(current,'Unsaved preference changes discarded.');});
  clear('Load current conversation settings.');
  return {read,disconnect(){generation++;clear('Conversation settings unavailable. Reload settings to continue.');},dispose(){disposed=true;generation++;clear('');root.remove();}};
}
