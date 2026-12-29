import assert from 'node:assert/strict';
import {join} from 'node:path';
import {startFixture} from './fixture.mjs';
if(!process.env.PLAYWRIGHT_MODULE||!process.env.CHROMIUM_PATH)throw new Error('Use independently installed Playwright and sandbox-capable Chromium.');
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE);
let browser,release;const external=[],errors=[];
const checked='Current route decision checked. No model was run.';
async function session(scenario,mode,run){
  const host=await startFixture(scenario,mode);let context;
  try{
    context=await browser.newContext({viewport:{width:390,height:844},reducedMotion:'reduce',extraHTTPHeaders:{'x-nimmee-fixture-session':host.token}});
    await context.route('**/*',route=>{if(new URL(route.request().url()).origin===host.url)return route.continue();external.push('Non-fixture request');return route.abort();});
    const page=await context.newPage();page.setDefaultTimeout(5000);page.on('pageerror',()=>errors.push('Page error'));
    const button=page.getByRole('button',{name:'Check selected route'}),result=page.getByRole('region',{name:'Current model route decision'}),status=page.getByRole('status');
    await page.goto(host.url);await button.waitFor();assert.equal(host.checks(),0);assert.equal(await status.textContent(),'No route check yet.');assert.equal(await result.isVisible(),false);
    async function check(text){await button.focus();await page.keyboard.press('Enter');await page.getByText(text,{exact:true}).waitFor();}
    async function evidence(heading,provider,model,mode,cost,latency,quality){
      assert.ok(await result.getByRole('heading',{name:heading,exact:true}).isVisible());
      assert.deepEqual(await result.locator('dd').allTextContents(),[provider,model,mode,cost,latency,quality]);
      assert.equal(host.hasPrivate(await page.locator('body').innerText()),false);
    }
    await run({page,host,button,result,status,check,evidence});
  }finally{release?.();release=undefined;try{await context?.close();}finally{await host.close();}}
}
try{
  browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH,headless:true,chromiumSandbox:true,args:['--disable-background-networking','--disable-component-update','--disable-dev-shm-usage','--disable-gpu','--renderer-process-limit=2']});
  await session('pinned','Economy',async({host,page,button,result,status,check,evidence})=>{
    await check(checked);assert.equal(host.checks(),1);assert.equal(await button.evaluate(el=>document.activeElement===el),true);
    await evidence('Pinned model retained','synthetic-provider-a','synthetic-model-a','Economy','USD 0.001200','800 ms','900 / 1000');
    for(const width of [320,390,768,1440]){await page.setViewportSize({width,height:844});assert.ok(await button.isVisible());assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));}
    await page.emulateMedia({colorScheme:'dark'});assert.equal(await page.evaluate(()=>getComputedStyle(document.documentElement).getPropertyValue('--canvas').trim()),'#141b1c');
    if(process.env.SCREENSHOT_DIR)await page.screenshot({path:join(process.env.SCREENSHOT_DIR,'route-desktop-dark.png'),fullPage:true});
    await page.emulateMedia({colorScheme:'light'});await page.setViewportSize({width:390,height:844});
    if(process.env.SCREENSHOT_DIR)await page.screenshot({path:join(process.env.SCREENSHOT_DIR,'route-mobile.png'),fullPage:true});
    host.setPrimaryConnected(false);await check('A required route is not currently available. No route selected.');assert.equal(host.checks(),2);assert.equal(await result.isVisible(),false);assert.ok(!(await page.locator('body').innerText()).includes('synthetic-model-'));
    host.setPrimaryConnected(true);await check(checked);assert.equal(host.checks(),3);await evidence('Pinned model retained','synthetic-provider-a','synthetic-model-a','Economy','USD 0.001200','800 ms','900 / 1000');
    let markHeld;const held=new Promise(resolve=>{markHeld=resolve;});
    await page.route(host.url+'/fixture/check',async route=>{await new Promise(resolve=>{release=resolve;markHeld();});await route.continue();});
    await button.focus();await page.keyboard.press('Enter');await held;
    assert.equal(await status.textContent(),'Checking selected route…');assert.equal(await result.isVisible(),false);assert.equal(await button.getAttribute('aria-disabled'),'true');assert.equal(host.checks(),3);
    await page.keyboard.press('Enter');assert.equal(host.checks(),3);
    host.revoke();release();await page.getByText('The selected route review is not currently authorized. No model choice is shown.',{exact:true}).waitFor();await page.unroute(host.url+'/fixture/check');
    assert.equal(host.checks(),4);assert.equal(await result.isVisible(),false);assert.ok(!(await page.locator('body').innerText()).includes('synthetic-model-'));
    const disposed=await page.evaluate(async()=>{
      const {mountModelRouteReview}=await import('/view.ts');
      const isolated=document.createElement('div');document.body.append(isolated);
      let finish,reflections=0;
      const pending=new Promise(resolve=>{finish=resolve;});
      const mounted=mountModelRouteReview(isolated,()=>pending);
      isolated.querySelector('button').click();mounted.dispose();
      finish(new Proxy({kind:'denied'},{getPrototypeOf(value){reflections++;return Object.getPrototypeOf(value);}}));
      await Promise.resolve();await Promise.resolve();
      const observed={reflections,children:isolated.childElementCount};isolated.remove();return observed;
    });
    assert.deepEqual(disposed,{reflections:0,children:0});assert.equal(host.checks(),4);
    const endpoint=host.url+'/fixture/check',headers={'x-nimmee-fixture-session':host.token,'Content-Type':'application/json','Origin':host.url};
    assert.equal((await fetch(endpoint,{method:'POST',headers:{'Content-Type':'application/json','Origin':host.url},body:'{}'})).status,404);
    assert.equal((await fetch(endpoint,{method:'POST',headers:{...headers,Origin:'http://127.0.0.1:1'},body:'{}'})).status,400);
    assert.equal((await fetch(endpoint,{method:'POST',headers,body:'{"allowPaid":true}'})).status,400);
    assert.equal((await fetch(endpoint,{method:'POST',headers,body:'[]'})).status,400);
    assert.equal((await fetch(host.url+'/unlisted',{headers})).status,404);assert.equal(host.checks(),4);
  });
  await session('fallback','Economy',async({host,check,evidence})=>{await check(checked);assert.equal(host.checks(),1);await evidence('Explicitly approved fallback selected','synthetic-provider-b','synthetic-model-b','Economy','USD 0.000600','500 ms','850 / 1000');});
  await session('ranked','Intelligence',async({host,page,result,check,evidence})=>{await check(checked);assert.equal(host.checks(),1);await evidence('Ranked among approved routes','synthetic-provider-c','synthetic-model-c','Intelligence','USD 0.001800','300 ms','950 / 1000');host.setTime(115);await check('The current route registry information is stale. No route selected.');assert.equal(host.checks(),2);assert.equal(await result.isVisible(),false);assert.ok(!(await page.locator('body').innerText()).includes('synthetic-model-'));});
  assert.deepEqual(external,[]);assert.deepEqual(errors,[]);process.stdout.write('Actual sandboxed Chromium: fixed pinned/approved fallback/ranked native decisions, exact quote/measurement labels, keyboard, responsive/dark, readiness change, held refresh clearing and revoke, expired snapshot, exact loopback admission passed.\n');
}finally{await browser?.close();}
