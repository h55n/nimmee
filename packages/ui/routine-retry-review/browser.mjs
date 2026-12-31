import assert from 'node:assert/strict';
import {startPreview} from './preview.mjs';
const pw=await import(process.env.PLAYWRIGHT_MODULE??'playwright'),preview=await startPreview();let browser;
try{
 browser=await pw.chromium.launch({headless:true,executablePath:process.env.CHROMIUM_PATH??undefined,args:['--disable-dev-shm-usage','--disable-gpu']});
 const page=await browser.newPage({viewport:{width:390,height:844}}),errors=[],foreign=[];
 page.on('pageerror',e=>errors.push(e.message));await page.route('**/*',r=>r.request().url().startsWith(preview.url)?r.continue():(foreign.push(r.request().url()),r.abort()));
 await page.goto(preview.url);const btn=name=>page.getByRole('button',{name,exact:true});
 const count=()=>page.locator('#sent').textContent(),check=page.getByRole('checkbox'),confirm=btn('Confirm retry');
 await btn('Select eligible failure').click();assert.ok(await page.getByRole('heading',{name:'Warning: Duplicate external effects'}).isVisible());assert.ok(await confirm.isDisabled());
 await check.focus();await page.keyboard.press('Space');assert.ok(await check.isChecked());await btn('Cancel').focus();await page.keyboard.press('Enter');assert.equal(await count(),'0 synthetic confirmations');
 await btn('Select eligible failure').click();await check.check();await btn('Switch workspace').click();assert.ok(await confirm.isDisabled());
 await check.check();await btn('Disconnect').click();await btn('Reconnect').click();assert.equal(await count(),'0 synthetic confirmations');assert.ok(!(await confirm.isVisible()));
 await btn('Select unknown outcome').click();assert.ok(!(await confirm.isVisible()));
 await btn('Select eligible failure').click();await check.focus();await page.keyboard.press('Space');await confirm.focus();await page.keyboard.press('Enter');await page.getByText('Retry request submitted. Execution is not confirmed.').waitFor();assert.equal(await count(),'1 synthetic confirmations');
 for(const width of [320,390,1440]){await page.setViewportSize({width,height:844});await btn('Select eligible failure').click();await page.locator('html').evaluate(e=>e.style.fontSize='32px');assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));await check.focus();assert.ok(await check.evaluate(e=>e===document.activeElement));await btn('Cancel').click();}
 assert.equal(await count(),'1 synthetic confirmations');
 await page.reload();await btn('Hold response').click();await btn('Select eligible failure').click();await check.check();await confirm.click();assert.equal(await count(),'1 synthetic confirmations');assert.ok(await btn('Cancel').isDisabled());
 await btn('Disconnect').click();await btn('Reconnect').click();await btn('Switch workspace').click();await btn('Release response').click();
 assert.ok(await page.getByText('Failed run eligible for review. Read warning before confirming.').isVisible());assert.ok(await confirm.isDisabled());assert.equal(await count(),'1 synthetic confirmations');
 assert.deepEqual(errors,[]);assert.deepEqual(foreign,[]);
 console.log('Chromium keyboard, warning, cancel, unknown, scope/reconnect, 200% layout: one synthetic confirmation per isolated page, held reply retired');
}finally{await browser?.close();await preview.close();}
