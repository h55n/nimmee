const by=id=>document.getElementById(id);
const [open,close,refresh,history,title,rows,older,detail,detailTitle,fields,status]=
  ['open','close','refresh','history','history-title','rows','older','detail','detail-title','fields','status'].map(by);
let active, next=null;
const exact=(v,keys)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const integer=(v,min,max=Number.MAX_SAFE_INTEGER)=>Number.isSafeInteger(v)&&v>=min&&v<=max;
const opaque=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const utc=v=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(v)&&!Number.isNaN(Date.parse(v))&&new Date(v).toISOString()===v;
const time=v=>typeof v==='string'&&/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(v);
function occurrence(v,withHandle=false){
  const skipped=v?.kind==='skipped',keys=skipped?['kind','revision','firstDueAt','throughAt','recordedAt']:['kind','revision','dueAt','recordedAt'];
  if(withHandle)keys.push('handle');
  return exact(v,keys)&&(skipped||v.kind==='queued'||v.kind==='late')&&integer(v.revision,1)&&utc(v.recordedAt)&&
    (skipped?utc(v.firstDueAt)&&utc(v.throughAt)&&v.firstDueAt<=v.throughAt&&v.throughAt<=v.recordedAt:utc(v.dueAt)&&v.dueAt<=v.recordedAt)&&
    (!withHandle||opaque(v.handle));
}
function ruleText(r){
  if(exact(r,['kind','anchorUtc','everySeconds'])&&r.kind==='interval'&&utc(r.anchorUtc)&&integer(r.everySeconds,1))return 'Every '+r.everySeconds+' seconds from '+r.anchorUtc;
  if(exact(r,['kind','date','time'])&&r.kind==='once'&&typeof r.date==='string'&&utc(r.date+'T00:00:00.000Z')&&time(r.time))return 'Once on '+r.date+' at '+r.time;
  if(exact(r,['kind','isoWeekday','time'])&&r.kind==='weekly'&&integer(r.isoWeekday,1,7)&&time(r.time))return 'Weekly · ISO weekday '+r.isoWeekday+' at '+r.time;
  if(exact(r,['kind','day','time'])&&r.kind==='monthly'&&integer(r.day,1,31)&&time(r.time))return 'Monthly · day '+r.day+' at '+r.time;
  if(exact(r,['kind','time'])&&r.kind==='last-day'&&time(r.time))return 'Monthly · last day at '+r.time;
  if(exact(r,['kind','month','day','time'])&&r.kind==='annual'&&integer(r.month,1,12)&&integer(r.day,1,[31,29,31,30,31,30,31,31,30,31,30,31][r.month-1])&&time(r.time))return 'Annual · month '+r.month+', day '+r.day+' at '+r.time;
  return null;
}
function policyText(p){
  if(exact(p,['kind'])&&p.kind==='skip')return 'Skip missed occurrences';
  if(exact(p,['kind','graceSeconds'])&&p.kind==='latest'&&integer(p.graceSeconds,30,604800))return 'Latest within '+p.graceSeconds+' seconds';
  if(exact(p,['kind','graceSeconds','limit'])&&p.kind==='catch-up'&&integer(p.graceSeconds,30,604800)&&integer(p.limit,1,16))return 'Catch up at most '+p.limit+' within '+p.graceSeconds+' seconds';
  return null;
}
function clearDetail(){detail.hidden=true;fields.replaceChildren();}
function clear(){active?.abort();active=undefined;next=null;rows.replaceChildren();older.hidden=true;clearDetail();}
function hide(moveFocus=true){clear();history.hidden=true;open.hidden=false;status.textContent='History closed.';if(moveFocus)open.focus();}
function describe(item){return item.kind==='skipped'?'Skipped span · '+item.firstDueAt+' through '+item.throughAt:
  (item.kind==='late'?'Late':'Queued')+' · '+item.dueAt;}
