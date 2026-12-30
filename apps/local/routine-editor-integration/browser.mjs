import assert from 'node:assert/strict';
import {join} from 'node:path';
import {statfsSync} from 'node:fs';
import {createFixture,owner,selectedId,initial} from './fixture.ts';
if(!process.env.PLAYWRIGHT_MODULE||!process.env.CHROMIUM_PATH)throw new Error('Use an independently installed Playwright module and sandbox-capable Chromium executable.');
const disk=statfsSync(process.cwd(),{bigint:true});if(disk.bavail*disk.bsize<3254779904n)throw new Error('Fixture disk reserve unavailable.');
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE),fixture=createFixture(),original=fixture.evidence(),external=[],errors=[];
let browser,host;
try{
  browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH,headless:true,chromiumSandbox:true,args:['--disable-background-networking','--disable-component-update','--disable-dev-shm-usage','--disable-gpu','--renderer-process-limit=2']});
  host=await fixture.start();const {url,port,session}=host;
  const context=await browser.newContext({viewport:{width:390,height:844},reducedMotion:'reduce',extraHTTPHeaders:{'x-nimmee-fixture-session':session}});
  await context.route('**/*',route=>{if(new URL(route.request().url()).origin===url)return route.continue();external.push('Non-fixture request');return route.abort();});
  const page=await context.newPage();page.setDefaultTimeout(5000);page.on('pageerror',()=>errors.push('Page error'));
  const settings=page.getByRole('region',{name:'Selected calendar schedule'}),review=page.getByRole('region',{name:'Reviewed occurrences'}),list=page.getByRole('list',{name:'Next occurrences'});
  const kind=page.getByLabel('Rule',{exact:true}),zone=page.getByLabel('Time zone (IANA name)'),time=page.getByLabel('Local time'),missed=page.getByLabel('Missed-run policy');
  const preview=page.getByRole('button',{name:'Preview next runs'}),cancel=page.getByRole('button',{name:'Cancel edits'}),save=page.getByRole('button',{name:'Save reviewed schedule'}),reload=page.getByRole('button',{name:'Reload saved schedule'}),keep=page.getByRole('button',{name:'Load latest and keep my edits'});
  const status=async expected=>page.waitForFunction(value=>document.getElementById('status')?.textContent===value,expected);
  const savedRevision=async value=>assert.equal(await page.locator('#revision').textContent(),'Saved revision '+value);
  await page.goto(url);await status('Saved schedule loaded.');await savedRevision(1);assert.equal(await kind.inputValue(),'weekly');assert.equal(await page.locator('#due').textContent(),'Next due UTC: 2024-03-04T09:00:00.000Z');
  await preview.click();await status('Review next occurrences before saving.');assert.equal(await list.getByRole('listitem').count(),3);assert.deepEqual(fixture.evidence(),original);
  await kind.selectOption('annual');assert.ok(!await review.isVisible());assert.ok(await page.getByLabel('Month',{exact:true}).isVisible());await page.getByLabel('Month',{exact:true}).fill('2');await page.getByLabel('Calendar day').fill('29');await preview.click();await status('Review next occurrences before saving.');assert.match(await list.getByRole('listitem').first().textContent(),/2028-02-29T09:00:00.000Z/u);await cancel.click();await status('Edits cancelled.');assert.equal(await kind.inputValue(),'weekly');assert.ok(!await review.isVisible());assert.deepEqual(fixture.evidence(),original);
  await zone.fill('America/New_York');await page.getByLabel('Weekday').selectOption('7');await time.fill('02:30');await preview.click();await status('Review next occurrences before saving.');const dst=await list.getByRole('listitem').allTextContents();assert.match(dst[0],/UTC-05:00.*2024-03-03T07:30:00.000Z/u);assert.match(dst[1],/UTC-04:00.*2024-03-17T06:30:00.000Z/u);await zone.fill('UTC');assert.ok(!await review.isVisible());await cancel.click();await status('Edits cancelled.');assert.deepEqual(fixture.evidence(),original);
  await kind.selectOption('interval');await page.getByLabel('Anchor UTC').fill('2024-03-03T07:30:00.000Z');await page.getByLabel('Elapsed seconds').fill('3600');await missed.selectOption('catch-up');await page.getByLabel('Grace seconds').fill('7200');await page.getByLabel('Maximum catch-up occurrences').fill('3');
  await preview.click();await status('Review next occurrences before saving.');assert.match(await list.getByRole('listitem').first().textContent(),/2024-03-03T07:30:00.000Z/u);assert.deepEqual(fixture.evidence(),original);await save.click();await status('Schedule saved.');await savedRevision(2);assert.equal(fixture.evidence().revisions.length,2);
  await page.getByRole('button',{name:'Pause schedule'}).click();await status('Schedule paused.');await savedRevision(3);assert.equal(await page.locator('#due').textContent(),'No recorded next due.');fixture.setNow('2024-03-03T11:31:00.000Z');await page.getByRole('button',{name:'Resume schedule'}).click();await status('Schedule resumed.');await savedRevision(4);assert.equal(await page.locator('#due').textContent(),'Next due UTC: 2024-03-03T12:30:00.000Z');
  await host.close();await reload.click();await status('Schedule unavailable. Reload to check access.');assert.ok(!await settings.isVisible());host=await fixture.start(port,session);await reload.click();await status('Saved schedule loaded.');await savedRevision(4);assert.equal(await kind.inputValue(),'interval');
  let writes=0;const requests=[];
  page.on('request',r=>{if(!r.url().startsWith(url+'/fixture/'))return;requests.push({path:new URL(r.url()).pathname,method:r.method(),body:r.postDataJSON()});if(r.method()==='POST'&&[url+'/fixture/save',url+'/fixture/enabled'].includes(r.url()))writes++;});
  await kind.selectOption('monthly');await page.getByLabel('Calendar day').fill('15');await time.fill('10:00');await missed.selectOption('skip');await preview.click();await status('Review next occurrences before saving.');host.omitNextMutationBody();await save.click();await status('Mutation outcome unknown. Reload saved schedule.');assert.ok(!await settings.isVisible());assert.equal(fixture.evidence().routine.revision_no,5);assert.equal(writes,1);
  await reload.click();await status('Saved schedule loaded.');await savedRevision(5);assert.equal(await kind.inputValue(),'monthly');assert.equal(await page.getByLabel('Calendar day').inputValue(),'15');assert.equal(writes,1);
  await page.getByLabel('Calendar day').fill('20');await preview.click();await status('Review next occurrences before saving.');const other=fixture.open();try{other.save(owner,selectedId,5,initial,false);}finally{other.close();}await save.click();await status('Schedule or preview changed. Reload and preview again.');assert.ok(!await review.isVisible());assert.equal(await page.getByLabel('Calendar day').inputValue(),'20');assert.ok(await page.getByRole('button',{name:'Pause schedule'}).isDisabled());assert.equal(fixture.evidence().revisions.length,6);
  assert.ok(await keep.isVisible());assert.ok(await keep.evaluate(node=>document.activeElement===node));assert.ok(await page.getByLabel('Calendar day').isDisabled());assert.equal(await page.locator('#revision').textContent(),'');
  const beforeRecovery=fixture.evidence(),beforeRequests=requests.length,beforeWrites=writes;
  await keep.press('Enter');await status('Latest saved schedule loaded. Your edits are retained; preview before saving.');await savedRevision(6);
  assert.deepEqual(requests.slice(beforeRequests).map(({method,path})=>({method,path})),[{method:'GET',path:'/fixture/routine'}]);
  assert.deepEqual(fixture.evidence(),beforeRecovery);assert.equal(writes,beforeWrites);
  assert.equal(await page.locator('#saved-rule').textContent(),'Weekly: Monday 09:00');assert.equal(await page.locator('#saved-zone').textContent(),'Time zone: UTC');assert.equal(await page.locator('#saved-policy').textContent(),'Missed policy: skip');
  assert.equal(await page.locator('#enabled').textContent(),'Schedule paused');assert.equal(await kind.inputValue(),'monthly');assert.equal(await page.getByLabel('Calendar day').inputValue(),'20');assert.equal(await time.inputValue(),'10:00');
  assert.ok(await preview.evaluate(node=>document.activeElement===node));assert.ok(!await keep.isVisible());assert.ok(!await review.isVisible());assert.ok(await page.locator('#save').isDisabled());assert.ok(await page.getByRole('button',{name:'Resume schedule'}).isDisabled());assert.equal(await page.locator('#rule-summary').textContent(),'');
  for(const width of [320,390,1440]){await page.setViewportSize({width,height:844});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));}
  await page.setViewportSize({width:320,height:844});await page.evaluate(()=>{document.documentElement.style.fontSize='200%';});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));await page.evaluate(()=>{document.documentElement.style.fontSize='';});
  await preview.press('Enter');await status('Review next occurrences before saving.');assert.equal(await page.locator('#rule-summary').textContent(),'Monthly: day 20 at 10:00');
  assert.deepEqual(requests.at(-1),{method:'POST',path:'/fixture/preview',body:{expectedRevision:6,spec:{rule:{kind:'monthly',day:20,time:'10:00'},timeZone:'UTC',missed:{kind:'skip'}}}});
  assert.deepEqual(fixture.evidence(),beforeRecovery);assert.equal(writes,beforeWrites);
  await save.click();await status('Schedule saved.');await savedRevision(7);assert.equal(writes,beforeWrites+1);assert.equal(fixture.evidence().revisions.length,7);assert.equal(await page.locator('#enabled').textContent(),'Schedule paused');assert.equal(await page.locator('#saved-rule').textContent(),'Monthly: day 20 at 10:00');assert.equal(requests.at(-1).body.expectedRevision,6);
  async function staleEdit(revision){
    await kind.selectOption('monthly');await page.getByLabel('Calendar day').fill('24');await zone.fill('Pacific/Auckland');
    const other=fixture.open();try{other.save(owner,selectedId,revision,initial,false);}finally{other.close();}
    const before=fixture.evidence(),count=writes;
    await preview.click();await status('Schedule or preview changed. Reload and preview again.');assert.ok(await keep.isVisible());assert.ok(!await review.isVisible());
    assert.deepEqual(fixture.evidence(),before);assert.equal(writes,count);return {before,count};
  }
  await staleEdit(7);await reload.click();await status('Saved schedule loaded.');await savedRevision(8);assert.equal(await kind.inputValue(),'weekly');assert.equal(await zone.inputValue(),'UTC');assert.ok(!await keep.isVisible());
  const route=url+'/fixture/routine';
  for(const [revision,value] of [
    [8,{revision:7,enabled:false,nextDue:null,schedule:initial}],
    [9,{revision:9,enabled:false,nextDue:null,schedule:{...initial,timeZone:'Asia/Kolkata'}}],
    [10,{revision:11,enabled:false,nextDue:null,schedule:initial,owner:'private-response-canary'}]
  ]){
    const {before,count}=await staleEdit(revision);
    await page.route(route,r=>r.fulfill({status:200,contentType:'application/json',body:JSON.stringify(value)}));
    await keep.click();await status('Schedule unavailable. Reload to check access.');assert.ok(!await settings.isVisible());assert.ok(!await keep.isVisible());assert.equal(await zone.inputValue(),'');assert.equal(await page.getByLabel('Calendar day').inputValue(),'');assert.equal(await page.locator('#saved-rule').textContent(),'');assert.ok(!(await page.locator('body').textContent()).includes('private-response-canary'));assert.ok(await reload.evaluate(node=>document.activeElement===node));assert.deepEqual(fixture.evidence(),before);assert.equal(writes,count);
    await page.unroute(route);await reload.click();await status('Saved schedule loaded.');await savedRevision(revision+1);
  }
  const denied=await staleEdit(11);fixture.setAllowed(false);await keep.click();await status('Schedule unavailable. Reload to check access.');assert.ok(!await settings.isVisible());assert.ok(!await keep.isVisible());assert.equal(await zone.inputValue(),'');assert.deepEqual(fixture.evidence(),denied.before);assert.equal(writes,denied.count);
  fixture.setAllowed(true);await reload.click();await status('Saved schedule loaded.');await savedRevision(12);
  const failedRead=await staleEdit(12);await page.route(route,r=>r.abort());await keep.click();await status('Schedule unavailable. Reload to check access.');assert.ok(!await settings.isVisible());assert.ok(!await keep.isVisible());assert.equal(await zone.inputValue(),'');assert.deepEqual(fixture.evidence(),failedRead.before);assert.equal(writes,failedRead.count);
  await page.unroute(route);await reload.click();await status('Saved schedule loaded.');await savedRevision(13);
  await kind.selectOption('monthly');await page.getByLabel('Calendar day').fill('24');await preview.click();await status('Review next occurrences before saving.');
  fixture.setNow('2024-06-01T00:00:00.000Z');
  const sameRevision=fixture.evidence();await save.click();await status('Schedule or preview changed. Reload and preview again.');assert.ok(await keep.isVisible());assert.deepEqual(fixture.evidence(),sameRevision);
  await keep.click();await status('Latest saved schedule loaded. Your edits are retained; preview before saving.');await savedRevision(13);assert.equal(await page.getByLabel('Calendar day').inputValue(),'24');assert.deepEqual(fixture.evidence(),sameRevision);assert.ok(await page.locator('#save').isDisabled());
  await cancel.click();await status('Edits cancelled.');assert.equal(await kind.inputValue(),'weekly');
  const noDirtyWriter=fixture.open();try{noDirtyWriter.save(owner,selectedId,13,initial,false);}finally{noDirtyWriter.close();}
  const noDirty=fixture.evidence();await preview.click();await status('Schedule or preview changed. Reload and preview again.');assert.ok(!await keep.isVisible());assert.ok(await reload.evaluate(node=>node===document.activeElement));assert.deepEqual(fixture.evidence(),noDirty);
  await reload.click();await status('Saved schedule loaded.');await savedRevision(14);
  await zone.fill('not a zone');await preview.click();await status('Check the complete rule, time zone and missed policy.');assert.ok(!await keep.isVisible());assert.deepEqual(fixture.evidence(),noDirty);await cancel.click();await status('Edits cancelled.');

  for(const width of [320,390,1440]){await page.setViewportSize({width,height:844});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));if(process.env.SCREENSHOT_DIR&&width!==320)await page.screenshot({path:join(process.env.SCREENSHOT_DIR,`schedule-${width}.png`),fullPage:true});}
  await page.route(route,r=>r.fulfill({status:200,contentType:'application/json',body:JSON.stringify({revision:14,enabled:false,nextDue:null,schedule:initial,owner:'private-response-canary'})}));await reload.click();await status('Schedule unavailable. Reload to check access.');assert.ok(!await settings.isVisible());assert.ok(!(await page.locator('body').textContent()).includes('private-response-canary'));await page.unroute(route);
  await reload.click();await status('Saved schedule loaded.');fixture.setAllowed(false);await reload.click();await status('Schedule unavailable. Reload to check access.');assert.ok(!await settings.isVisible());
  const after=fixture.evidence();assert.deepEqual(after.foreign,original.foreign);assert.deepEqual(after.foreignRevisions,original.foreignRevisions);assert.deepEqual(after.occurrences,[]);assert.deepEqual(after.outbox,[]);assert.equal(after.revisions.length,14);assert.deepEqual(external,[]);assert.deepEqual(errors,[]);
  process.stdout.write('Actual sandboxed Chromium: native calendar rule edit, reviewed DST/annual/interval preview, cancel without write, exact save, pause/resume, durable close/reopen, omitted committed response and manual reload, conflict recovery with exact fresh preview/save, discarded and revoked/regressed/malformed/offline retained edits, responsive widths. No occurrence or outbox.\n');
}finally{try{await browser?.close();}finally{await host?.close();}}
