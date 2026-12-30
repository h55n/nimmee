function element(id,kind){
  const node=document.getElementById(id);
  if(!(node instanceof kind))throw Error("Catalog display unavailable");
  return node;
}
const controls=element("catalog-search-controls",HTMLDivElement),pages=element("catalog-pages",HTMLElement),fallback=element("catalog-fallback",HTMLParagraphElement);
const list=element("catalog-entries",HTMLUListElement),search=element("catalog-search",HTMLInputElement);
const status=element("catalog-status",HTMLOutputElement),empty=element("catalog-empty",HTMLParagraphElement);
const previous=element("catalog-previous",HTMLButtonElement),next=element("catalog-next",HTMLButtonElement);
const listHeading=element("catalog-list-heading",HTMLHeadingElement),detail=element("catalog-detail",HTMLElement);
const detailHeading=element("catalog-detail-heading",HTMLHeadingElement),close=element("catalog-close-detail",HTMLButtonElement);
const detailName=element("catalog-detail-name",HTMLElement),detailManifest=element("catalog-detail-manifest",HTMLElement),detailTest=element("catalog-detail-test",HTMLElement);
const pageSize=Number(list.dataset.pageSize);
if(!Number.isInteger(pageSize)||pageSize<1||pageSize>100||list.children.length<269||list.children.length>999)throw Error("Catalog display unavailable");
const fold=value=>value.normalize("NFKC").toLowerCase();
const entries=Object.freeze(Array.from(list.children,(row,index)=>{
  const display=row.firstElementChild;
  if(!(row instanceof HTMLLIElement)||!(display instanceof HTMLAnchorElement)||!display.classList.contains("catalog-row"))throw Error("Catalog display unavailable");
  const name=display.querySelector(".catalog-name")?.textContent,manifest=display.querySelector(".catalog-manifest")?.textContent,testId=display.querySelector(".catalog-test-id")?.textContent;
  if(!name||!manifest||testId!=="I-002-"+String(index+1).padStart(3,"0")||row.id!==testId||display.getAttribute("href")!=="#"+testId)throw Error("Catalog display unavailable");
  return Object.freeze({row,link:display,name,manifest,testId,key:fold([testId,manifest,name].join(" "))});
}));
const byFragment=new Map(entries.map(entry=>["#"+entry.testId,entry]));
let observedHash=location.hash,focusGeneration=0;
let matches=[...entries],page=0,invalid=false,selected=null,visible=new Set();
function clearDetail(restoreFocus){
  focusGeneration++;
  const before=selected;
  if(before)before.link.removeAttribute("aria-current");
  selected=null;detail.hidden=true;detailName.textContent="";detailManifest.textContent="";detailTest.textContent="";
  if(restoreFocus){
    if(before&&visible.has(before)&&before.link.isConnected&&!before.row.hidden)before.link.focus();else search.focus();
  }
}
function renderPage(){
  const pageCount=Math.max(1,Math.ceil(matches.length/pageSize));
  if(page>=pageCount)page=pageCount-1;
  visible=new Set(matches.slice(page*pageSize,(page+1)*pageSize));
  if(selected&&!visible.has(selected))clearDetail(false);
  for(const entry of entries)entry.row.hidden=!visible.has(entry);
  previous.disabled=page===0;next.disabled=page+1>=pageCount;
  empty.hidden=matches.length!==0;
  empty.textContent=invalid?"Enter a valid search.":"No indexed connectors match this search.";
  status.textContent=invalid?"Search is invalid. Enter up to 120 characters without control characters.":matches.length+" of "+entries.length+" indexed connectors. Page "+(page+1)+" of "+pageCount+".";
  if(invalid)search.setAttribute("aria-invalid","true");else search.removeAttribute("aria-invalid");
}
function clearEntryHash(){
  if(byFragment.has(location.hash)){
    history.replaceState(null,"",location.pathname+location.search);
    observedHash=location.hash;
  }
}
function applySearch(){
  clearEntryHash();
  const raw=search.value;invalid=raw.length>search.maxLength||/\p{C}/u.test(raw);
  const words=invalid?[]:fold(raw).trim().split(/\s+/u).filter(Boolean);
  matches=invalid?[]:entries.filter(entry=>words.every(word=>entry.key.includes(word)));
  page=0;clearDetail(false);renderPage();
}
function inspect(entry,immediate=true){
  if(!visible.has(entry)||entry.row.hidden||!entry.link.isConnected)return;
  clearDetail(false);selected=entry;entry.link.setAttribute("aria-current","location");
  detailName.textContent=entry.name;detailManifest.textContent=entry.manifest;detailTest.textContent=entry.testId;
  detail.hidden=false;if(immediate)detailHeading.focus();
}
function syncLocation(initial=false){
  const hash=location.hash;
  if(!initial&&hash===observedHash)return;
  observedHash=hash;
  const entry=byFragment.get(hash);
  if(!entry){
    const restore=hash!=="#main"&&detail.contains(document.activeElement);
    clearDetail(restore);
    return;
  }
  search.value="";
  invalid=false;
  matches=[...entries];
  page=Math.floor(entries.indexOf(entry)/pageSize);
  clearDetail(false);
  renderPage();
  inspect(entry,false);
  const generation=focusGeneration,startingFocus=document.activeElement;
  requestAnimationFrame(()=>{
    const active=document.activeElement;
    if(generation!==focusGeneration||selected!==entry||location.hash!==hash||detail.hidden)return;
    if(active!==startingFocus&&active!==entry.row&&active!==entry.link&&active!==document.body&&active!==document.documentElement)return;
    detailHeading.focus();
  });
}
for(const entry of entries)entry.link.addEventListener("click",event=>{
  if(event.defaultPrevented||event.button!==0||event.ctrlKey||event.metaKey||event.altKey||event.shiftKey||
    !visible.has(entry)||entry.row.hidden||!entry.link.isConnected)return;
  event.preventDefault();
  const hash="#"+entry.testId;
  if(location.hash!==hash)history.pushState(null,"",hash);
  observedHash=location.hash;
  inspect(entry);
});
window.addEventListener("hashchange",()=>syncLocation());
document.addEventListener("pointerdown",()=>{focusGeneration++;},true);
document.addEventListener("keydown",()=>{focusGeneration++;},true);
search.addEventListener("input",applySearch);
previous.addEventListener("click",()=>{if(previous.disabled)return;clearEntryHash();clearDetail(false);page--;renderPage();listHeading.focus();});
next.addEventListener("click",()=>{if(next.disabled)return;clearEntryHash();clearDetail(false);page++;renderPage();listHeading.focus();});
function dismiss(){clearEntryHash();clearDetail(true);}
close.addEventListener("click",dismiss);
detail.addEventListener("keydown",event=>{if(event.key==="Escape"&&!detail.hidden){event.preventDefault();dismiss();}});
renderPage();
controls.hidden=false;pages.hidden=false;fallback.hidden=true;
syncLocation(true);
