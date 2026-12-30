import assert from 'node:assert/strict';
import {join} from 'node:path';
import {startFixture} from './fixture.mjs';
if(!process.env.PLAYWRIGHT_MODULE||!process.env.CHROMIUM_PATH)throw new Error('Use independently installed Playwright and sandbox-capable Chromium.');
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE);
const host=await startFixture();let browser,release;
const external=[],errors=[];
try{
  browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH,headless:true,chromiumSandbox:true,args:['--disable-background-networking','--disable-component-update','--disable-dev-shm-usage','--disable-gpu','--renderer-process-limit=2']});
  const context=await browser.newContext({viewport:{width:390,height:844},reducedMotion:'reduce',extraHTTPHeaders:{'x-nimmee-fixture-session':host.token}});
  await context.route('**/*',route=>{if(new URL(route.request().url()).origin===host.url)return route.continue();external.push('Non-fixture request');return route.abort();});
  const page=await context.newPage();page.setDefaultTimeout(5000);page.on('pageerror',()=>errors.push('Page error'));
  const button=page.getByRole('button',{name:'Check current candidates'}),result=page.getByRole('region',{name:'Provider candidate results'}),filter=page.getByLabel('Filter checked providers'),status=page.getByRole('status');
  const codex=()=>result.getByRole('article').filter({has:page.getByRole('heading',{name:'Codex',exact:true})});
  const checked='Candidate metadata checked. Version is unverified. Connection is untested.';
  await page.goto(host.url);await button.waitFor();
  assert.equal(host.checks(),0);assert.equal(await status.textContent(),'No candidate check yet.');assert.equal(await result.isVisible(),false);
  await button.focus();await page.keyboard.press('Enter');await page.getByText(checked,{exact:true}).waitFor();
  assert.equal(host.checks(),1);assert.equal(await button.evaluate(el=>document.activeElement===el),true);
  assert.equal(await result.getByRole('article').count(),3);assert.ok(await codex().getByText('Candidate found',{exact:true}).isVisible());
  assert.ok(await result.getByText('Indeterminate',{exact:true}).isVisible());
  const details=codex().locator('summary');await details.focus();await page.keyboard.press('Enter');assert.equal(await codex().locator('details').evaluate(el=>el.open),true);
  assert.ok(await codex().getByText('Regular file with execute mode',{exact:true}).isVisible());
  await filter.selectOption('gemini');assert.equal(await result.getByRole('article').count(),1);assert.ok(await result.getByRole('heading',{name:'Gemini'}).isVisible());assert.ok(await result.getByText('No candidate found',{exact:true}).isVisible());
  await result.locator('summary').focus();await page.keyboard.press('Enter');assert.ok(await result.getByText('Approved root 2 · Custom selection',{exact:true}).isVisible());assert.ok(await result.getByText('Missing',{exact:true}).isVisible());assert.equal(host.checks(),1);
  assert.equal(host.hasPrivate(await page.locator('body').innerText()),false);assert.equal(host.markerExists(),false);
  await filter.selectOption('all');
  for(const width of [320,390,768,1440]){await page.setViewportSize({width,height:844});assert.ok(await button.isVisible());assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));}
  await page.setViewportSize({width:390,height:844});
  if(process.env.SCREENSHOT_DIR)await page.screenshot({path:join(process.env.SCREENSHOT_DIR,'candidate-mobile.png'),fullPage:true});
  host.setCodexExecutable(false);
  let markHeld;const held=new Promise(resolve=>{markHeld=resolve;});
  await page.route(host.url+'/fixture/check',async route=>{await new Promise(resolve=>{release=resolve;markHeld();});await route.continue();});
  await button.focus();await page.keyboard.press('Enter');let heldTimer;try{await Promise.race([held,new Promise((_,reject)=>{heldTimer=setTimeout(()=>reject(new Error('Actual candidate request was not held')),5000);})]);}finally{clearTimeout(heldTimer);}
  assert.equal(await status.textContent(),'Checking approved candidates…');assert.equal(await result.isVisible(),false);assert.equal(await button.getAttribute('aria-disabled'),'true');assert.equal(host.checks(),1);
  await page.keyboard.press('Enter');assert.equal(host.checks(),1);
  release();await page.getByText(checked,{exact:true}).waitFor();await page.unroute(host.url+'/fixture/check');
  assert.equal(host.checks(),2);assert.ok(await codex().getByText('No candidate found',{exact:true}).isVisible());
  assert.equal(await codex().getByText('Candidate found',{exact:true}).count(),0);
  if(process.env.SCREENSHOT_DIR){await page.setViewportSize({width:1440,height:900});await page.screenshot({path:join(process.env.SCREENSHOT_DIR,'candidate-desktop.png'),fullPage:true});}
  host.revoke();await button.focus();await page.keyboard.press('Enter');
  await page.getByText('The selected inspection is not currently authorized. No result is shown.',{exact:true}).waitFor();
  assert.equal(host.checks(),3);assert.equal(await result.isVisible(),false);assert.equal(await filter.isVisible(),false);
  assert.equal(await page.getByRole('heading',{name:'Codex',exact:true}).count(),0);assert.equal(host.markerExists(),false);
  const disposed=await page.evaluate(async()=>{
    const {mountProviderCandidateReview}=await import('/view.ts');
    const isolated=document.createElement('div');document.body.append(isolated);
    let finish,reflections=0;
    const deferred=new Promise(resolve=>{finish=resolve;});
    const view=mountProviderCandidateReview(isolated,()=>deferred);
    isolated.querySelector('button').click();view.dispose();
    finish(new Proxy({kind:'denied'},{getPrototypeOf(value){reflections++;return Object.getPrototypeOf(value);}}));
    await Promise.resolve();await Promise.resolve();
    const observed={reflections,children:isolated.childElementCount};isolated.remove();return observed;
  });
  assert.deepEqual(disposed,{reflections:0,children:0});
  assert.equal(host.checks(),3);
  const endpoint=host.url+'/fixture/check',headers={'x-nimmee-fixture-session':host.token,'Content-Type':'application/json','Origin':host.url};
  assert.equal((await fetch(endpoint,{method:'POST',headers:{'Content-Type':'application/json','Origin':host.url},body:'{}'})).status,404);
  assert.equal((await fetch(endpoint,{method:'POST',headers:{...headers,Origin:'http://127.0.0.1:1'},body:'{}'})).status,400);
  assert.equal((await fetch(endpoint,{method:'POST',headers,body:'{"selection":"fictional"}'})).status,400);
  assert.equal((await fetch(endpoint,{method:'POST',headers,body:'[]'})).status,400);
  assert.equal((await fetch(host.url+'/unlisted',{headers})).status,404);
  const extra=Object.fromEntries(Array.from({length:33},(_,i)=>['x-extra-'+i,'1']));
  assert.equal((await fetch(endpoint,{method:'POST',headers:{...headers,...extra},body:'{}'})).status,404);
  assert.equal(host.checks(),3);assert.deepEqual(external,[]);assert.deepEqual(errors,[]);
  process.stdout.write('Actual sandboxed Chromium: explicit native candidate metadata, keyboard check/details, local filter, four widths, held refresh clearing, changed file metadata, revoked consent, no execution and exact loopback admission passed.\n');
}finally{release?.();try{await browser?.close();}finally{await host.close();}}
