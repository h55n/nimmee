function element(id,kind){
  const node=document.getElementById(id);
  if(!(node instanceof kind))throw Error("Catalog display unavailable");
  return node;
}
const list=element("catalog-entries",HTMLUListElement),search=element("catalog-search",HTMLInputElement);
const status=element("catalog-status",HTMLOutputElement),empty=element("catalog-empty",HTMLParagraphElement);
const previous=element("catalog-previous",HTMLButtonElement),next=element("catalog-next",HTMLButtonElement);
const listHeading=element("catalog-list-heading",HTMLHeadingElement),detail=element("catalog-detail",HTMLElement);
const detailHeading=element("catalog-detail-heading",HTMLHeadingElement),close=element("catalog-close-detail",HTMLButtonElement);
const detailName=element("catalog-detail-name",HTMLElement),detailManifest=element("catalog-detail-manifest",HTMLElement),detailTest=element("catalog-detail-test",HTMLElement);
const pageSize=Number(list.dataset.pageSize);
if(!Number.isInteger(pageSize)||pageSize<1||pageSize>100||list.children.length<269||list.children.length>999)throw Error("Catalog display unavailable");
const fold=value=>value.normalize("NFKC").toLowerCase();
const entries=Object.freeze(Array.from(list.children,row=>{
  const button=row.firstElementChild;
  if(!(row instanceof HTMLLIElement)||!(button instanceof HTMLButtonElement))throw Error("Catalog display unavailable");
  const name=button.querySelector(".catalog-name")?.textContent,manifest=button.querySelector(".catalog-manifest")?.textContent,testId=button.querySelector(".catalog-test-id")?.textContent;
  if(!name||!manifest||!testId)throw Error("Catalog display unavailable");
  return Object.freeze({row,button,name,manifest,testId,key:fold([testId,manifest,name].join(" "))});
}));
let matches=[...entries],page=0,invalid=false,selected=null,visible=new Set();
function clearDetail(restoreFocus){
  const before=selected;
  if(before)before.button.setAttribute("aria-expanded","false");
  selected=null;detail.hidden=true;detailName.textContent="";detailManifest.textContent="";detailTest.textContent="";
  if(restoreFocus){
    if(before&&visible.has(before)&&before.button.isConnected&&!before.row.hidden)before.button.focus();else search.focus();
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
function applySearch(){
  const raw=search.value;invalid=raw.length>search.maxLength||/\p{C}/u.test(raw);
  const words=invalid?[]:fold(raw).trim().split(/\s+/u).filter(Boolean);
  matches=invalid?[]:entries.filter(entry=>words.every(word=>entry.key.includes(word)));
  page=0;clearDetail(false);renderPage();
}
function inspect(entry){
  if(!visible.has(entry)||entry.row.hidden||!entry.button.isConnected)return;
  clearDetail(false);selected=entry;entry.button.setAttribute("aria-expanded","true");
  detailName.textContent=entry.name;detailManifest.textContent=entry.manifest;detailTest.textContent=entry.testId;
  detail.hidden=false;detailHeading.focus();
}
for(const entry of entries)entry.button.addEventListener("click",()=>inspect(entry));
search.addEventListener("input",applySearch);
previous.addEventListener("click",()=>{if(previous.disabled)return;clearDetail(false);page--;renderPage();listHeading.focus();});
next.addEventListener("click",()=>{if(next.disabled)return;clearDetail(false);page++;renderPage();listHeading.focus();});
close.addEventListener("click",()=>clearDetail(true));
detail.addEventListener("keydown",event=>{if(event.key==="Escape"&&!detail.hidden){event.preventDefault();clearDetail(true);}});
renderPage();
