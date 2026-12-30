import assert from 'node:assert/strict';
import {join} from 'node:path';
import {createFixture,forbiddenDisplay,newer,original} from './fixture.ts';
import {INSPECTION_PATH,SESSION_HEADER} from './shape.ts';

if(!process.env.PLAYWRIGHT_MODULE||!process.env.CHROMIUM_PATH)throw new Error('Use independently installed Playwright and sandbox-capable Chromium.');
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE);
const fixture=createFixture(),before=fixture.evidence();
function deadline(promise,label){
  let timer;
  const timeout=new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error(label+' timed out')),5000);});
  return Promise.race([promise,timeout]).finally(()=>clearTimeout(timer));
}
let browser,host;
try{
  browser=await chromium.launch({
    executablePath:process.env.CHROMIUM_PATH,headless:true,chromiumSandbox:true,
    args:['--disable-background-networking','--disable-component-update','--disable-dev-shm-usage','--disable-gpu','--renderer-process-limit=2'],
  });
  host=await fixture.start();
  const {url,session}=host,endpoint=url+INSPECTION_PATH;
  const context=await browser.newContext({viewport:{width:390,height:844},serviceWorkers:'block'});
  const external=[],requests=[],errors=[];
  await context.route('**/*',route=>{
    const request=route.request(),target=new URL(request.url());
    if(target.origin!==url){external.push(target.origin);return route.abort();}
    if(request.isNavigationRequest()&&target.pathname==='/'&&!target.search){
      return route.continue({headers:{...request.headers(),[SESSION_HEADER]:session}});
    }
    return route.continue();
  });
  const page=await context.newPage();
  page.setDefaultTimeout(5000);
  page.on('pageerror',()=>errors.push('Page error'));
  page.on('request',request=>requests.push(request));
  const open=page.getByRole('button',{name:'Inspect pinned skill',exact:true});
  const refresh=page.getByRole('button',{name:'Refresh inspection',exact:true});
  const close=page.getByRole('button',{name:'Close inspection',exact:true});
  const details=page.getByRole('region',{name:'Pinned skill details',exact:true});
  const loaded='Pinned skill loaded. Refresh to check for changes.';
  const unavailable='Pinned skill unavailable. Refresh to check access.';
  const status=value=>page.waitForFunction(text=>document.querySelector('#status')?.textContent===text,value);
  const clear=async()=>{
    assert.equal(await details.count(),0);
    assert.equal(await page.locator('#skill-title').textContent(),'');
    assert.equal(await page.locator('#markdown').textContent(),'');
    assert.equal(await page.locator('#tools li').count(),0);
  };
  await page.clock.install();
  await page.goto(url);
  assert.ok(await open.isVisible());
  assert.equal(requests.filter(request=>request.url()===endpoint).length,0);
  assert.equal(await page.locator('meta[name="nimmee-fixture-session"]').count(),0);
  await page.keyboard.press('Tab');
  assert.ok(await open.evaluate(node=>node===document.activeElement));
  await page.keyboard.press('Enter');
  await status(loaded);
  assert.ok(await refresh.evaluate(node=>node===document.activeElement));
  assert.equal(await page.locator('#skill-title').textContent(),original.title);
  assert.equal(await page.locator('#markdown').textContent(),original.markdown);
  assert.equal(await page.locator('#revision').textContent(),'1');
  assert.equal(await page.locator('#configuration').textContent(),'Enabled');
  assert.deepEqual(await page.getByRole('list',{name:'Declared tools'}).getByRole('listitem').allTextContents(),['draft.preview','notes.read']);
  assert.equal(await page.locator('#inspection :is(a,script,img,iframe,b,button)').count(),0);
  assert.equal(await page.evaluate(()=>typeof window.syntheticEffect),'undefined');
  const visible=await page.locator('body').textContent();
  for(const value of [...forbiddenDisplay,...fixture.versionDigests,newer.markdown,session])assert.ok(!visible.includes(value));
  assert.deepEqual(fixture.evidence(),before);
  for(const width of [320,390,1440]){
    await page.setViewportSize({width,height:844});
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    if(process.env.SCREENSHOT_DIR&&width!==320)await page.screenshot({path:join(process.env.SCREENSHOT_DIR,`pinned-skill-${width}.png`),fullPage:true});
  }
  await page.keyboard.press('Tab');
  assert.ok(await close.evaluate(node=>node===document.activeElement));
  await page.keyboard.press('Escape');
  await status('Inspection closed.');
  await clear();
  assert.ok(await open.evaluate(node=>node===document.activeElement));

  await open.click();
  await status(loaded);
  let release,announce,completed;
  const holdResponse=new Promise(resolve=>{release=resolve;});
  const held=new Promise(resolve=>{announce=resolve;});
  const done=new Promise(resolve=>{completed=resolve;});
  await page.route(endpoint,async route=>{
    try{
      const response=await route.fetch({timeout:4000});
      announce({ok:true});
      await holdResponse;
      await route.fulfill({response}).catch(()=>{});
    }catch(error){
      announce({ok:false,error});
      await route.abort().catch(()=>{});
    }finally{completed();}
  });
  try{
    await refresh.click();
    const outcome=await deadline(held,'Fixture response hold');
    if(!outcome.ok)throw outcome.error;
    await clear();
    await close.click();
    release();
    await deadline(done,'Released fixture response');
  }finally{
    release();
    await page.unroute(endpoint);
  }
  await status('Inspection closed.');
  await clear();

  await open.click();
  await status(loaded);
  await page.clock.fastForward(60_001);
  await status('Inspection expired. Refresh to check access.');
  await clear();
  await refresh.click();
  await status(loaded);
  fixture.setVersionRead(false);
  await refresh.click();
  await status(unavailable);
  await clear();
  fixture.setVersionRead(true);
  await refresh.click();
  await status(loaded);

  await page.route(endpoint,route=>route.fulfill({
    status:200,contentType:'application/json',
    body:JSON.stringify({pinRevision:1,enabled:true,title:original.title,markdown:original.markdown,declaredTools:[],private:'SYNTHETIC_MALFORMED_CANARY'}),
  }));
  await refresh.click();
  await status(unavailable);
  await clear();
  await page.unroute(endpoint);
  assert.deepEqual(fixture.evidence(),before);
  await refresh.click();
  await status(loaded);

  fixture.movePinDuringNextRead();
  await refresh.click();
  await status(unavailable);
  await clear();
  const drifted=fixture.evidence();
  await refresh.click();
  await status(loaded);
  assert.equal(await page.locator('#markdown').textContent(),newer.markdown);
  assert.equal(await page.locator('#revision').textContent(),'2');
  assert.equal(await page.locator('#configuration').textContent(),'Disabled');
  assert.ok(await page.getByText('No tools declared.').isVisible());
  await page.reload();
  await clear();
  assert.ok(await open.isVisible());
  fixture.setProof(false);
  await open.click();
  await status(unavailable);
  await clear();
  assert.deepEqual(fixture.evidence(),drifted);

  assert.deepEqual(external,[]);
  assert.deepEqual(errors,[]);
  assert.ok(requests.every(request=>request.method()==='GET'&&request.postData()===null));
  for(const request of requests.filter(request=>request.url()===endpoint))assert.equal(await request.headerValue(SESSION_HEADER),session);
  process.stdout.write('Sandboxed Chromium: explicit exact pin, literal hostile text, keyboard and responsive panels, close/expiry/reload/stale/malformed/revoked clear DOM, zero external requests or effects.\n');
}finally{
  try{await browser?.close();}finally{try{await host?.close();}finally{fixture.dispose();}}
}
