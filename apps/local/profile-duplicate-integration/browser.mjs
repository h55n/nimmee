import assert from 'node:assert/strict';
import {startPreview} from './server.ts';
import {original,source,destination} from './fixture.ts';
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE??'playwright');
const preview=await startPreview(),{fixture,url,session}=preview;let browser;
try{
  browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH??undefined,headless:true,chromiumSandbox:true,args:['--disable-dev-shm-usage','--disable-gpu','--renderer-process-limit=2']});
  const context=await browser.newContext({viewport:{width:390,height:844},reducedMotion:'reduce',extraHTTPHeaders:{'x-nimmee-fixture-session':session}});
  const page=await context.newPage(),errors=[],external=[],requests=[];page.setDefaultTimeout(5000);
  page.on('pageerror',()=>errors.push('page error'));page.on('request',r=>{if(new URL(r.url()).pathname.startsWith('/fixture/'))requests.push({method:r.method(),path:new URL(r.url()).pathname,body:r.postDataJSON()});});
  await context.route('**/*',r=>{if(new URL(r.request().url()).origin===url)return r.continue();external.push('external');return r.abort();});
  const status=async expected=>page.waitForFunction(value=>document.getElementById('status')?.textContent===value,expected);
  const name=page.getByLabel('New profile name'),instructions=page.getByRole('checkbox',{name:'Include instructions'}),reviewButton=page.getByRole('button',{name:'Review copy'}),apply=page.getByRole('button',{name:'Apply approved copy'}),cancel=page.getByRole('button',{name:'Cancel review'}),reload=page.getByRole('button',{name:'Reload saved state'}),review=page.getByRole('region',{name:'Review exact profile copy'}),result=page.locator('#result');
  const before=fixture.evidence();await page.goto(url);await status('Saved state loaded.');
  assert.equal(await page.locator('#source-name').textContent(),original.name);assert.equal(await instructions.isChecked(),false);assert.ok(!(await page.locator('body').textContent()).includes(original.instructions));
  assert.equal(await page.locator('body').getByText('Foreign private canary',{exact:true}).count(),0);
  async function prepare(label,copy=false){await name.fill(label);if(copy)await instructions.check();else await instructions.uncheck();const evidence=fixture.evidence();await reviewButton.press('Enter');await status('Exact copy ready. Independent approval is required before applying.');assert.deepEqual(fixture.evidence(),evidence);assert.ok(await page.locator('#review-heading').evaluate(n=>n===document.activeElement));assert.ok(await name.isDisabled());assert.ok(await review.isVisible());return evidence;}
  await prepare('Default cancellation');assert.deepEqual(await review.locator('dd').allTextContents(),['Default cancellation',original.job,'Not included',original.avatar,original.color,original.backdrop,'Off']);assert.equal(await review.locator('img').count(),0);
  assert.ok(!(await review.textContent()).includes(original.instructions));
  fixture.approveSeparateReview();await cancel.press('Enter');await status('Review cancelled. No profile was copied.');assert.ok(await name.evaluate(n=>n===document.activeElement));assert.ok(!await review.isVisible());assert.deepEqual(fixture.evidence(),before);
  await prepare('Unapproved');await apply.press('Enter');await status('No independent approval. Reload to review again.');assert.deepEqual(fixture.evidence(),before);assert.ok(await reload.evaluate(n=>n===document.activeElement));assert.equal(await page.locator('#facts').textContent(),'');
  await reload.click();await status('Saved state loaded.');
  await prepare('Default copied');fixture.approveSeparateReview();await apply.press('Enter');await status('Profile copied. Reload saved state to review another copy.');assert.equal(await result.locator('#result-value').textContent(),'Default copied · Revision 1');assert.ok(await result.locator('h2').evaluate(n=>n===document.activeElement));
  const committed=fixture.evidence();assert.equal(committed.agents.length,before.agents.length+1);assert.equal(committed.versions.length,before.versions.length+1);assert.equal(committed.receipts.length,before.receipts.length+1);assert.deepEqual(committed.agents.filter(a=>a.workspace!==destination.workspaceId),before.agents);
  const copy=committed.agents.find(a=>a.workspace===destination.workspaceId);assert.ok(copy);assert.deepEqual(JSON.parse(committed.versions.find(v=>v.id===copy.id).profile),{...original,name:'Default copied',instructions:'',notifications:'off'});
  fixture.reopen();assert.deepEqual(fixture.nativeReplay(),{id:copy.id,revision:1,replay:true});assert.deepEqual(fixture.evidence(),committed);
  await reload.click();await status('Saved state loaded.');assert.equal(await result.locator('#result-value').textContent(),'Default copied · Revision 1');assert.equal(await instructions.isChecked(),false);
  const earlier=fixture.read().lastCopy;assert.ok(earlier);assert.equal(earlier.name,'Default copied');
  await prepare('Default copied');const refusedBefore=fixture.evidence(),refusedRequests=requests.length;
  await page.route(url+'/fixture/apply',async route=>{
    const denied=await route.fetch();assert.equal(denied.status(),409);await route.abort();
  });
  await apply.click();await status('Copy outcome unknown. Reload saved state to inspect.');await page.unroute(url+'/fixture/apply');
  assert.deepEqual(fixture.evidence(),refusedBefore);assert.deepEqual(requests.slice(refusedRequests).map(r=>[r.method,r.path]),[['POST','/fixture/apply']]);
  await reload.click();await status('This copy outcome remains unknown. Latest saved state loaded; no result for this attempt was observed.');
  assert.equal(await result.locator('h2').textContent(),'Earlier observed saved copy');assert.equal(await result.locator('#result-value').textContent(),'Default copied · Revision 1');
  assert.equal(fixture.read().lastCopy?.observation,earlier.observation);assert.deepEqual(fixture.evidence(),refusedBefore);
  await prepare('Default copied',true);assert.equal(await review.locator('pre').textContent(),original.instructions);assert.equal(await review.locator('img').count(),0);
  for(const width of [320,390,1440]){await page.setViewportSize({width,height:844});for(const scheme of ['light','dark']){await page.emulateMedia({colorScheme:scheme});await page.evaluate(()=>{document.documentElement.style.fontSize='200%';});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));await page.evaluate(()=>{document.documentElement.style.fontSize='';});}}
  fixture.approveSeparateReview();fixture.competingEdit();const edited=fixture.evidence();await apply.click();await status('Source profile or review changed. Reload to review again.');assert.deepEqual(fixture.evidence(),edited);assert.equal(await page.locator('#facts').textContent(),'');
  await reload.click();await status('Saved state loaded.');assert.equal(await page.locator('#source-revision').textContent(),'2');assert.equal(await instructions.isChecked(),false);
  await prepare('Default copied',true);fixture.approveSeparateReview();preview.omitNextApplyBody();
  const beforeLost=fixture.evidence(),requestStart=requests.length;await apply.click();await status('Copy outcome unknown. Reload saved state to inspect.');assert.deepEqual(requests.slice(requestStart).map(r=>[r.method,r.path]),[['POST','/fixture/apply']]);assert.ok(!await result.isVisible());assert.equal(await page.locator('#facts').textContent(),'');
  const lost=fixture.evidence();assert.equal(lost.agents.length,beforeLost.agents.length+1);assert.equal(lost.receipts.length,beforeLost.receipts.length+1);
  fixture.reopen();const reads=requests.length;await reload.click();await status('Copy outcome reconciled. Saved state loaded.');assert.deepEqual(requests.slice(reads).map(r=>[r.method,r.path]),[['GET','/fixture/state']]);assert.equal(await result.locator('h2').textContent(),'Recovered exact saved copy');assert.equal(await result.locator('#result-value').textContent(),'Default copied · Revision 1');assert.deepEqual(fixture.evidence(),lost);const recovered=fixture.read().lastCopy;assert.ok(recovered);assert.notEqual(recovered.observation,earlier.observation);assert.ok(!(await page.locator('body').textContent()).includes(recovered.observation));
  const exact=lost.versions.filter(v=>v.workspace===destination.workspaceId).map(v=>JSON.parse(v.profile)).find(p=>p.name==='Default copied'&&p.instructions===original.instructions);assert.deepEqual(exact,{...original,name:'Default copied',notifications:'off'});
  await page.evaluate(()=>{
    const fetchOriginal=window.fetch;
    window.fetch=async (...args)=>{
      const response=await fetchOriginal(...args);
      if(String(args[0])!='/fixture/state')return response;
      return new Promise(resolve=>{window.releaseLateCopyRead=()=>{window.fetch=fetchOriginal;resolve(response);};});
    };
  });
  const stalledRequests=requests.length;await reload.click();await page.waitForFunction(()=>typeof window.releaseLateCopyRead==='function');
  await page.waitForFunction(()=>document.getElementById('status')?.textContent==='Profile copy unavailable. Reload to check access.',null,{timeout:8000});
  assert.ok(!await result.isVisible());assert.equal(await page.locator('#source-name').textContent(),'');assert.ok(await reload.isEnabled());
  await page.evaluate(()=>window.releaseLateCopyRead());await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
  assert.ok(!await result.isVisible());assert.equal(await page.locator('#source-name').textContent(),'');assert.deepEqual(requests.slice(stalledRequests).map(r=>[r.method,r.path]),[['GET','/fixture/state']]);assert.deepEqual(fixture.evidence(),lost);
  await reload.click();await status('Saved state loaded.');
  await prepare('Revoked');fixture.approveSeparateReview();fixture.setSourceCopy(false);await apply.click();await status('Profile copy unavailable. Reload to check access.');assert.ok(!await review.isVisible()&&!await result.isVisible());assert.equal(await name.inputValue(),'');assert.deepEqual(fixture.evidence(),lost);assert.throws(()=>fixture.nativeReplay(),/not_authorized/);
  await reload.click();await status('Profile copy unavailable. Reload to check access.');assert.equal(await page.locator('#source-name').textContent(),'');
  const body=await page.locator('body').textContent();for(const a of lost.agents)assert.ok(!body.includes(a.id));assert.ok(!body.includes(source.workspaceId)&&!body.includes(destination.workspaceId));
  assert.deepEqual(external,[]);assert.deepEqual(errors,[]);
  process.stdout.write('Actual sandboxed Chromium: fixed source/destination, exact default and opt-in copy, independent approval, cancel, source change, receipt replay, lost response/manual read, bounded late read, revocation, 320/390/1440 light/dark 200%, no external requests.\n');
}finally{try{await browser?.close();}finally{await preview.close();}}
