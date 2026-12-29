import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
if(!process.env.PLAYWRIGHT_MODULE||!process.env.CHROMIUM_PATH)throw new Error('Use independently installed Playwright and sandbox-capable Chromium.');
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE);
const port=Number(process.env.SEARCH_RETENTION_PORT??4191);if(!Number.isSafeInteger(port)||port<1024||port>65535)throw new Error('Invalid fixture port.');
const base='http://127.0.0.1:'+port;
const server=spawn(process.execPath,[fileURLToPath(new URL('../server.mjs',import.meta.url))],{env:{...process.env,PORT:String(port)},stdio:['ignore','pipe','pipe']});
let browser;const errors=[],external=[];
async function keyboard(button,page){await button.focus();await page.keyboard.press('Enter');}
async function workspace(page,path=/On this computer/){await keyboard(page.getByRole('button',{name:path}),page);await keyboard(page.getByRole('button',{name:'Open workspace preview'}),page);await page.getByRole('heading',{name:'Studio planning',exact:true}).waitFor();}
async function observe(page){return page.evaluate(()=>{
  const input=document.getElementById('room-search');if(!(input instanceof HTMLInputElement))throw new Error('Missing search field.');
  return {value:input.value,start:input.selectionStart,end:input.selectionEnd,direction:input.selectionDirection,focused:document.activeElement===input,rows:[...document.querySelectorAll('#navigation .room-row')].filter(row=>!row.hidden).map(row=>row.id),empty:!document.getElementById('no-rooms').hidden};
});}
async function detached(page){await page.evaluate(()=>{const field=window.oldSyntheticSearch;if(!(field instanceof HTMLInputElement)||field.isConnected)throw new Error('Expected detached search input.');field.value='synthetic obsolete query';field.dispatchEvent(new Event('input',{bubbles:true}));});}
try{
  await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(new Error('Preview server did not start.')),5000);server.stdout.on('data',chunk=>{if(String(chunk).includes(base)){clearTimeout(timer);resolve();}});server.once('exit',code=>{clearTimeout(timer);reject(new Error('Preview server exited: '+code));});server.once('error',error=>{clearTimeout(timer);reject(error);});});
  browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH,headless:true,chromiumSandbox:true,args:['--disable-background-networking','--disable-component-update','--disable-dev-shm-usage','--disable-gpu','--renderer-process-limit=2']});
  const context=await browser.newContext({viewport:{width:390,height:700},reducedMotion:'reduce'});
  await context.route('**/*',route=>{if(new URL(route.request().url()).origin===base)return route.continue();external.push('Non-fixture request');return route.abort();});
  const mobile=await context.newPage();mobile.setDefaultTimeout(5000);mobile.on('pageerror',()=>errors.push('Page error'));await mobile.goto(base);await workspace(mobile);
  const nav=mobile.getByRole('button',{name:'Conversations',exact:true}),field=mobile.getByRole('searchbox',{name:'Search conversations'});
  await keyboard(nav,mobile);await field.waitFor();await field.fill('  Personal assistant  ');await field.press('Home');await field.press('Shift+ArrowRight');await field.press('Shift+ArrowRight');
  const selectedBefore=await observe(mobile);assert.deepEqual(selectedBefore.rows,['room-atlas']);assert.equal(selectedBefore.value,'  Personal assistant  ');assert.equal(selectedBefore.focused,true);assert.equal(selectedBefore.start,0);assert.equal(selectedBefore.end,2);
  await mobile.evaluate(()=>{window.oldSyntheticSearch=document.getElementById('room-search');});
  await keyboard(mobile.getByRole('button',{name:/Atlas Personal assistant/}),mobile);await mobile.getByRole('heading',{name:'Atlas',exact:true}).waitFor();
  await keyboard(nav,mobile);await field.waitFor();const selectedAfter=await observe(mobile);
  await detached(mobile);const selectedAfterDetached=await observe(mobile);
  await field.fill('No matching fictional conversation');await field.press('End');const emptyBefore=await observe(mobile);assert.deepEqual(emptyBefore.rows,[]);assert.equal(emptyBefore.empty,true);
  await field.press('Escape');await keyboard(nav,mobile);await field.waitFor();const emptyAfter=await observe(mobile);
  await field.fill('');const clear=await observe(mobile);assert.deepEqual(clear.rows,['room-studio','room-atlas','room-iris']);assert.equal(clear.empty,false);
  await field.fill('  Personal assistant  ');await keyboard(mobile.getByRole('button',{name:'Return to setup'}),mobile);await workspace(mobile,/Managed cloud/);
  await keyboard(nav,mobile);await field.waitFor();const newWorkspace=await observe(mobile);
  await detached(mobile);const newAfterDetached=await observe(mobile);
  const stored=await mobile.evaluate(()=>[localStorage,sessionStorage].flatMap(s=>Array.from({length:s.length},(_,i)=>s.getItem(s.key(i)))));
  assert.ok(!stored.some(v=>typeof v==='string'&&(v.includes('Personal assistant')||v.includes('fictional conversation')||v.includes('obsolete query'))));
  await mobile.close();
  const desktop=await context.newPage();desktop.setDefaultTimeout(5000);desktop.on('pageerror',()=>errors.push('Page error'));await desktop.setViewportSize({width:1440,height:900});
  const anchor=new Date('2026-12-27T12:00:05.000Z'),expiryOffset=Date.parse('2027-01-01T12:00:00.000Z')-Date.parse('2026-12-27T12:00:00.000Z');
  await desktop.clock.install({time:new Date(anchor.getTime()-1000)});await desktop.clock.pauseAt(anchor);await desktop.goto(base);await workspace(desktop);
  const search=desktop.getByRole('searchbox',{name:'Search conversations'});await search.focus();await desktop.keyboard.type('  Research assistant  ');await desktop.keyboard.press('Home');await desktop.keyboard.press('ArrowRight');await desktop.keyboard.press('ArrowRight');await desktop.keyboard.press('Shift+ArrowRight');await desktop.keyboard.press('Shift+ArrowRight');await desktop.keyboard.press('Shift+ArrowRight');
  const expiryBefore=await observe(desktop);assert.equal(expiryBefore.value,'  Research assistant  ');assert.deepEqual(expiryBefore.rows,['room-iris']);assert.equal(expiryBefore.focused,true);assert.equal(expiryBefore.start,2);assert.equal(expiryBefore.end,5);
  const approve=desktop.getByRole('button',{name:'Approve once'});await desktop.clock.fastForward(expiryOffset-1);assert.ok(await approve.isEnabled());await desktop.clock.runFor(1);assert.ok(await approve.isDisabled());assert.ok(await desktop.getByText('This preview request expired. No decision can be submitted.',{exact:true}).isVisible());
  const expiryAfter=await observe(desktop);await desktop.clock.resume();
  await search.fill('No matching fictional conversation');const stateBefore=await observe(desktop);assert.deepEqual(stateBefore.rows,[]);assert.equal(stateBefore.empty,true);
  await desktop.getByLabel('Connection state').selectOption('offline');const stateAfter=await observe(desktop);
  await desktop.getByLabel('Connection state').selectOption('ready');const stateReady=await observe(desktop);
  await desktop.close();
  assert.deepEqual(external,[]);assert.deepEqual(errors,[]);
  const actual={mobile:{selectedBefore,selectedAfter,selectedAfterDetached,emptyBefore,emptyAfter,clear,newWorkspace,newAfterDetached},desktop:{expiryBefore,expiryAfter,stateBefore,stateAfter,stateReady}};
  process.stdout.write(JSON.stringify(actual,null,2)+'\n');
  assert.deepEqual(selectedAfter,selectedBefore,'Mobile query/filter/caret/focus lost after room navigation');assert.deepEqual(selectedAfterDetached,selectedBefore,'Detached same-workspace input altered current results');assert.deepEqual(emptyAfter,emptyBefore,'No-match query lost after closing/reopening mobile navigation');
  const fresh={value:'',start:0,end:0,direction:newWorkspace.direction,focused:true,rows:['room-studio','room-atlas','room-iris'],empty:false};assert.deepEqual(newWorkspace,fresh,'New workspace retained previous search');assert.deepEqual(newAfterDetached,newWorkspace,'Detached former-workspace input altered current results');
  assert.deepEqual(expiryAfter,expiryBefore,'Same-workspace expiry render lost search query/filter/focus/caret');
  for(const value of [stateAfter,stateReady])assert.deepEqual({value:value.value,rows:value.rows,empty:value.empty},{value:stateBefore.value,rows:stateBefore.rows,empty:stateBefore.empty},'Connection-state render lost current no-match query');
  process.stdout.write('Actual sandboxed Chromium: mobile conversation search/back, exact query and caret, no-match, detached input, workspace reset, desktop expiry and connection-state rerender passed; no message or approval submitted.\n');
}finally{try{await browser?.close();}finally{server.kill('SIGTERM');}}
