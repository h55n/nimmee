const form=document.querySelector("#range"),status=document.querySelector("#status"),results=document.querySelector("#results");
let generation=0, controller=null;
function clear(){
  results.hidden=true;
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
  requireValue(typeof value==="string"&&/^(0|[1-9]\d{0,41})$/.test(value));
  return BigInt(value);
}
function day(value){
  requireValue(typeof value==="string"&&/^\d{4}-\d{2}-\d{2}$/.test(value));
  const instant=new Date(value+"T00:00:00Z");
  requireValue(Number.isFinite(instant.getTime())&&instant.toISOString().slice(0,10)===value);
  return instant.getTime();
}
function time(value){
  requireValue(typeof value==="string"&&/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d{1,6})?\+00$/.test(value));
  const [date,clock]=value.split(" ");
  const millis=Date.parse(date+"T"+clock.replace(/\+00$/,"Z"));
  requireValue(Number.isFinite(millis)&&day(date)<=millis&&millis<day(date)+86400000);
  return millis;
}
function validateTotals(rows,keys,total){
  exact(total,keys);
  for(const key of keys)requireValue(rows.reduce((n,row)=>n+integer(row[key]),0n)===integer(total[key]));
}
function validateReport(d,start,end){
  exact(d,["start","end","asOf","realized","reservations","wallet","allowances","realizedTotal","heldTotal","unknownTotal"]);
  requireValue(d.start===start&&d.end===end&&day(end)-day(start)>=86400000&&day(end)-day(start)<=93*86400000);
  const clock=day(d.asOf);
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
      requireValue(new Date(a).getUTCDay()===1&&a===day(row.starts.slice(0,10))&&b-a===7*86400000);
      requireValue(["prepaid_limit","prepaid_used","prepaid_held"].every(k=>integer(row[k])===0n));
    }
  }
  return d;
}
async function readBounded(response,signal){
  requireValue(response.ok&&response.headers.get("content-type")==="application/json; charset=utf-8"&&response.body!==null);
  const advertised=response.headers.get("content-length");
  if(advertised!==null)requireValue(/^(0|[1-9]\d{0,5})$/.test(advertised)&&Number(advertised)<=maxReportBytes);
  const reader=response.body.getReader(),decoder=new TextDecoder("utf-8",{fatal:true});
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
    return JSON.parse(text);
  }finally{
    if(!complete)void reader.cancel().catch(()=>{});
  }
}
function currency(value){
  if(typeof value!=="string"||!/^(0|[1-9]\d{0,42})$/.test(value))throw Error("Unavailable");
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
  table(funding,"Active allowance windows (USD)",["Window","Start UTC","End UTC","Included limit","Included used","Included reserved","Prepaid limit","Prepaid used","Prepaid reserved"],
    d.allowances.map(r=>[r.kind,r.starts,r.ends,...values(r,["included_limit","included_used","included_held"]),...(r.kind==="week"?["Not applicable","Not applicable","Not applicable"]:values(r,["prepaid_limit","prepaid_used","prepaid_held"]))]));
}
async function load(){
  const mine=++generation;controller?.abort();const request=new AbortController();controller=request;
  const timer=setTimeout(()=>request.abort(),12000);
  clear();status.textContent="Loading usage report…";
  const start=form.elements.start.value,end=form.elements.end.value;
  try{
    const response=await fetch("/report?"+new URLSearchParams({start,end}),{signal:request.signal,cache:"no-store"});
    const data=validateReport(await readBounded(response,request.signal),start,end);
    if(mine!==generation)return;
    render(data);results.hidden=false;status.textContent="Usage report loaded.";
  }catch(e){
    if(mine!==generation)return;
    clear();status.textContent="Usage report unavailable. Check the range or current access and try again.";
  }finally{clearTimeout(timer)}
}
form.addEventListener("submit",e=>{e.preventDefault();void load()});
form.addEventListener("input",()=>{generation++;controller?.abort();clear();status.textContent="Date range changed. View usage again."});
window.addEventListener("pagehide",()=>{generation++;controller?.abort();clear()});
void load();