function field(name,value){const dt=document.createElement('dt'),dd=document.createElement('dd');dt.textContent=name;dd.textContent=value;fields.append(dt,dd);}
async function boundedReply(response){
  if(!response.body)throw Error();
  const reader=response.body.getReader(),bytes=new Uint8Array(8192);let size=0;
  try{
    for(;;){
      const part=await reader.read();if(part.done)break;
      if(!(part.value instanceof Uint8Array)||size+part.value.byteLength>bytes.length)throw Error();
      bytes.set(part.value,size);size+=part.value.byteLength;
    }
    return JSON.parse(new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes.subarray(0,size)));
  }finally{void reader.cancel().catch(()=>{});reader.releaseLock();}
}
async function request(path,mode,expected){
  const previous=active;previous?.abort();clearDetail();
  if(mode==='page'){rows.replaceChildren();older.hidden=true;next=null;}
  const controller=new AbortController();active=controller;status.textContent='Loading history…';
  const timer=setTimeout(()=>controller.abort(),5000);
  try{
    const response=await fetch(path,{cache:'no-store',redirect:'error',signal:controller.signal});
    if(!response.ok||response.headers.get('Content-Type')!=='application/json; charset=utf-8')throw Error();
    const value=await boundedReply(response);
    if(active!==controller||history.hidden)return;
    if(controller.signal.aborted)throw Error();
    if(mode==='page'){
      if(!exact(value,['kind','rows','next'])||value.kind!=='page'||!Array.isArray(value.rows)||value.rows.length>2||
        !value.rows.every(v=>occurrence(v,true))||new Set(value.rows.map(v=>v.handle)).size!==value.rows.length||
        !(value.next===null||(opaque(value.next)&&value.rows.length===2)))throw Error();
      for(const item of value.rows){
        const li=document.createElement('li'),desc=document.createElement('span'),recorded=document.createElement('small'),button=document.createElement('button');
        desc.textContent=describe(item);recorded.textContent='Recorded '+item.recordedAt+' · Revision '+item.revision;
        button.textContent='Review original schedule';button.type='button';button.addEventListener('click',()=>{
          if(button.isConnected&&!history.hidden){button.disabled=true;void request('/fixture/occurrence/'+item.handle,'detail',item);}
        });
        li.append(desc,recorded,button);rows.append(li);
      }
      next=value.next;older.hidden=next===null;status.textContent=value.rows.length?'Occurrence history loaded.':'No recorded occurrences.';
      title.focus();
    }else{
      const s=value?.schedule;
      if(!exact(value,['kind','occurrence','schedule'])||value.kind!=='detail'||!occurrence(value.occurrence)||
        !expected||Object.keys(value.occurrence).some(k=>value.occurrence[k]!==expected[k])||
        !exact(s,['rule','timeZone','missed'])||typeof s.timeZone!=='string'||s.timeZone.length>100||!/^[A-Za-z0-9_+./-]+$/.test(s.timeZone)||
        /^[+-]/.test(s.timeZone)||!ruleText(s.rule)||!policyText(s.missed))throw Error();
      field('Occurrence',describe(value.occurrence));field('Recorded UTC',value.occurrence.recordedAt);
      field('Original revision',String(value.occurrence.revision));field('Original rule',ruleText(s.rule));
      field('Original time zone',s.timeZone);field('Original missed policy',policyText(s.missed));
      detail.hidden=false;status.textContent='Original schedule loaded.';detailTitle.focus();
    }
  }catch{if(active===controller){clear();status.textContent='History unavailable. Refresh to try again.';refresh.focus();}}
  finally{clearTimeout(timer);if(active===controller)active=undefined;}
}
function show(){clear();history.hidden=false;open.hidden=true;void request('/fixture/history','page');}
open.addEventListener('click',show);refresh.addEventListener('click',show);close.addEventListener('click',()=>hide());
older.addEventListener('click',()=>{if(next)void request('/fixture/history/'+next,'page');});
history.addEventListener('keydown',event=>{if(event.key==='Escape'){event.preventDefault();hide();}});
window.addEventListener('pagehide',()=>hide(false));
