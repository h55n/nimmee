const form=document.getElementById("range"),status=document.getElementById("status"),results=document.getElementById("results"),provider=document.getElementById("provider"),metrics=document.getElementById("metrics"),rows=document.getElementById("rows"),labels=["Synthetic","Synthetic secondary"],rKeys=["count","included","prepaid","risk","reported"],hKeys=["count","included","prepaid","maximum"];
const read=form.querySelector("button[type=submit]"),offlineMessage="Offline. Reconnect, then read usage status again.",onlineMessage="Connection restored. Read usage status again.";
let revision=0,controller=null,report=null,closed=false,online=navigator.onLine;
const fail=()=>{throw Error("Unavailable")};
function check(ok){if(!ok)fail()}
function day(value){check(typeof value==="string"&&/^\d{4}-\d{2}-\d{2}(?![\s\S])/u.test(value));const date=new Date(value+"T00:00:00Z");check(Number.isFinite(date.getTime())&&date.toISOString().slice(0,10)===value);return date.getTime()}
function range(){const start=form.elements.start.value,end=form.elements.end.value;const delta=day(end)-day(start);check(delta>=86400000&&delta<=93*86400000);return {start,end}}
function exact(v,keys){check(v!==null&&typeof v==="object"&&!Array.isArray(v)&&Object.getPrototypeOf(v)===Object.prototype&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k)));return v}
function amount(v){check(typeof v==="string"&&/^(0|[1-9][0-9]{0,41})(?![\s\S])/u.test(v));return BigInt(v)}
function money(v,keys){for(const k of keys)amount(v[k]);check(amount(v.included)+amount(v.prepaid)+(keys===rKeys?amount(v.risk):0n)===amount(v[keys===rKeys?"reported":"maximum"]));return v}
function total(rows,keys,claimed){money(exact(claimed,keys),keys);for(const k of keys)check(rows.reduce((n,row)=>n+amount(row[k]),0n)===amount(claimed[k]));return claimed}
function validate(raw,selected){
 const d=JSON.parse(raw);check(JSON.stringify(d)===raw);exact(d,["start","end","asOf","realized","reservations","realizedTotal","heldTotal","unknownTotal"]);
 check(d.start===selected.start&&d.end===selected.end);day(d.asOf);
 check(Array.isArray(d.realized)&&d.realized.length<=2&&Array.isArray(d.reservations)&&d.reservations.length<=4);
 const seen=new Set(),holds=new Set();
 for(const row of d.realized){exact(row,["provider",...rKeys]);check(labels.includes(row.provider)&&!seen.has(row.provider)&&amount(row.count)>0n);seen.add(row.provider);money(row,rKeys)}
 for(const row of d.reservations){exact(row,["provider","state",...hKeys]);check(labels.includes(row.provider)&&["held","unknown"].includes(row.state)&&!holds.has(row.provider+":"+row.state)&&amount(row.count)>0n);holds.add(row.provider+":"+row.state);money(row,hKeys)}
 total(d.realized,rKeys,d.realizedTotal);total(d.reservations.filter(x=>x.state==="held"),hKeys,d.heldTotal);total(d.reservations.filter(x=>x.state==="unknown"),hKeys,d.unknownTotal);return d
}
function usd(value){const n=BigInt(value),whole=(n/1000000n).toString().replace(/\B(?=(\d{3})+(?!\d))/g,","),fraction=(n%1000000n).toString().padStart(6,"0");return "$"+whole+"."+fraction}
function sum(list,key){return list.reduce((n,r)=>n+BigInt(r[key]),0n)}
function make(tag,text,cls){const e=document.createElement(tag);if(text!==undefined)e.textContent=text;if(cls)e.className=cls;return e}
function focusRange(){form.elements.start.focus()}
function hide(node){const focused=node.contains(document.activeElement);node.hidden=true;if(focused)focusRange()}
function clear(){report=null;hide(results);provider.replaceChildren(make("option","All providers"));provider.options[0].value="all";metrics.replaceChildren();rows.replaceChildren();document.getElementById("report-range").textContent="";document.getElementById("as-of").textContent=""}
function invalidate(){revision++;controller?.abort();controller=null;clear()}
function syncRead(){const focused=document.activeElement===read;read.disabled=closed||!online||!navigator.onLine;if(read.disabled&&focused)focusRange()}
function connectionChanged(){online=navigator.onLine;invalidate();syncRead();status.textContent=online?onlineMessage:offlineMessage}
function providerChart(title,list,key){
 const figure=make("figure",undefined,"provider-chart");figure.append(make("figcaption",title+" by provider"));
 if(list.length===0){figure.append(make("p","No records for this status.","provider-chart-empty"));return figure}
 const total=sum(list,key),items=make("ul",undefined,"provider-chart-list");
 for(const label of labels){
  const row=list.find(r=>r.provider===label);if(!row)continue;
  const part=BigInt(row[key]),item=make("li",undefined,"provider-share");
  item.append(make("span",label,"provider-share-name"),make("span",usd(part),"provider-share-value"));
  if(total===0n){item.append(make("span","No proportion","provider-share-percent"))}
  else{
   const basis=part*10000n/total,percent=basis===0n&&part>0n?"<0.01%":(basis/100n).toString()+"."+(basis%100n).toString().padStart(2,"0")+"%";
   const meter=make("meter",undefined,"provider-share-meter");meter.min=0;meter.max=10000;meter.value=Number(basis);meter.setAttribute("aria-hidden","true");
   item.append(make("span",percent,"provider-share-percent"),meter);
  }
  items.append(item);
 }
 figure.append(items);return figure;
}
function render(){
 if(!report)return;
 const chosen=provider.value,select=list=>list.filter(r=>chosen==="all"||r.provider===chosen);
 const realized=select(report.realized),held=select(report.reservations.filter(r=>r.state==="held")),unknown=select(report.reservations.filter(r=>r.state==="unknown"));
 metrics.replaceChildren();rows.replaceChildren();
 const groups=[["settled","Settled reported",realized,"reported"],["held","Pending held maximum",held,"maximum"],["unknown","Reconciling unknown maximum",unknown,"maximum"]];
 for(const [cls,title,list,key] of groups){const article=make("article",undefined,"metric "+cls);article.append(make("h3",title),make("strong",usd(sum(list,key)),"amount"),make("p",sum(list,"count").toString()+" records"),providerChart(title,list,key));metrics.append(article);
  for(const row of list){const tr=make("tr"),th=make("th",row.provider);th.scope="row";tr.append(th,make("td",title,"status-label "+cls),make("td",row.count),make("td",usd(row.included)),make("td",usd(row.prepaid)),make("td",cls==="settled"?usd(row.risk):"Not applicable"),make("td",usd(row[key])));rows.append(tr)}
 }
 const empty=rows.children.length===0;document.getElementById("empty").hidden=!empty;const table=document.getElementById("table-wrap");if(empty)hide(table);else table.hidden=false;
}
async function readBounded(response,signal){check(response.status===200&&response.headers.get("content-type")==="application/json; charset=utf-8"&&response.headers.get("content-encoding")===null&&response.headers.get("trailer")===null&&response.headers.get("transfer-encoding")===null&&response.body);const length=response.headers.get("content-length");check(length!==null&&/^(0|[1-9]\d{0,5})(?![\s\S])/u.test(length)&&Number(length)<=100000);const reader=response.body.getReader(),decoder=new TextDecoder("utf-8",{fatal:true,ignoreBOM:true});let total=0,text="",complete=false;try{for(;;){signal.throwIfAborted();const {done,value}=await reader.read();if(done){complete=true;break}total+=value.byteLength;check(total<=100000);text+=decoder.decode(value,{stream:true})}signal.throwIfAborted();text+=decoder.decode();check(total===Number(length));return text}finally{if(!complete)void reader.cancel().catch(()=>{});reader.releaseLock()}}
async function load(){
 if(closed)return;if(!online||!navigator.onLine){invalidate();syncRead();status.textContent=offlineMessage;return}let selected;try{selected=range()}catch{invalidate();status.textContent="Choose a valid UTC date range of 1–93 days.";return}
 invalidate();const mine=revision,request=new AbortController();controller=request;const current=()=>!closed&&online&&navigator.onLine&&revision===mine&&controller===request&&form.elements.start.value===selected.start&&form.elements.end.value===selected.end,timer=setTimeout(()=>request.abort(),12000);status.textContent="Reading usage status…";
 try{const response=await fetch("/fixture/status?"+new URLSearchParams(selected),{signal:request.signal,cache:"no-store",redirect:"error",credentials:"same-origin"});const next=validate(await readBounded(response,request.signal),selected);request.signal.throwIfAborted();if(!current())return;report=next;
 document.getElementById("report-range").textContent=next.start+" to "+next.end+" (end exclusive)";document.getElementById("as-of").textContent="As of "+next.asOf+" UTC";
 const present=new Set([...next.realized,...next.reservations].map(row=>row.provider));for(const label of labels.filter(label=>present.has(label))){const opt=make("option",label);opt.value=label;provider.append(opt)}render();results.hidden=false;status.textContent="Usage status loaded.";
 }catch{if(!current())return;clear();status.textContent="Usage unavailable. Check access or connection and read again."}finally{clearTimeout(timer);if(controller===request)controller=null}
}
form.addEventListener("submit",e=>{e.preventDefault();void load()});
form.addEventListener("input",()=>{invalidate();status.textContent=online&&navigator.onLine?"Date range changed. Read usage status again.":offlineMessage});
provider.addEventListener("change",()=>{if(!closed&&online&&navigator.onLine&&report&&["all",...labels].includes(provider.value))render();else invalidate()});
window.addEventListener("pagehide",()=>{closed=true;invalidate();syncRead()});
window.addEventListener("pageshow",event=>{const restored=closed||event.persisted;closed=false;if(restored||online!==navigator.onLine)connectionChanged();else syncRead()});
window.addEventListener("offline",connectionChanged);
window.addEventListener("online",connectionChanged);
syncRead();if(!online)status.textContent=offlineMessage;
