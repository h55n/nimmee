import {accessibleTable,formatA1,initialSelection,moveSelection,parseRangeA1,prepareTsv,selectedRange,selectionSummary,validateDisplayWorkbook} from "../presentation.ts";
import type {CopyPreview,DisplaySheet,DisplayWorkbook,Move,Selection} from "../presentation.ts";

type Snapshot=Readonly<{selectionKey:string;source:string;workbook:DisplayWorkbook}>;
export type WorkbookLoader=()=>Promise<unknown>;
let sequence=0;
function parse(raw:unknown):Snapshot{
  if(!raw||typeof raw!=="object"||Array.isArray(raw))throw new Error("Workbook unavailable");
  const descriptors=Object.getOwnPropertyDescriptors(raw);
  if(Reflect.ownKeys(descriptors).length!==2||!Object.hasOwn(descriptors,"selectionKey")||!Object.hasOwn(descriptors,"source")||
    !Object.hasOwn(descriptors.selectionKey,"value")||!Object.hasOwn(descriptors.source,"value"))throw new Error("Workbook unavailable");
  const selectionKey=descriptors.selectionKey.value,source=descriptors.source.value;
  if(typeof selectionKey!=="string"||!/^([a-f0-9]{64})(?![\s\S])/.test(selectionKey)||typeof source!=="string"||
    source.length>8192||new TextEncoder().encode(source).byteLength>8192)throw new Error("Workbook unavailable");
  return Object.freeze({selectionKey,source,workbook:validateDisplayWorkbook(JSON.parse(source))});
}
export function mountWorkbook(container:HTMLElement,load:WorkbookLoader){
  const doc=container.ownerDocument,id="nimmee-workbook-"+ ++sequence;
  const root=doc.createElement("section");root.className="nimmee-workbook";root.setAttribute("aria-label","Artifact workbook");
  const sheetLabel=doc.createElement("label"),sheets=doc.createElement("select");sheets.id=id+"-sheet";sheetLabel.htmlFor=sheets.id;sheetLabel.textContent="Sheet";
  const rangeForm=doc.createElement("form"),rangeLabel=doc.createElement("label"),range=doc.createElement("input");
  range.id=id+"-range";range.maxLength=25;range.autocomplete="off";rangeLabel.htmlFor=range.id;rangeLabel.textContent="Cell range (A1)";
  const go=doc.createElement("button");go.type="submit";go.textContent="Go to range";rangeForm.append(rangeLabel,range,go);
  const refreshButton=doc.createElement("button"),prepare=doc.createElement("button");
  refreshButton.type=prepare.type="button";refreshButton.textContent="Refresh selected workbook";prepare.textContent="Prepare selected TSV";
  const status=doc.createElement("output");status.setAttribute("role","status");status.setAttribute("aria-live","polite");
  const scroller=doc.createElement("div"),grid=doc.createElement("table");scroller.className="workbook-scroll";grid.setAttribute("role","grid");grid.setAttribute("aria-label","Workbook cells");scroller.append(grid);
  const textLabel=doc.createElement("label"),text=doc.createElement("textarea");text.id=id+"-tsv";textLabel.htmlFor=text.id;
  textLabel.textContent="Prepared TSV — select text and copy manually";text.readOnly=true;text.rows=5;text.hidden=textLabel.hidden=true;
  const copyStatus=doc.createElement("p");copyStatus.setAttribute("role","status");
  root.append(refreshButton,sheetLabel,sheets,rangeForm,prepare,status,scroller,copyStatus,textLabel,text);container.append(root);
  let current:Snapshot|null=null,sheetId="",selection:Selection|null=null,prepared:CopyPreview|null=null,busy=false,disposed=false,generation=0;
  const sheet=():DisplaySheet=>{const value=current?.workbook.sheets.find(s=>s.id===sheetId);if(!value)throw new Error("Workbook unavailable");return value;};
  function controls(){
    sheets.disabled=busy||!current;range.disabled=go.disabled=prepare.disabled=busy||!selection;
    refreshButton.disabled=busy;root.setAttribute("aria-busy",String(busy));
  }
  function clearCopy(){prepared=null;text.value="";text.hidden=textLabel.hidden=true;copyStatus.textContent="";}
  function clear(message:string){current=null;sheetId="";selection=null;busy=false;clearCopy();sheets.replaceChildren();range.value="";grid.replaceChildren();status.textContent=message;controls();}
  async function read(){return parse(await load());}
  function choose(idValue:string){const found=current?.workbook.sheets.find(s=>s.id===idValue);if(!found)throw new Error("Invalid sheet");sheetId=found.id;selection=initialSelection(found);}
  function render(focusGrid=false){
    const s=sheet();sheets.replaceChildren(...current!.workbook.sheets.map(value=>{const option=doc.createElement("option");option.value=value.id;option.textContent=value.title;return option;}));sheets.value=s.id;
    grid.replaceChildren();grid.setAttribute("aria-rowcount",String(s.rows.length+1));grid.setAttribute("aria-colcount",String(s.columns.length+1));
    const caption=doc.createElement("caption"),head=doc.createElement("thead"),headerRow=doc.createElement("tr"),body=doc.createElement("tbody");
    caption.textContent=selection?s.title+" — "+selectionSummary(s,selection):s.title+" — No rows";
    const corner=doc.createElement("th");corner.scope="col";corner.textContent="Row";headerRow.append(corner);head.append(headerRow);grid.append(caption,head,body);
    let active:HTMLTableCellElement|undefined;
    const chosen=selection?selectedRange(s,selection):null;
    const windowStartRow=selection?Math.floor(selection.focus.row/24)*24:0;
    const windowStartCol=selection?Math.floor(selection.focus.column/12)*12:0;
    const windowEndCol=Math.min(s.columns.length-1,windowStartCol+11);
    const viewport=selection?accessibleTable(s,{anchor:{row:windowStartRow,column:windowStartCol},focus:{row:Math.min(s.rows.length-1,windowStartRow+23),column:windowEndCol}}):accessibleTable(s,null);
    for(const h of viewport.headers){
      const th=doc.createElement("th");th.scope="col";th.textContent=h.text;headerRow.append(th);
    }
    for(const row of viewport.rows){
      const tr=doc.createElement("tr");tr.setAttribute("aria-rowindex",String(row.index+2));
      const label=doc.createElement("th");label.scope="row";label.textContent=String(row.index+1);tr.append(label);
      row.cells.forEach((cell,i)=>{
        const column=viewport.headers[i].column,point={row:row.index,column};
        const td=doc.createElement("td");td.setAttribute("role","gridcell");td.setAttribute("aria-colindex",String(column+2));
        td.setAttribute("aria-label",cell.address+" "+cell.header+" "+(cell.empty?"Empty cell":cell.text));td.dir="auto";td.textContent=cell.text;
        const inside=!!chosen&&point.row>=chosen.first.row&&point.row<=chosen.last.row&&point.column>=chosen.first.column&&point.column<=chosen.last.column;
        td.setAttribute("aria-selected",String(inside));
        const focused=selection?.focus.row===point.row&&selection.focus.column===point.column;td.tabIndex=focused?0:-1;if(focused)active=td;
        td.addEventListener("click",event=>{if(!grid.contains(td)||busy)return;td.focus({preventScroll:true});const extend=(event as MouseEvent).shiftKey;void operate(()=>{selection={anchor:extend&&selection?selection.anchor:point,focus:point};},true);});
        td.addEventListener("keydown",event=>{
          if(!grid.contains(td))return;
          const move:Move|undefined=event.key==="ArrowUp"?"up":event.key==="ArrowDown"?"down":event.key==="ArrowLeft"?"left":event.key==="ArrowRight"?"right":
            event.key==="Home"?(event.ctrlKey||event.metaKey?"first":"home"):event.key==="End"?(event.ctrlKey||event.metaKey?"last":"end"):undefined;
          if(!move||event.altKey||event.isComposing)return;
          event.preventDefault();void operate(()=>{if(selection)selection=moveSelection(sheet(),selection,move,event.shiftKey);},true);
        });
        tr.append(td);
      });body.append(tr);
    }
    if(selection){const a=formatA1(selection.anchor),b=formatA1(selection.focus);range.value=a===b?a:a+":"+b;status.textContent=selectionSummary(s,selection);}
    else{range.value="";status.textContent="No rows in this sheet.";}
    if(prepared?.status==="ready"){text.value=prepared.text;text.hidden=textLabel.hidden=false;copyStatus.textContent=prepared.cells+" cells; "+prepared.escapedCells+" escaped cells. No clipboard write performed.";}
    else if(prepared?.status==="blocked")copyStatus.textContent="Copy blocked: "+prepared.reason+(prepared.address?" at "+prepared.address:"");
    controls();if(focusGrid&&active)active.focus({preventScroll:true});
  }
  async function refresh(){
    if(disposed)return false;const ticket=++generation;clear("Checking selected workbook.");busy=true;controls();
    try{const next=await read();if(ticket!==generation||disposed)return false;current=next;choose(next.workbook.sheets[0].id);busy=false;render();return true;}
    catch{if(ticket===generation&&!disposed)clear("Selected workbook unavailable.");return false;}
  }
  async function operate(action:()=>void,focusGrid=false){
    if(disposed||busy||!current)return false;const captured=current,ticket=++generation;busy=true;clearCopy();controls();
    try{
      const next=await read();if(ticket!==generation||disposed)return false;
      if(next.selectionKey!==captured.selectionKey||next.source!==captured.source){clear("Selected workbook changed. Refresh to continue.");return false;}
      const refocus=focusGrid&&grid.contains(doc.activeElement);current=next;busy=false;
      try{action();render(refocus);return true;}catch{render(refocus);status.textContent="Invalid workbook selection.";return false;}
    }catch{if(ticket===generation&&!disposed)clear("Selected workbook unavailable.");return false;}
  }
  refreshButton.addEventListener("click",()=>{void refresh();});
  sheets.addEventListener("change",()=>{const value=sheets.value;void operate(()=>choose(value));});
  rangeForm.addEventListener("submit",event=>{event.preventDefault();const value=range.value;void operate(()=>{selection=parseRangeA1(sheet(),value);});});
  prepare.addEventListener("click",()=>{void operate(()=>{if(selection)prepared=prepareTsv(sheet(),selection);});});
  clear("Select a workbook.");
  return {refresh,disconnect(){generation++;clear("Selected workbook unavailable.");},dispose(){disposed=true;generation++;clear("");root.remove();}};
}
