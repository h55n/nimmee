const form=document.getElementById("range"),status=document.getElementById("status"),results=document.getElementById("results"),download=document.getElementById("download");
const previewButton=form.querySelector("button[type=submit]"),startInput=form.elements.start;
let revision=0,controller=null,preview=null,closed=false,online=navigator.onLine;
const offlineMessage="Offline. Reconnect and preview the report again.",restoredMessage="Connection restored. Preview the report again.",changedMessage="Date range changed. Preview the report again.";
function available(){return !closed&&online&&navigator.onLine}
function focusRange(){startInput.focus()}
function syncControls(){const focused=document.activeElement;previewButton.disabled=!available();download.disabled=!available()||preview===null;if((focused===previewButton&&previewButton.disabled)||(focused===download&&download.disabled))focusRange()}
const CSV_HEADER="record,provider,state,window_start,window_end,as_of,metric,unit,value";
const fail=()=>{throw Error("Unavailable")};
function requireValue(ok){if(!ok)fail()}
function day(value){
  requireValue(typeof value==="string"&&/^\d{4}-\d{2}-\d{2}(?![\s\S])/u.test(value));
  const n=new Date(value+"T00:00:00Z");
  requireValue(Number.isFinite(n.getTime())&&n.toISOString().slice(0,10)===value);
  return n.getTime();
}
function range(){
  const start=form.elements.start.value,end=form.elements.end.value,days=(day(end)-day(start))/86400000;
  requireValue(days>=1&&days<=93);return {start,end};
}
function clear(){
  const focused=results.contains(document.activeElement);preview=null;results.hidden=true;syncControls();if(focused)focusRange();
  for(const id of ["preview-range","preview-date","preview-rows"])document.getElementById(id).replaceChildren();
}
function invalidate(){
  revision++;controller?.abort();controller=null;clear();
}
function show(d){
  document.getElementById("preview-range").textContent=d.start+" to "+d.end+" (end exclusive)";
  document.getElementById("preview-date").textContent=d.asOf;
  document.getElementById("preview-rows").textContent=String(d.rows);
  results.hidden=false;syncControls();
}
async function readBounded(response,signal,type,cap){
  requireValue(response.status===200&&response.headers.get("content-type")===type&&response.headers.get("content-encoding")===null&&response.headers.get("trailer")===null&&response.headers.get("transfer-encoding")===null&&response.body);
  const length=response.headers.get("content-length");requireValue(length!==null&&/^(0|[1-9]\d{0,5})(?![\s\S])/u.test(length)&&Number(length)<=cap);
  const reader=response.body.getReader(),decoder=new TextDecoder("utf-8",{fatal:true,ignoreBOM:true});
  let total=0,text="",complete=false;
  try{
    for(;;){
      signal.throwIfAborted();const {done,value}=await reader.read();
      if(done){complete=true;break}
      total+=value.byteLength;requireValue(total<=cap);text+=decoder.decode(value,{stream:true});
    }
    signal.throwIfAborted();text+=decoder.decode();requireValue(total===Number(length));return text;
  }finally{if(!complete)void reader.cancel().catch(()=>{});reader.releaseLock()}
}
function validatePreview(raw,{start,end}){
  const d=JSON.parse(raw);
  requireValue(d&&Object.getPrototypeOf(d)===Object.prototype&&Object.keys(d).length===4&&["start","end","asOf","rows"].every(k=>Object.hasOwn(d,k))&&JSON.stringify(d)===raw);
  requireValue(d.start===start&&d.end===end&&Number.isSafeInteger(d.rows)&&d.rows>=1&&d.rows<=256);day(d.asOf);return d;
}
function validateCsv(raw,selected){
  requireValue(raw.endsWith("\r\n"));
  const lines=raw.slice(0,-2).split("\r\n");
  requireValue(lines[0]===CSV_HEADER&&lines.length>=2&&lines.length<=257);
  const providers=new Set(["Synthetic","Synthetic secondary"]),hold=new Set(["held","unknown"]),rMetrics=["count","included","prepaid","risk","reported"],hMetrics=["count","included","prepaid","maximum"];
  const groups=new Map();let observedAsOf;
  const wMetrics=["balance","held","available"],aMetrics=["included_limit","included_used","included_held","prepaid_limit","prepaid_used","prepaid_held"];
  const groupKey=(record,provider,state)=>JSON.stringify([record,provider,state]);
  function windowStamp(value){
    const match=/^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})(?:\.(\d{1,6}))?\+00(?![\s\S])/u.exec(value);
    requireValue(match);
    const [,date,clock,fraction=""]=match,d=day(date),n=Date.parse(date+"T"+clock+"Z");
    requireValue(Number.isFinite(n)&&n>=d&&n<d+86400000&&new Date(n).toISOString().slice(0,19)===date+"T"+clock);return BigInt(n)*1000n+BigInt(fraction.padEnd(6,"0"));
  }
  for(const line of lines.slice(1)){
    const cells=line.split(",");
    requireValue(cells.length===9&&cells.slice(0,8).every(c=>/^[A-Za-z0-9_ .:+-]{0,96}(?![\s\S])/u.test(c)&&!/^\s*[=+\-@]/u.test(c)&&c===c.trim()));
    const [record,provider,state,from,to,asOf,metric,unit,value]=cells;

    const clock=BigInt(day(asOf))*1000n;requireValue(observedAsOf===undefined||observedAsOf===asOf);observedAsOf=asOf;
    requireValue(unit===(metric==="count"?"count":"micro_usd")&&/^(0|[1-9]\d{0,41})(?![\s\S])/u.test(value));
    if(record==="realized"||record==="reservation"||record==="total"){
      requireValue(from===selected.start&&to===selected.end);
      if(record==="realized")requireValue(providers.has(provider)&&state===""&&rMetrics.includes(metric));
      if(record==="reservation")requireValue(providers.has(provider)&&hold.has(state)&&hMetrics.includes(metric));
      if(record==="total")requireValue(provider===""&&(state==="realized"?rMetrics.includes(metric):hold.has(state)&&hMetrics.includes(metric)));
    }else if(record==="wallet")requireValue(provider===""&&state===""&&from===""&&to===""&&wMetrics.includes(metric));
    else if(record==="allowance")requireValue(provider===""&&["week","month"].includes(state)&&windowStamp(from)<=clock&&windowStamp(to)>clock&&aMetrics.includes(metric));
    else fail();
    const key=groupKey(record,provider,state),previous=groups.get(key);
    const group=previous??{record,provider,state,from,to,values:new Map()};
    requireValue(group.from===from&&group.to===to&&!group.values.has(metric));
    group.values.set(metric,BigInt(value));groups.set(key,group);
  }
  function group(record,provider,state,keys){
    const g=groups.get(groupKey(record,provider,state));requireValue(g);complete(g,keys);return g;
  }
  function complete(g,keys){requireValue(g.values.size===keys.length&&keys.every(k=>g.values.has(k)))}
  function sum(g,keys){return keys.reduce((n,k)=>n+g.values.get(k),0n)}
  function money(g,kind){
    const v=g.values;
    if(kind==="realized")requireValue(sum(g,["included","prepaid","risk"])===v.get("reported"));
    else requireValue(sum(g,["included","prepaid"])===v.get("maximum"));
  }
  for(const g of groups.values()){
    if(g.record==="realized"||g.record==="reservation"){
      complete(g,g.record==="realized"?rMetrics:hMetrics);
      requireValue(g.values.get("count")>0n);money(g,g.record);
    }
  }
  for(const state of ["realized","held","unknown"]){
    const keys=state==="realized"?rMetrics:hMetrics;
    const total=group("total","",state,keys);money(total,state);
    const contributors=[...groups.values()].filter(g=>state==="realized"?g.record==="realized":g.record==="reservation"&&g.state===state);
    for(const key of keys)requireValue(contributors.reduce((n,g)=>n+g.values.get(key),0n)===total.values.get(key));
  }
  const wallet=group("wallet","","",wMetrics);requireValue(sum(wallet,["held","available"])===wallet.values.get("balance"));
  for(const state of ["week","month"]){
    const window=group("allowance","",state,aMetrics),from=windowStamp(window.from),to=windowStamp(window.to);
    for(const kind of ["included","prepaid"])requireValue(sum(window,[kind+"_used",kind+"_held"])<=window.values.get(kind+"_limit"));
    if(state==="week")requireValue(new Date(Number(from/1000n)).getUTCDay()===1&&from===BigInt(day(window.from.slice(0,10)))*1000n&&to-from===604800000000n&&["prepaid_limit","prepaid_used","prepaid_held"].every(k=>window.values.get(k)===0n));
  }
}
function save(raw){
  const objectURL=URL.createObjectURL(new Blob([raw],{type:"text/csv; charset=utf-8"}));
  const a=document.createElement("a");a.href=objectURL;a.download="nimmee-usage.csv";a.hidden=true;document.body.append(a);
  try{a.click()}finally{a.remove();setTimeout(()=>URL.revokeObjectURL(objectURL),0)}
}
async function load(mode){
  if(closed)return;
  if(!available()){invalidate();status.textContent=offlineMessage;return}
  let selected;
  try{selected=range()}catch{invalidate();status.textContent="Choose a valid UTC date range of 1–93 days.";return}
  if(mode==="export"&&(!preview||preview.start!==selected.start||preview.end!==selected.end)){invalidate();status.textContent="Preview the current date range before downloading.";return}
  invalidate();const mine=revision,request=new AbortController();controller=request;
  const sameRange=()=>form.elements.start.value===selected.start&&form.elements.end.value===selected.end;
  const current=()=>available()&&mine===revision&&controller===request&&sameRange();
  const timer=setTimeout(()=>request.abort(),12000);
  status.textContent=mode==="preview"?"Loading report preview…":"Reading current CSV…";
  try{
    const response=await fetch("/fixture/"+mode+"?"+new URLSearchParams(selected),{signal:request.signal,cache:"no-store",redirect:"error",credentials:"same-origin"});
    if(mode==="export")requireValue(response.headers.get("content-disposition")==='attachment; filename="nimmee-usage.csv"');
    const raw=await readBounded(response,request.signal,mode==="preview"?"application/json; charset=utf-8":"text/csv; charset=utf-8",mode==="preview"?1024:100000);
    if(mode==="preview"){
      const data=validatePreview(raw,selected);request.signal.throwIfAborted();if(!current())return;
      preview=data;show(data);status.textContent="Report preview loaded. Download CSV to read fresh values.";
    }else{
      validateCsv(raw,selected);request.signal.throwIfAborted();if(!current())return;
      save(raw);status.textContent="CSV download requested. Preview again for another download.";
    }
  }catch{
    if(!current())return;
    clear();status.textContent="Report unavailable. Check current access or connection and preview again.";
  }finally{clearTimeout(timer);if(controller===request){controller=null;if(mine===revision&&!closed){if(!available()){clear();status.textContent=offlineMessage;}else if(!sameRange()){clear();status.textContent=changedMessage;}}}}
}
form.addEventListener("submit",e=>{e.preventDefault();void load("preview")});
function rangeChanged(){invalidate();status.textContent=available()?changedMessage:offlineMessage}
form.addEventListener("input",rangeChanged);
form.addEventListener("change",rangeChanged);
download.addEventListener("click",()=>void load("export"));
function connectionChanged(){online=navigator.onLine;if(closed){syncControls();return}invalidate();status.textContent=available()?restoredMessage:offlineMessage}
window.addEventListener("offline",connectionChanged);
window.addEventListener("online",connectionChanged);
window.addEventListener("pagehide",()=>{closed=true;invalidate();status.textContent="Preview the current report again."});
window.addEventListener("pageshow",event=>{const fresh=closed||event.persisted||online!==navigator.onLine;closed=false;online=navigator.onLine;if(fresh){invalidate();status.textContent=available()?restoredMessage:offlineMessage;}else{syncControls();if(!available())status.textContent=offlineMessage;}});
syncControls();if(!available())status.textContent=offlineMessage;
