import assert from 'node:assert/strict';
import {join} from 'node:path';
import {statfsSync} from 'node:fs';
import {createFixture,owner,selected} from './fixture.ts';
if(!process.env.PLAYWRIGHT_MODULE||!process.env.CHROMIUM_PATH)throw new Error('Use an independently installed Playwright module and sandbox-capable Chromium executable.');
const disk=statfsSync(process.cwd(),{bigint:true});if(disk.bavail*disk.bsize<3254779904n)throw new Error('Fixture disk reserve unavailable.');
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE), fixture=createFixture(), original=fixture.evidence(), external=[],errors=[];
let browser,host;
try{
  browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH,headless:true,chromiumSandbox:true,args:['--disable-background-networking','--disable-component-update','--disable-dev-shm-usage','--disable-gpu','--renderer-process-limit=2']});
  host=await fixture.start();const {url,port,session}=host;
  const context=await browser.newContext({viewport:{width:390,height:844},reducedMotion:'reduce',extraHTTPHeaders:{'x-nimmee-fixture-session':session}});
  await context.route('**/*',route=>{if(new URL(route.request().url()).origin===url)return route.continue();external.push('Non-fixture request');return route.abort();});
  const page=await context.newPage();page.setDefaultTimeout(5000);page.on('pageerror',()=>errors.push('Page error'));
  const panel=page.getByRole('region',{name:'Notification settings'}),today=page.getByRole('region',{name:'Today preview'}),items=page.getByRole('list',{name:'Today items'}),save=page.getByRole('button',{name:'Save preferences'}),cancel=page.getByRole('button',{name:'Cancel edits'}),reload=page.getByRole('button',{name:'Reload saved settings'});
  const deadline=page.getByRole('checkbox',{name:'Deadline',exact:true}),reply=page.getByRole('checkbox',{name:'Reply',exact:true}),privacy=page.getByLabel('Preview privacy'),limit=page.getByLabel('Today attention limit');
  const status=async expected=>page.waitForFunction(value=>document.getElementById('status')?.textContent===value,expected);
  await page.goto(url);await status('Saved settings loaded.');assert.equal(await page.locator('#revision').textContent(),'Saved revision 0');assert.equal(await items.getByRole('listitem').count(),0);
  await deadline.check();await privacy.selectOption('category');await cancel.click();await status('Edits cancelled.');assert.equal(await deadline.isChecked(),false);assert.equal(await privacy.inputValue(),'generic');assert.equal(fixture.evidence().receipts,0);
  for(const label of ['Deadline','Reply','Next step','Idea'])await page.getByRole('checkbox',{name:label,exact:true}).check();await privacy.selectOption('category');
  await save.click();await status('Preferences saved.');assert.deepEqual(await items.getByRole('listitem').allTextContents(),['Deadline','Reply','Next step']);assert.equal(fixture.evidence().ownerPreferences.revision,1);assert.equal(fixture.evidence().receipts,1);
  await host.close();await reload.click();await status('Preferences unavailable. Reload to check access.');assert.ok(!await panel.isVisible()&&!await today.isVisible());
  host=await fixture.start(port,session);await reload.click();await status('Saved settings loaded.');assert.equal(await page.locator('#revision').textContent(),'Saved revision 1');assert.ok(await deadline.isChecked());
  let writes=0;page.on('request',r=>{if(r.url()===url+'/fixture/preferences'&&r.method()==='POST')writes++;});
  await limit.selectOption('1');host.omitNextSaveBody();await save.click();
  await status('Save outcome unknown. Reload saved settings before editing.');assert.ok(!await panel.isVisible()&&!await today.isVisible());assert.equal(fixture.evidence().ownerPreferences.revision,2);assert.equal(fixture.evidence().receipts,2);assert.equal(writes,1);
  await reload.click();await status('Saved settings loaded.');assert.equal(writes,1);assert.equal(await page.locator('#revision').textContent(),'Saved revision 2');assert.equal(await limit.inputValue(),'1');assert.equal(fixture.evidence().receipts,2);assert.deepEqual(await items.getByRole('listitem').allTextContents(),['Deadline']);
  await reply.uncheck();const independent=fixture.open();try{independent.setPreferences(owner,2,'independent-browser-change',{...selected,quietHours:{timeZone:'UTC',startMinute:660,endMinute:780}});}finally{independent.close();}
  await save.click();await status('Settings changed. Reload saved settings before editing.');assert.ok(await save.isDisabled());assert.equal(await reply.isChecked(),false);assert.ok(!await today.isVisible());assert.equal(fixture.evidence().receipts,3);
  await reload.click();await status('Saved settings loaded.');assert.ok(await reply.isChecked());assert.equal(await page.locator('#revision').textContent(),'Saved revision 3');assert.equal(await page.locator('#today-status').textContent(),'Quiet hours active.');assert.equal(await items.getByRole('listitem').count(),0);
  for(const width of [320,390,1440]){await page.setViewportSize({width,height:844});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));if(process.env.SCREENSHOT_DIR&&width!==320)await page.screenshot({path:join(process.env.SCREENSHOT_DIR,`preferences-${width}.png`),fullPage:true});}
  const route=url+'/fixture/preferences';await page.route(route,r=>r.fulfill({status:200,contentType:'application/json',body:JSON.stringify({revision:3,settings:selected,today:{quiet:false,labels:[],source:'private-response-canary'}})}));
  await reload.click();await status('Preferences unavailable. Reload to check access.');assert.ok(!await panel.isVisible()&&!await today.isVisible());assert.ok(!(await page.locator('body').textContent()).includes('private-response-canary'));await page.unroute(route);
  await reload.click();await status('Saved settings loaded.');fixture.setRead(false);await reload.click();await status('Preferences unavailable. Reload to check access.');assert.ok(!await panel.isVisible()&&!await today.isVisible());
  const after=fixture.evidence();assert.deepEqual(after.events,original.events);assert.deepEqual(after.foreignPreferences,original.foreignPreferences);assert.equal(after.receipts,3);assert.deepEqual(external,[]);assert.deepEqual(errors,[]);
  process.stdout.write('Actual sandboxed Chromium: native preference edit/cancel/save, durable close/reopen, omitted committed reply and manual reload (no UI retry), stale conflict, quiet preview, malformed/revoked response hiding and responsive widths passed.\n');
}finally{try{await browser?.close();}finally{await host?.close();}}
