import {RESPONSE_LIMIT,parseState,parseAction,token,titles,type State,type Row,type Action} from './shape.ts';
const el=<T extends HTMLElement>(id:string)=>document.getElementById(id) as T;
const status=el('status'),panel=el('panel'),todayStatus=el('today-status'),todayItems=el('today-items'),count=el('count'),rows=el<HTMLUListElement>('rows'),reload=el<HTMLButtonElement>('reload'),filter=el<HTMLSelectElement>('filter'),category=el<HTMLSelectElement>('category');
const session=document.querySelector<HTMLMetaElement>('meta[name="nimmee-fixture-session"]')?.content??'';
let current:State|null=null,busy=false;
class Failure extends Error{readonly kind:'forbidden'|'conflict'|'invalid';constructor(kind:'forbidden'|'conflict'|'invalid'){super(kind);this.kind=kind;}}
async function request(action?:ReturnType<typeof parseAction>):Promise<unknown>{
  token(session);const response=await fetch(action?'/fixture/action':'/fixture/inbox',{signal:AbortSignal.timeout(4000),method:action?'POST':'GET',cache:'no-store',redirect:'error',headers:{'x-nimmee-fixture-session':session,...(action?{'Content-Type':'application/json'}:{})},...(action?{body:JSON.stringify(action)}:{})});
  if(response.status===403)throw new Failure('forbidden');if(response.status===409)throw new Failure('conflict');if([413,415,422].includes(response.status))throw new Failure('invalid');
  if(!response.ok||!/^application\/json(?:;\s*charset=utf-8)?$/iu.test(response.headers.get('content-type')??'')||!response.body)throw new Error('Unavailable');
  const reader=response.body.getReader(),decoder=new TextDecoder('utf-8',{fatal:true});let size=0,text='';try{for(;;){const next=await reader.read();if(next.done)break;size+=next.value.byteLength;if(size>RESPONSE_LIMIT){await reader.cancel();throw new Error('Unavailable');}text+=decoder.decode(next.value,{stream:true});}text+=decoder.decode();return JSON.parse(text);}finally{reader.releaseLock();}
}
function message(value:string){status.textContent=value;}
function paragraph(parent:HTMLElement,value:string){const p=document.createElement('p');p.textContent=value;parent.append(p);}
function matching(row:Row){return (category.value==='all'||category.value===row.category)&&(filter.value==='all'||filter.value==='unread'&&row.readAt===null||filter.value==='unacknowledged'&&row.acknowledgedAt===null||filter.value==='acknowledged'&&row.acknowledgedAt!==null);}
function render(){reload.disabled=busy;filter.disabled=busy;category.disabled=busy;rows.replaceChildren();todayItems.replaceChildren();count.textContent='';todayStatus.textContent='';if(!current){panel.hidden=true;return;}panel.hidden=false;const observed=current;
  todayStatus.textContent=observed.today.quiet?'Quiet hours active.':observed.today.labels.length?'Eligible items: '+observed.today.labels.length:'No eligible items.';for(const label of observed.today.labels){const li=document.createElement('li');li.textContent=label;todayItems.append(li);}
  const selected=observed.rows.filter(matching);count.textContent=`${selected.length} of ${observed.rows.length} authorized items.`;if(!selected.length){const li=document.createElement('li');li.textContent='No matching items.';rows.append(li);return;}
  const fragment=document.createDocumentFragment();for(const row of selected){const li=document.createElement('li'),heading=document.createElement('h3');heading.textContent=titles[row.category];li.append(heading);paragraph(li,'Occurred UTC: '+row.occurredAt);paragraph(li,[row.pinned?'Pinned':'Not pinned',row.urgent?'Urgent':'Not urgent'].join(' · '));paragraph(li,row.readAt?'Read UTC: '+row.readAt:'Unread');paragraph(li,row.acknowledgedAt?'Acknowledged UTC: '+row.acknowledgedAt:'Not acknowledged');
    const actions=document.createElement('div');actions.className='actions';
    function button(label:string,action:Action){const btn=document.createElement('button');btn.type='button';btn.textContent=label;btn.disabled=busy;btn.addEventListener('click',()=>{if(current===observed&&li.isConnected&&li.parentNode===rows&&!busy)void perform(observed,row,action);});actions.append(btn);}
    if(row.readAt===null)button('Mark read','mark-read');if(row.acknowledgedAt===null)button('Acknowledge','acknowledge');li.append(actions);fragment.append(li);
  }rows.append(fragment);
}
function conceal(){current=null;filter.value='all';category.value='all';render();}
async function refresh(){if(busy)return;busy=true;current=null;message('Loading inbox.');render();try{current=parseState(await request());message('Inbox loaded.');}catch{conceal();message('Inbox unavailable. Reload to check access.');}finally{busy=false;render();if(!current)reload.focus();}}
async function perform(observed:State,row:Row,action:Action){if(busy||current!==observed)return;busy=true;current=null;message('Updating inbox.');render();try{const next=parseState(await request(parseAction({snapshotId:observed.snapshotId,token:row.token,action})));if(next.snapshotId===observed.snapshotId)throw new Error('Unavailable');current=next;message('Inbox updated.');}catch(error){conceal();message(error instanceof Failure?error.kind==='conflict'?'Inbox changed. Reload before acting.':error.kind==='forbidden'?'Inbox unavailable. Reload to check access.':'Action refused. Reload inbox.':'Action outcome unknown. Reload inbox.');}finally{busy=false;render();reload.focus();}}
filter.addEventListener('change',()=>{if(!busy)render();});category.addEventListener('change',()=>{if(!busy)render();});reload.addEventListener('click',()=>void refresh());void refresh();
