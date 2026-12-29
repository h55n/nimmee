import assert from 'node:assert/strict';
import {join} from 'node:path';
import {startFixture} from './fixture.mjs';
if(!process.env.PLAYWRIGHT_MODULE||!process.env.CHROMIUM_PATH)throw new Error('Use independently installed Playwright and sandbox-capable Chromium.');
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE);let browser,release;const external=[],errors=[];
const literal=['First fictional message. नमस्ते\n<literal>','Second fictional message.'];
const loaded='Current read status loaded.';
async function session(manual,run){
  const host=await startFixture(manual);let context;
  try{
    context=await browser.newContext({viewport:{width:390,height:844},reducedMotion:'reduce',extraHTTPHeaders:{'x-nimmee-fixture-session':host.token}});
    await context.route('**/*',route=>{if(new URL(route.request().url()).origin===host.url)return route.continue();external.push('Non-fixture request');return route.abort();});
    const page=await context.newPage();page.setDefaultTimeout(5000);page.on('pageerror',()=>errors.push('Page error'));
    const refresh=page.getByRole('button',{name:'Refresh read status'}),mark=page.getByRole('button',{name:'Mark displayed messages read'}),result=page.getByRole('region',{name:'Selected displayed message window'}),status=page.getByRole('status');
    await page.goto(host.url);await refresh.waitFor();assert.equal(await status.textContent(),'Refresh the selected message window.');assert.equal(await result.isVisible(),false);assert.equal(await mark.getAttribute('aria-disabled'),'true');assert.deepEqual(host.counts(),{refreshes:0,marks:0,receipts:manual?1:0});
    async function action(button,text){await button.focus();await page.keyboard.press('Enter');await page.getByText(text,{exact:true}).waitFor();}
    async function content(read){assert.deepEqual(await result.locator('.read-text').allTextContents(),literal);assert.equal(await result.locator('.read-text *').count(),0);assert.equal(await result.getByText(read?'Read':'Not marked read',{exact:true}).count(),2);assert.equal(host.hasPrivate(await page.locator('body').innerText()),false);}
    await run({host,page,refresh,mark,result,status,action,content});
  }finally{release?.();release=undefined;try{await context?.close();}finally{await host.close();}}
}
try{
  browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH,headless:true,chromiumSandbox:true,args:['--disable-background-networking','--disable-component-update','--disable-dev-shm-usage','--disable-gpu','--renderer-process-limit=2']});
  await session(false,async({host,page,refresh,mark,result,action,content})=>{
    await action(refresh,loaded);await content(false);assert.ok(await result.getByRole('heading',{name:'Displayed range not fully marked read'}).isVisible());assert.equal(await mark.getAttribute('aria-disabled'),'false');assert.deepEqual(host.counts(),{refreshes:1,marks:0,receipts:0});assert.equal(host.read().readThrough,'0');
    for(const width of [320,390,768,1440]){await page.setViewportSize({width,height:844});assert.ok(await refresh.isVisible());assert.ok(await mark.isVisible());assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));}
    if(process.env.SCREENSHOT_DIR)await page.screenshot({path:join(process.env.SCREENSHOT_DIR,'read-marker-desktop.png'),fullPage:true});
    await page.setViewportSize({width:390,height:844});if(process.env.SCREENSHOT_DIR)await page.screenshot({path:join(process.env.SCREENSHOT_DIR,'read-marker-mobile.png'),fullPage:true});
    await action(mark,'Displayed messages marked read.');await content(true);assert.ok(await result.getByRole('heading',{name:'Displayed range marked read'}).isVisible());assert.ok(await result.getByText('Unread state remains.',{exact:true}).isVisible());assert.equal(await mark.getAttribute('aria-disabled'),'true');assert.equal(await mark.evaluate(el=>document.activeElement===el),true);
    assert.deepEqual(host.counts(),{refreshes:1,marks:1,receipts:1});assert.equal(host.read().readThrough,host.selectedThrough);assert.notEqual(host.read().readThrough,host.highestVisible);assert.equal(host.other().readThrough,'0');
    host.reopen();await action(refresh,loaded);await content(true);assert.deepEqual(host.counts(),{refreshes:2,marks:1,receipts:1});
  });
  await session(true,async({host,page,refresh,mark,result,status,action,content})=>{
    await action(refresh,loaded);await content(false);assert.ok(await result.getByText('Manual unread remains set.',{exact:true}).isVisible());assert.deepEqual(host.counts(),{refreshes:1,marks:0,receipts:1});
    host.loseNextMark();await action(mark,'Read change not confirmed. Refresh read status before another action.');
    assert.equal(await result.isVisible(),false);assert.equal(await mark.getAttribute('aria-disabled'),'true');assert.equal(await page.locator('.read-text').count(),0);
    assert.deepEqual(host.counts(),{refreshes:1,marks:1,receipts:2});assert.equal(host.read().readThrough,host.selectedThrough);assert.equal(host.read().manualUnread,true);assert.equal(host.other().readThrough,'0');
    await mark.focus();await page.keyboard.press('Enter');assert.deepEqual(host.counts(),{refreshes:1,marks:1,receipts:2});
    host.reopen();await action(refresh,loaded);await content(true);assert.ok(await result.getByText('Manual unread remains set.',{exact:true}).isVisible());assert.deepEqual(host.counts(),{refreshes:2,marks:1,receipts:2});
    let markHeld;const held=new Promise(resolve=>{markHeld=resolve;});
    await page.route(host.url+'/fixture/refresh',async route=>{await new Promise(resolve=>{release=resolve;markHeld();});await route.continue();});
    await refresh.focus();await page.keyboard.press('Enter');await held;assert.equal(await status.textContent(),'Refreshing read status…');assert.equal(await result.isVisible(),false);assert.equal(await mark.getAttribute('aria-disabled'),'true');assert.deepEqual(host.counts(),{refreshes:2,marks:1,receipts:2});
    host.revoke();release();await page.getByText('The selected displayed-range proof is not currently authorized. No messages are shown.',{exact:true}).waitFor();await page.unroute(host.url+'/fixture/refresh');
    assert.equal(await result.isVisible(),false);assert.equal(await page.locator('.read-text').count(),0);assert.deepEqual(host.counts(),{refreshes:3,marks:1,receipts:2});
    const disposed=await page.evaluate(async()=>{
      const {mountConversationReadMarker}=await import('/view.ts');
      const isolated=document.createElement('div');document.body.append(isolated);
      let finish,reflections=0;
      const deferred=new Promise(resolve=>{finish=resolve;});
      const mounted=mountConversationReadMarker(isolated,{refresh:()=>deferred,mark:()=>Promise.resolve({kind:'unknown'})});
      isolated.querySelector('button').click();mounted.dispose();
      finish(new Proxy({kind:'denied'},{getPrototypeOf(value){reflections++;return Object.getPrototypeOf(value);}}));
      await Promise.resolve();await Promise.resolve();
      const observed={reflections,children:isolated.childElementCount};isolated.remove();return observed;
    });
    assert.deepEqual(disposed,{reflections:0,children:0});assert.deepEqual(host.counts(),{refreshes:3,marks:1,receipts:2});
    const endpoint=host.url+'/fixture/mark',headers={'x-nimmee-fixture-session':host.token,'Content-Type':'application/json','Origin':host.url};
    assert.equal((await fetch(endpoint,{method:'POST',headers:{'Content-Type':'application/json','Origin':host.url},body:'{}'})).status,404);
    assert.equal((await fetch(endpoint,{method:'POST',headers:{...headers,Origin:'http://127.0.0.1:1'},body:'{}'})).status,400);
    assert.equal((await fetch(endpoint,{method:'POST',headers,body:'{"through":"999"}'})).status,400);
    assert.equal((await fetch(endpoint,{method:'POST',headers,body:'[]'})).status,400);
    assert.equal((await fetch(host.url+'/unlisted',{headers})).status,404);assert.deepEqual(host.counts(),{refreshes:3,marks:1,receipts:2});
  });
  assert.deepEqual(external,[]);assert.deepEqual(errors,[]);process.stdout.write('Actual sandboxed Chromium: explicit selected-window read marker, literal text, keyboard and four widths, later undisplayed messages remain unread, independent viewer/manual unread, committed empty response/manual refresh, native reopen, held refresh proof revocation and exact loopback admission passed.\n');
}finally{await browser?.close();}
