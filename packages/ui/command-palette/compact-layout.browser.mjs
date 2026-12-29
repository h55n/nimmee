import assert from 'node:assert/strict';
import {startPreview} from './preview.mjs';
if(!process.env.PLAYWRIGHT_MODULE||!process.env.CHROMIUM_PATH)throw new Error('Use an independently installed Playwright module and sandbox-capable Chromium executable.');
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE),preview=await startPreview();
let browser;
try{
  browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH,headless:true,chromiumSandbox:true,args:['--disable-background-networking','--disable-component-update','--disable-dev-shm-usage','--disable-gpu','--renderer-process-limit=2']});
  const context=await browser.newContext({viewport:{width:390,height:844},reducedMotion:'reduce'});
  const page=await context.newPage(),external=[],errors=[],observations=[];
  page.setDefaultTimeout(4000);page.on('pageerror',()=>errors.push('Page error'));
  await context.route('**/*',route=>{if(new URL(route.request().url()).origin===new URL(preview.url).origin)return route.continue();external.push('Non-preview request');return route.abort();});
  await page.goto(preview.url);
  const draft=page.getByRole('textbox',{name:'Draft note'}),dialog=page.getByRole('dialog',{name:'Commands'}),field=dialog.getByRole('combobox',{name:'Filter commands'}),destination=page.locator('#destination');
  const rawDialog=page.locator('dialog.nimmee-command-palette'),note='Unsent compact-layout fixture';
  const shortcut=await page.evaluate(()=>navigator.platform.includes('Mac'))?'Meta+k':'Control+k';
  async function geometry(){return field.evaluate(input=>{
    const dialog=input.closest('dialog'),list=dialog.querySelector('[role=listbox]'),close=dialog.querySelector('button'),selected=document.getElementById(input.getAttribute('aria-activedescendant'));
    const rect=node=>{const r=node.getBoundingClientRect();return {left:r.left,top:r.top,right:r.right,bottom:r.bottom,width:r.width,height:r.height};};
    const contentClip=node=>{const r=rect(node);return {left:r.left+node.clientLeft,top:r.top+node.clientTop,right:r.left+node.clientLeft+node.clientWidth,bottom:r.top+node.clientTop+node.clientHeight};};
    const intersect=(a,b)=>({left:Math.max(a.left,b.left),top:Math.max(a.top,b.top),right:Math.min(a.right,b.right),bottom:Math.min(a.bottom,b.bottom)});
    const viewport={left:0,top:0,right:innerWidth,bottom:innerHeight},dialogClip=intersect(contentClip(dialog),viewport),listClip=intersect(contentClip(list),dialogClip);
    function hit(node,clip){const r=rect(node),x=(r.left+r.right)/2,y=(r.top+r.bottom)/2,target=document.elementFromPoint(x,y);return {rect:r,x,y,fullyVisible:r.left>=clip.left-1&&r.top>=clip.top-1&&r.right<=clip.right+1&&r.bottom<=clip.bottom+1,centerHit:target===node||node.contains(target)};}
    return {input:hit(input,dialogClip),close:hit(close,dialogClip),selected:hit(selected,listClip),active:selected.querySelector('strong').textContent,focused:document.activeElement===input,dialogScroll:dialog.scrollTop,dialogOverflow:Math.max(0,dialog.scrollHeight-dialog.clientHeight),listScroll:list.scrollTop,listHeight:list.clientHeight,listOverflow:Math.max(0,list.scrollHeight-list.clientHeight),viewportFits:document.documentElement.scrollWidth<=innerWidth};
  });}
  await draft.fill(note);
  for(const [width,height] of [[390,844],[640,360],[568,320],[1440,900]]){
    await page.setViewportSize({width,height});
    assert.equal(await rawDialog.evaluate(el=>el.open),false);assert.equal(await rawDialog.evaluate(el=>getComputedStyle(el).display),'none');
    await draft.focus();await page.keyboard.press(shortcut);await dialog.waitFor();
    assert.equal(await dialog.getByRole('option').count(),3);
    assert.equal(await dialog.getByRole('option',{name:/Open computer/}).getAttribute('aria-disabled'),'true');
    const opened=await geometry();await page.keyboard.press('ArrowDown');const moved=await geometry();
    await page.keyboard.press('ArrowDown');const wrapped=await geometry();
    assert.equal(await destination.textContent(),'No command opened.');
    let closedByPointer=false;
    if(width!==568&&wrapped.close.centerHit&&wrapped.close.fullyVisible){await page.mouse.click(wrapped.close.x,wrapped.close.y);closedByPointer=true;}
    else await page.keyboard.press('Escape');
    await dialog.waitFor({state:'hidden'});
    const restored=await draft.evaluate(el=>document.activeElement===el),draftPreserved=await draft.inputValue()===note,closed=await rawDialog.evaluate(el=>!el.open&&getComputedStyle(el).display==='none');
    observations.push({width,height,opened,moved,wrapped,restored,draftPreserved,closed,closedByPointer});
  }
  assert.equal(await destination.textContent(),'No command opened.');assert.deepEqual(external,[]);assert.deepEqual(errors,[]);
  process.stdout.write(JSON.stringify({compactLayout:observations})+'\n');
  const summary=observations.map(o=>({width:o.width,height:o.height,controls:[o.opened,o.moved,o.wrapped].every(v=>v.input.fullyVisible&&v.input.centerHit&&v.close.fullyVisible&&v.close.centerHit),selectedVisible:[o.opened,o.moved,o.wrapped].every(v=>v.selected.fullyVisible&&v.selected.centerHit),selection:[o.opened.active,o.moved.active,o.wrapped.active],focus:[o.opened,o.moved,o.wrapped].every(v=>v.focused),outerFits:[o.opened,o.moved,o.wrapped].every(v=>v.dialogOverflow<=1&&v.dialogScroll<=1&&v.viewportFits),listMoved:o.moved.listScroll>o.opened.listScroll,restored:o.restored,draftPreserved:o.draftPreserved,closed:o.closed,closedByPointer:o.closedByPointer}));
  const expected=observations.map(o=>({width:o.width,height:o.height,controls:true,selectedVisible:true,selection:['Open home','Find café <literal>','Open home'],focus:true,outerFits:true,listMoved:o.height<=360,restored:true,draftPreserved:true,closed:true,closedByPointer:o.width!==568}));
  assert.deepEqual(summary,expected);
}finally{try{await browser?.close();}finally{await preview.close();}}
