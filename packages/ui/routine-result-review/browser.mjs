import assert from 'node:assert/strict';
import {startPreview} from './preview.mjs';
const pw=await import(process.env.PLAYWRIGHT_MODULE??'playwright'),preview=await startPreview();let browser;
try{
 browser=await pw.chromium.launch({headless:true,chromiumSandbox:true,executablePath:process.env.CHROMIUM_PATH??undefined,args:['--disable-dev-shm-usage','--disable-gpu']});
 const page=await browser.newPage({viewport:{width:390,height:844}}),errors=[],foreign=[];
 page.on('pageerror',e=>errors.push(e.message));await page.route('**/*',r=>r.request().url().startsWith(preview.url)?r.continue():(foreign.push(r.request().url()),r.abort()));
 await page.goto(preview.url);const btn=name=>page.getByRole('button',{name,exact:true}),read=btn('Read routine result'),origin=page.locator('.origin'),input=page.getByRole('textbox',{name:'Example ordinary message'});
 const count=()=>page.locator('#reads').textContent();
 const status=page.locator('.status'),heading=page.getByRole('heading',{name:'Routine thread',exact:true});
 await read.focus();await page.keyboard.press('Enter');await page.getByText('Origin envelope recorded · not delivered',{exact:true}).waitFor();
 assert.equal(await origin.getByText('Reserved message ID: reserved-sample-run-1').count(),1);
 assert.ok(await heading.evaluate(e=>e===document.activeElement));
 assert.ok(await origin.getByText('No conversation message or delivery acknowledgment exists in this fixture.').isVisible());
 await input.fill('Fictional ordinary turn');await btn('Add local example turn').click();assert.ok(await page.getByText('Fictional ordinary turn',{exact:true}).isVisible());
 assert.equal(await count(),'1 synthetic reads');
 await btn('View sibling conversation').click();assert.ok(!(await origin.isVisible()));await btn('View originating conversation').click();assert.ok(await origin.isVisible());
 if(process.env.RESULT_SCREENSHOT_PATH)await page.screenshot({path:process.env.RESULT_SCREENSHOT_PATH,fullPage:true});
 await btn('Hold read').click();await read.click();await input.fill('Independent turn while routine is reading');await btn('Add local example turn').click();assert.ok(await page.getByText('Independent turn while routine is reading').isVisible());await btn('Disconnect').click();assert.ok(!(await origin.isVisible()));await btn('Reconnect').click();await btn('Release read').click();assert.equal(await count(),'2 synthetic reads');assert.ok(!(await origin.isVisible()));assert.match(await status.textContent(),/explicitly/);
 await read.click();await page.getByText('Origin envelope recorded · not delivered',{exact:true}).waitFor();assert.equal(await origin.getByText('Reserved message ID: reserved-sample-run-1').count(),1);
 await btn('Hold read').click();await read.click();await btn('Switch workspace').click();await btn('Switch task').click();await btn('Switch run').click();await btn('Switch origin').click();await btn('Release read').click();assert.ok(!(await origin.isVisible()));assert.ok(await page.getByText('sample-run-3',{exact:false}).first().isVisible());
 await read.click();await page.getByText('Reserved message ID: reserved-sample-run-3').waitFor();assert.equal(await origin.getByText('Reserved message ID: reserved-sample-run-3').count(),1);
 for(const [control,label] of [['Silent success','Quiet success · log only'],['Change-only','Change comparison not available · no delivery claim'],['Unresolved outcome','Reconciliation required · no automatic retry'],['Waiting','No terminal result recorded']]){await btn(control).click();await read.click();await page.getByText(label,{exact:true}).waitFor();assert.ok(!(await origin.isVisible()));}
 await btn('Report failure').click();await read.click();await page.getByText('Failure recorded',{exact:true}).waitFor();assert.ok(await origin.isVisible());
 await btn('Conflicting reserved IDs').click();await read.click();await page.getByText('Result unavailable or scope changed. Read again when ready.').waitFor();assert.ok(!(await origin.isVisible()));
 await btn('Report success').click();await read.click();await page.getByText('Origin envelope recorded · not delivered',{exact:true}).waitFor();
 await btn('Inject contradictory refresh').click();await read.click();await page.getByText('Result unavailable or scope changed. Read again when ready.').waitFor();assert.ok(!(await origin.isVisible()));
 await btn('Report success').click();await read.click();await page.getByText('Origin envelope recorded · not delivered',{exact:true}).waitFor();
 for(const width of [320,390,1440]){await page.setViewportSize({width,height:844});await page.locator('html').evaluate(e=>e.style.fontSize='32px');assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),String(width));await input.focus();assert.ok(await input.evaluate(e=>e===document.activeElement));}
 assert.deepEqual(errors,[]);assert.deepEqual(foreign,[]);
 console.log('Sandboxed Chromium: exact origin, repeated identity deduplicated, independent local chat while reading, disconnect and scope retirement, quiet and unresolved status, terminal contradictory refresh denied, 200% at 320/390/1440, no foreign traffic');
}finally{await browser?.close();await preview.close();}
