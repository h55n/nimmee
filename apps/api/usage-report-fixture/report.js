const form=document.querySelector("#range"),status=document.querySelector("#status"),results=document.querySelector("#results");
const view=form.querySelector("button[type=submit]"),offlineMessage="Offline. Reconnect, then view usage again.",onlineMessage="Connection restored. View usage again.",changedMessage="Date range changed. View usage again.";
let generation=0,controller=null,closed=false,online=navigator.onLine;
function available(){return !closed&&online&&navigator.onLine}
function focusRange(){form.elements.start.focus()}
function syncView(){const focused=document.activeElement===view;view.disabled=!available();if(view.disabled&&focused)focusRange()}
function invalidate(){generation++;controller?.abort();controller=null;clear()}
function connectionChanged(){online=navigator.onLine;if(closed){syncView();return}invalidate();syncView();status.textContent=available()?onlineMessage:offlineMessage}
function clear(){
  const focused=results.contains(document.activeElement);results.hidden=true;if(focused)focusRange();
  for(const id of ["realized","reservations","funding","asof"]) document.getElementById(id).replaceChildren();
}
const providerLabels=new Set(["Synthetic","Synthetic secondary"]);
const maxReportBytes=100000;
function requireValue(ok){if(!ok)throw Error("Unavailable")}
function exact(value,keys){
  requireValue(value!==null&&typeof value==="object"&&!Array.isArray(value)&&Object.getPrototypeOf(value)===Object.prototype);
  const actual=Reflect.ownKeys(value);
  requireValue(actual.length===keys.length&&keys.every(k=>Object.hasOwn(value,k)&&Object.getOwnPropertyDescriptor(value,k)?.enumerable===true&&Object.hasOwn(Object.getOwnPropertyDescriptor(value,k),"value")));
}
function integer(value){
  requireValue(typeof value==="string"&&/^(0|[1-9]\d{0,41})(?![\s\S])/u.test(value));
  return BigInt(value);
}
function day(value){
  requireValue(typeof value==="string"&&/^\d{4}-\d{2}-\d{2}(?![\s\S])/u.test(value));
  const instant=new Date(value+"T00:00:00Z");
  requireValue(Number.isFinite(instant.getTime())&&instant.toISOString().slice(0,10)===value);
  return instant.getTime();
}
function time(value){
  requireValue(typeof value==="string");
  const match=/^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})(?:\.(\d{1,6}))?\+00(?![\s\S])/u.exec(value);
  requireValue(match);
  const [,date,clock,fraction=""]=match,base=day(date),millis=Date.parse(date+"T"+clock+"Z");
  requireValue(Number.isFinite(millis)&&base<=millis&&millis<base+86400000&&new Date(millis).toISOString().slice(0,19)===date+"T"+clock);
  return BigInt(millis)*1000n+BigInt(fraction.padEnd(6,"0"));
}
function validateTotals(rows,keys,total){
  exact(total,keys);
  for(const key of keys)requireValue(rows.reduce((n,row)=>n+integer(row[key]),0n)===integer(total[key]));
}
function validateReport(d,start,end){
  exact(d,["start","end","asOf","realized","reservations","wallet","allowances","realizedTotal","heldTotal","unknownTotal"]);
  requireValue(d.start===start&&d.end===end&&day(end)-day(start)>=86400000&&day(end)-day(start)<=93*86400000);
  const clock=BigInt(day(d.asOf))*1000n;
  const realizedKeys=["count","included","prepaid","risk","reported"],holdKeys=["count","included","prepaid","maximum"];
  requireValue(Array.isArray(d.realized)&&d.realized.length<=100&&Array.isArray(d.reservations)&&d.reservations.length<=100);
  const realizedProviders=new Set(),reservations=new Set();
  for(const row of d.realized){
    exact(row,["provider",...realizedKeys]); requireValue(providerLabels.has(row.provider)&&!realizedProviders.has(row.provider));
    realizedProviders.add(row.provider);
    requireValue(integer(row.count)>0n&&integer(row.included)+integer(row.prepaid)+integer(row.risk)===integer(row.reported));
  }
  for(const row of d.reservations){
    exact(row,["provider","state",...holdKeys]);
    requireValue(providerLabels.has(row.provider)&&(row.state==="held"||row.state==="unknown")&&!reservations.has(row.provider+":"+row.state));
    reservations.add(row.provider+":"+row.state);
    requireValue(integer(row.count)>0n&&integer(row.included)+integer(row.prepaid)===integer(row.maximum));
  }
  validateTotals(d.realized,realizedKeys,d.realizedTotal);
  validateTotals(d.reservations.filter(r=>r.state==="held"),holdKeys,d.heldTotal);
  validateTotals(d.reservations.filter(r=>r.state==="unknown"),holdKeys,d.unknownTotal);
  exact(d.wallet,["balance","held","available"]);requireValue(integer(d.wallet.balance)===integer(d.wallet.held)+integer(d.wallet.available));
  requireValue(Array.isArray(d.allowances)&&d.allowances.length===2);
  const kinds=new Set();
  for(const row of d.allowances){
    exact(row,["kind","starts","ends","included_limit","included_used","included_held","prepaid_limit","prepaid_used","prepaid_held"]);
    requireValue((row.kind==="week"||row.kind==="month")&&!kinds.has(row.kind));kinds.add(row.kind);
    const a=time(row.starts),b=time(row.ends);requireValue(a<=clock&&clock<b);
    for(const key of ["included","prepaid"])requireValue(integer(row[key+"_used"])+integer(row[key+"_held"])<=integer(row[key+"_limit"]));
    if(row.kind==="week"){
      requireValue(new Date(Number(a/1000n)).getUTCDay()===1&&a===BigInt(day(row.starts.slice(0,10)))*1000n&&b-a===604800000000n);
      requireValue(["prepaid_limit","prepaid_used","prepaid_held"].every(k=>integer(row[k])===0n));
    }
  }
  return d;
}
async function readBounded(response,signal){
  requireValue(response.status===200&&response.headers.get("content-type")==="application/json; charset=utf-8"&&response.headers.get("content-encoding")===null&&response.headers.get("transfer-encoding")===null&&response.headers.get("trailer")===null&&response.body!==null);
  const advertised=response.headers.get("content-length");
  requireValue(advertised!==null&&/^(0|[1-9]\d{0,5})(?![\s\S])/u.test(advertised)&&Number(advertised)<=maxReportBytes);
  const reader=response.body.getReader(),decoder=new TextDecoder("utf-8",{fatal:true,ignoreBOM:true});
  let bytes=0,text="",complete=false;
  try{
    while(true){
      signal.throwIfAborted();
      const {done,value}=await reader.read();
      if(done){complete=true;break}
      bytes+=value.byteLength;requireValue(bytes<=maxReportBytes);
      text+=decoder.decode(value,{stream:true});
    }
    signal.throwIfAborted();
    text+=decoder.decode();
    requireValue(bytes===Number(advertised));const parsed=JSON.parse(text);requireValue(JSON.stringify(parsed)===text);return parsed;
  }finally{
    if(!complete)void reader.cancel().catch(()=>{});reader.releaseLock();
  }
}
function currency(value){
  if(typeof value!=="string"||!/^(0|[1-9]\d{0,42})(?![\s\S])/u.test(value))throw Error("Unavailable");
  const units=BigInt(value);
  return "$"+(units/1000000n).toString()+"."+(units%1000000n).toString().padStart(6,"0");
}
function table(parent, caption, columns, rows){
  const wrap=document.createElement("div");wrap.className="table-wrap";wrap.tabIndex=0;
  wrap.setAttribute("role","region");wrap.setAttribute("aria-label",caption);
  const t=document.createElement("table"),c=t.createCaption();c.textContent=caption;
  const header=t.createTHead().insertRow();
  columns.forEach(name=>{const th=document.createElement("th");th.scope="col";th.textContent=name;header.append(th)});
  const body=t.createTBody();
  for(const row of rows){
    const tr=body.insertRow();
    row.forEach((value,index)=>{
      const cell=index===0?document.createElement("th"):document.createElement("td");
      if(index===0)cell.scope="row";
      cell.textContent=value;tr.append(cell);
    });
  }
  wrap.append(t);parent.append(wrap);
}
const amountKeys=["included","prepaid","risk","reported"];
const holdKeys=["included","prepaid","maximum"];
const values=(x,keys)=>keys.map(k=>currency(x[k]));
function remaining(row,key){return currency((integer(row[key+"_limit"])-integer(row[key+"_used"])-integer(row[key+"_held"])).toString())}
function render(d){
  const realized=document.querySelector("#realized"),reservations=document.querySelector("#reservations"),funding=document.querySelector("#funding");
  if(!d.realized.length){const p=document.createElement("p");p.textContent="No settled usage in this range.";realized.append(p)}
  table(realized,"Realized usage (USD)",["Provider","Settlements","Included","Prepaid","Operator risk","Reported"],
    [...d.realized.map(r=>[r.provider,r.count,...values(r,amountKeys)]),["Total",d.realizedTotal.count,...values(d.realizedTotal,amountKeys)]]);
  if(!d.reservations.length){const p=document.createElement("p");p.textContent="No unresolved reservations created in this range.";reservations.append(p)}
  table(reservations,"Unresolved reservations (USD)",["Provider","State","Reservations","Included","Prepaid","Maximum"],
    [...d.reservations.map(r=>[r.provider,r.state,r.count,...values(r,holdKeys)]),["Total","held",d.heldTotal.count,...values(d.heldTotal,holdKeys)],["Total","unknown",d.unknownTotal.count,...values(d.unknownTotal,holdKeys)]]);
  document.querySelector("#asof").textContent="Current ledger snapshot at fixture clock "+d.asOf+" 00:00:00 UTC.";
  table(funding,"Prepaid wallet (USD)",["Funding","Balance","Held","Available"],[["Prepaid",...values(d.wallet,["balance","held","available"])]]);
  table(funding,"Active allowance windows (USD)",["Window","Start UTC","End / reset UTC","Included limit","Included used","Included reserved","Included remaining","Prepaid limit","Prepaid used","Prepaid reserved","Prepaid remaining"],
    d.allowances.map(r=>[r.kind,r.starts,r.ends,...values(r,["included_limit","included_used","included_held"]),remaining(r,"included"),...(r.kind==="week"?["Not applicable","Not applicable","Not applicable","Not applicable"]:[...values(r,["prepaid_limit","prepaid_used","prepaid_held"]),remaining(r,"prepaid")])]));
}
async function load(){
  if(closed)return;
  if(!available()){invalidate();syncView();status.textContent=offlineMessage;return}
  const start=form.elements.start.value,end=form.elements.end.value;
  try{requireValue(day(end)-day(start)>=86400000&&day(end)-day(start)<=93*86400000)}catch{invalidate();status.textContent="Choose a valid UTC date range of 1–93 days.";return}
  invalidate();const mine=generation,request=new AbortController();controller=request;
  const sameRange=()=>form.elements.start.value===start&&form.elements.end.value===end;
  const current=()=>available()&&mine===generation&&controller===request&&sameRange();
  const timer=setTimeout(()=>request.abort(),12000);
  status.textContent="Loading usage report…";
  try{
    const response=await fetch("/report?"+new URLSearchParams({start,end}),{signal:request.signal,cache:"no-store",redirect:"error",credentials:"same-origin"});
    const data=validateReport(await readBounded(response,request.signal),start,end);
    request.signal.throwIfAborted();if(!current())return;
    render(data);results.hidden=false;status.textContent="Usage report loaded.";
  }catch{
    if(!current())return;
    clear();status.textContent="Usage report unavailable. Check the range or current access and try again.";
  }finally{clearTimeout(timer);if(controller===request){controller=null;if(mine===generation&&!closed){if(!available()){clear();syncView();status.textContent=offlineMessage;}else if(!sameRange()){clear();status.textContent=changedMessage;}}}}
}
form.addEventListener("submit",e=>{e.preventDefault();void load()});
function rangeChanged(){invalidate();status.textContent=available()?changedMessage:offlineMessage}
form.addEventListener("input",rangeChanged);form.addEventListener("change",rangeChanged);
window.addEventListener("pagehide",()=>{closed=true;invalidate();syncView();status.textContent="View the current report again."});
window.addEventListener("pageshow",event=>{const restored=closed||event.persisted;closed=false;if(restored||online!==navigator.onLine)connectionChanged();else syncView()});
window.addEventListener("offline",connectionChanged);
window.addEventListener("online",connectionChanged);
syncView();if(!online)status.textContent=offlineMessage;
