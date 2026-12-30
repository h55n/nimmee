import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import {startPreview} from './server.ts';
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE??'playwright');
const sample='{"sheets":[{"id":"overview","title":"Overview","columns":["Name","Value"],"rows":[["Alpha",-0],["Line\\nBreak",7],["<img src=x>","=blocked"]]},{"id":"empty","title":"Empty sheet","columns":["Note"],"rows":[]}]}';
const h=await startPreview(),{fixture,url,session}=h;let browser;
try{
 const foreignBytes=new TextEncoder().encode(sample);
 assert.equal((await fixture.seedForeign({requestKey:randomUUID(),length:foreignBytes.length,digest:createHash('sha256').update(foreignBytes).digest('hex'),contentType:'application/json'},foreignBytes)).status,'ready');
 browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH??undefined,headless:true,chromiumSandbox:true,args:['--disable-dev-shm-usage','--disable-gpu','--renderer-process-limit=2']});
 const context=await browser.newContext({viewport:{width:390,height:844},reducedMotion:'reduce',extraHTTPHeaders:{'x-fixture-token':session}});
 const page=await context.newPage(),external=[],errors=[],requests=[];page.setDefaultTimeout(5000);
 page.on('pageerror',()=>errors.push('page error'));
 page.on('request',r=>{if(new URL(r.url()).pathname.startsWith('/fixture/'))requests.push({method:r.method(),path:new URL(r.url()).pathname,key:r.headers()['x-selection-key']});});
 await context.route('**/*',route=>{if(new URL(route.request().url()).origin===url)return route.continue();external.push('external');return route.abort();});
 await page.goto(url);
 const file=page.getByLabel('Select one file'),kind=page.getByLabel('Content type',{exact:true}),review=page.getByRole('button',{name:'Review selected file'}),store=page.getByRole('button',{name:'Store reviewed file'}),open=page.getByRole('button',{name:'Open reviewed workbook'}),close=page.getByRole('button',{name:'Close workbook'}),reconcile=page.getByRole('button',{name:'Check exact saved state'});
 const panel=page.getByRole('region',{name:'Artifact workbook',exact:true}),grid=panel.getByRole('grid',{name:'Workbook cells'});
 const prepare=panel.getByRole('button',{name:'Prepare selected TSV'}),range=panel.getByLabel('Cell range (A1)'),go=panel.getByRole('button',{name:'Go to range'}),text=panel.locator('textarea');
 const status=async expected=>page.waitForFunction(value=>document.getElementById('status')?.textContent===value,expected);
 async function pick(source,name='review.json',media='application/json'){
  await file.setInputFiles({name,mimeType:media,buffer:Buffer.from(source)});await kind.selectOption(media);
  const before=fixture.rows();await review.press('Enter');await status('Exact file review ready. Store only if these details are correct.');assert.deepEqual(fixture.rows(),before);
  assert.equal(await page.locator('#reviewed dd').nth(2).textContent(),String(Buffer.byteLength(source)));assert.ok(await store.evaluate(n=>n===document.activeElement));
 }
 async function saved(){await store.press('Enter');await status('Artifact ready in the private local store. Open is a separate authorized read.');}
 async function opened(){await open.press('Enter');await status('Selected workbook opened read-only. Prepare TSV manually; no clipboard write.');await grid.getByRole('gridcell',{name:'A1 Name Alpha',exact:true}).waitFor();}
 await pick(sample);assert.ok(!await panel.isVisible());await saved();const committed=fixture.rows();assert.equal(committed.length,2);assert.ok(!await panel.isVisible());
 fixture.setPreviewAllowed(false);await open.press('Enter');await status('Selected workbook unavailable. Verify access and choose Open again.');assert.ok(!await panel.isVisible());assert.deepEqual(fixture.rows(),committed);
 fixture.setPreviewAllowed(true);
 const wrongSource=JSON.stringify({sheets:[{id:'wrong',title:'Unexpected prior workbook',columns:['Value'],rows:[['WRONG_RESPONSE_CANARY']]}]});
 const beforeMismatch=fixture.rows(),writesBeforeMismatch=requests.filter(r=>r.method==='POST'&&r.path==='/fixture/commit').length;
 await page.route(url+'/fixture/workbook',async route=>{
  const expected=route.request().headers()['x-selection-key'];assert.ok(expected);
  const wrong=expected==='0'.repeat(64)?'1'.repeat(64):'0'.repeat(64);
  await route.fulfill({status:200,contentType:'application/json; charset=utf-8',body:JSON.stringify({selectionKey:wrong,source:wrongSource})});
 });
 await open.press('Enter');await status('Selected workbook unavailable. Verify access and choose Open again.');
 assert.ok(!await panel.isVisible());assert.equal(await grid.getByRole('gridcell').count(),0);
 assert.ok(!(await page.locator('body').textContent()).includes('WRONG_RESPONSE_CANARY'));
 assert.equal(requests.filter(r=>r.method==='POST'&&r.path==='/fixture/commit').length,writesBeforeMismatch);assert.deepEqual(fixture.rows(),beforeMismatch);
 await page.unroute(url+'/fixture/workbook');
 const sameLengthWrong=sample.replace('Alpha','Omega');assert.equal(Buffer.byteLength(sameLengthWrong),Buffer.byteLength(sample));
 await page.route(url+'/fixture/workbook',async route=>{
  const expected=route.request().headers()['x-selection-key'];assert.ok(expected);
  await route.fulfill({status:200,contentType:'application/json; charset=utf-8',body:JSON.stringify({selectionKey:expected,source:sameLengthWrong})});
 });
 await open.press('Enter');await status('Selected workbook unavailable. Verify access and choose Open again.');
 assert.ok(!await panel.isVisible());assert.equal(await grid.getByRole('gridcell').count(),0);assert.deepEqual(fixture.rows(),beforeMismatch);
 await page.unroute(url+'/fixture/workbook');
 await opened();const firstId=fixture.selectedIdentity();assert.ok(firstId);assert.equal(committed.find(r=>r.id===firstId).subject_id,'fixture-owner');
 assert.equal(await grid.getByRole('gridcell',{name:'B1 Value -0',exact:true}).textContent(),'-0');assert.equal(await grid.getByRole('gridcell',{name:'A3 Name <img src=x>',exact:true}).textContent(),'<img src=x>');assert.equal(await grid.locator('img').count(),0);
 const first=grid.getByRole('gridcell',{name:'A1 Name Alpha',exact:true});
 await first.focus();await page.keyboard.press('Shift+ArrowDown');await panel.getByText('Selected A1 to A2, 2 rows by 1 columns (2 cells)',{exact:true}).waitFor();
 await page.keyboard.press('Shift+ArrowRight');await panel.getByText('Selected A1 to B2, 2 rows by 2 columns (4 cells)',{exact:true}).waitFor();
 assert.equal(await grid.locator('td[aria-selected="true"]').count(),4);
 await prepare.click();await text.waitFor();assert.equal(await text.inputValue(),'Alpha\t-0\nLine\\nBreak\t7');assert.ok(await text.evaluate(n=>n.readOnly));
 await range.fill('B3');await go.click();await panel.getByText('Selected B3',{exact:true}).waitFor();
 await prepare.click();await panel.getByText('Copy blocked: formula-like-text at B3',{exact:true}).waitFor();assert.ok(!await text.isVisible());assert.equal(await text.inputValue(),'');
 const sheets=panel.getByLabel('Sheet');await sheets.selectOption('empty');await panel.getByText('No rows in this sheet.',{exact:true}).waitFor();assert.ok(await prepare.isDisabled());
 await sheets.selectOption('overview');await first.waitFor();assert.deepEqual(fixture.rows(),committed);
 const oldKey=requests.filter(r=>r.path==='/fixture/workbook').at(-1).key;assert.ok(oldKey);
 for(const width of [320,390,1440]){await page.setViewportSize({width,height:844});for(const scheme of ['light','dark']){await page.emulateMedia({colorScheme:scheme});await page.evaluate(()=>{document.documentElement.style.fontSize='200%';});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));await page.evaluate(()=>{document.documentElement.style.fontSize='';});}}
 await page.evaluate(()=>{
  const original=window.fetch;
  window.fetch=async (...args)=>{const response=await original(...args);if(String(args[0])!='/fixture/workbook')return response;return new Promise(resolve=>{window.releaseWorkbookRead=()=>{window.fetch=original;resolve(response);};});};
 });
 await prepare.click();await page.waitForFunction(()=>typeof window.releaseWorkbookRead==='function');
 await close.press('Enter');assert.ok(!await panel.isVisible());assert.ok(await open.evaluate(n=>n===document.activeElement));
 await page.evaluate(()=>window.releaseWorkbookRead());await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));assert.ok(!await panel.isVisible());
 assert.deepEqual(fixture.rows(),committed);
 await pick(sample,'same-content.json');h.omitNextCommitBody();const beforeLost=fixture.counts().commits;
 await store.click();await status('Upload outcome unknown. Check the exact saved state without retrying, or discard recovery details. Discarding does not undo storage.');
 const lost=fixture.rows();assert.equal(lost.length,3);assert.equal(fixture.counts().commits,beforeLost+1);
 const beforeCheck=requests.length;await reconcile.press('Enter');await status('Exact saved upload recovered. Open is a separate authorized read.');
 assert.deepEqual(requests.slice(beforeCheck).map(r=>[r.method,r.path]),[['GET','/fixture/reconcile']]);assert.deepEqual(fixture.rows(),lost);assert.ok(!await panel.isVisible());
 await opened();assert.notEqual(fixture.selectedIdentity(),firstId);
 assert.equal((await fetch(url+'/fixture/workbook',{headers:{'x-fixture-token':session,'x-selection-key':oldKey}})).status,403);
 fixture.setPreviewAllowed(false);await prepare.click();await panel.getByText('Selected workbook unavailable.',{exact:true}).waitFor();assert.equal(await grid.getByRole('gridcell').count(),0);assert.equal(await text.inputValue(),'');
 await close.press('Enter');fixture.setPreviewAllowed(true);await opened();fixture.reopen();await prepare.click();await panel.getByText('Selected workbook unavailable.',{exact:true}).waitFor();assert.equal(await grid.getByRole('gridcell').count(),0);assert.deepEqual(fixture.rows(),lost);
 await close.press('Enter');await open.press('Enter');await status('Selected workbook unavailable. Verify access and choose Open again.');assert.ok(!await panel.isVisible());
 const exact=sample+' '.repeat(8192-Buffer.byteLength(sample));
 await pick(exact,'exact.json');await saved();await opened();await close.press('Enter');
 await pick(exact+' ','too-large-for-workbook.json');await saved();assert.ok(await open.isDisabled());assert.match(await page.locator('#eligible').textContent(),/not eligible/);assert.ok(!await panel.isVisible());
 const all=fixture.rows(),body=await page.locator('body').textContent();for(const row of all)assert.ok(!body.includes(row.id));
 assert.deepEqual(await page.evaluate(()=>({local:Object.keys(localStorage),session:Object.keys(sessionStorage)})),{local:[],session:[]});
 assert.deepEqual(external,[]);assert.deepEqual(errors,[]);
 process.stdout.write('Actual sandboxed Chromium: picker/review/store, separate Open, exact literal workbook and keyboard TSV, same-digest identity, lost receipt read-only reconciliation, stale/revoked/restart, late close, 8KiB bound and responsive. No clipboard or external request.\n');
}finally{try{await browser?.close();}finally{await h.close();}}
