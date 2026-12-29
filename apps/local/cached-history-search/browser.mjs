import assert from 'node:assert/strict';
import {join} from 'node:path';
import {startPreview} from './preview.mjs';
import {NOW,HTML_BODY,UNICODE_BODY} from './fixture.ts';
const pw=await import(process.env.PLAYWRIGHT_MODULE??'playwright'),preview=await startPreview();let browser;
try{
  browser=await pw.chromium.launch({executablePath:process.env.CHROMIUM_PATH??undefined,headless:true,chromiumSandbox:true,args:['--disable-dev-shm-usage','--disable-gpu','--renderer-process-limit=2']});
  const context=await browser.newContext({viewport:{width:390,height:844},reducedMotion:'reduce'}),page=await context.newPage();
  const external=[],errors=[];page.setDefaultTimeout(3500);page.on('pageerror',e=>errors.push(e.message));const origin=new URL(preview.url).origin;
  await context.route('**/*',route=>{if(new URL(route.request().url()).origin===origin)return route.continue();external.push('Non-preview request');return route.abort();});
  await page.goto(preview.url);
  const panel=page.getByRole('region',{name:'Cached history search',exact:true}),status=panel.getByRole('status'),query=panel.getByRole('textbox',{name:'Search text (leave empty to browse cache)',exact:true});
  const search=panel.getByRole('button',{name:'Search cache',exact:true}),next=panel.getByRole('button',{name:'Next page',exact:true}),list=panel.getByRole('list',{name:'Cached messages',exact:true}),items=list.getByRole('listitem');
  const wait=async message=>{await panel.getByText(message,{exact:true}).waitFor({state:'visible'});assert.equal(await status.textContent(),message);};
  await wait('Enter search text, or search with an empty field to browse cached messages.');assert.deepEqual(preview.counts(),{searches:0,nexts:0});assert.ok(await next.isDisabled());
  await query.focus();await page.keyboard.type('match');await page.keyboard.press('Enter');await wait('10 cached messages on this page. More results available.');assert.equal(await items.count(),10);
  assert.equal(await items.nth(0).locator('p').textContent(),HTML_BODY);assert.equal(await items.nth(1).locator('p').textContent(),'match 12');assert.equal(await items.nth(0).locator('time').getAttribute('datetime'),new Date(NOW-1000).toISOString());
  assert.equal(await list.locator('img,a').count(),0);assert.equal(await next.isDisabled(),false);
  if(process.env.SCREENSHOT_DIR)await page.screenshot({path:join(process.env.SCREENSHOT_DIR,'cached-search-mobile-390.png')});
  await next.click();await wait('4 cached messages on this page. No next page.');assert.equal(await items.count(),4);assert.equal(await items.nth(0).locator('p').textContent(),'match 03');assert.equal(await items.nth(3).locator('p').textContent(),UNICODE_BODY);assert.ok(await next.isDisabled());
  const beforeEdit=preview.counts();await query.fill('Match');await wait('Search text changed. Search cache to continue.');assert.equal(await items.count(),0);assert.deepEqual(preview.counts(),beforeEdit);
  await search.click();await wait('1 cached message on this page. No next page.');assert.equal(await items.nth(0).locator('p').textContent(),'Match uppercase only');
  await query.fill('%_');await search.click();await wait('1 cached message on this page. No next page.');assert.equal(await items.nth(0).locator('p').textContent(),'match 01 literal %_');
  await query.fill('नमस्ते');await search.click();await wait('1 cached message on this page. No next page.');assert.equal(await items.nth(0).locator('p').textContent(),UNICODE_BODY);
  const invalid=preview.counts();await query.fill('é'.repeat(129));await search.click();await wait('Search text exceeds the supported limit or is invalid.');assert.deepEqual(preview.counts(),invalid);assert.equal(await items.count(),0);
  await query.fill('match');await search.click();await wait('10 cached messages on this page. More results available.');preview.reopen();await next.click();await wait('Cached page changed. Search again.');assert.equal(await items.count(),0);assert.ok(await next.isDisabled());
  await search.click();await wait('10 cached messages on this page. More results available.');assert.equal(await items.nth(9).locator('p').textContent(),'match 04');
  assert.deepEqual(preview.deleteFirstAnchor(),{status:'deleted'});await next.click();await wait('Cached page changed. Search again.');assert.equal(await items.count(),0);assert.ok(await next.isDisabled());
  await search.click();await wait('10 cached messages on this page. More results available.');assert.equal(await items.nth(9).locator('p').textContent(),'match 03');
  const beforeMissing=preview.counts(),responsePending=page.waitForResponse(r=>new URL(r.url()).origin===origin&&new URL(r.url()).pathname==='/next'&&r.request().method()==='POST');
  preview.omitNextBody();await next.click();const response=await responsePending;assert.equal(response.status(),200);assert.equal(response.headers()['content-type'],'application/json; charset=utf-8');assert.equal(response.headers()['content-length'],'0');assert.equal((await response.body()).byteLength,0);
  await wait('Cached history unavailable. Search again.');assert.equal(await items.count(),0);assert.ok(await next.isDisabled());assert.deepEqual(preview.counts(),{searches:beforeMissing.searches,nexts:beforeMissing.nexts+1});
  await search.click();await wait('10 cached messages on this page. More results available.');assert.equal(await items.nth(0).locator('p').textContent(),HTML_BODY);await next.click();await wait('3 cached messages on this page. No next page.');assert.equal(await items.nth(2).locator('p').textContent(),UNICODE_BODY);
  for(const width of [320,390,768,1440]){await page.setViewportSize({width,height:820});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));}
  await page.emulateMedia({colorScheme:'dark'});assert.equal(await page.evaluate(()=>getComputedStyle(document.documentElement).getPropertyValue('--canvas').trim()),'#141B1C');
  if(process.env.SCREENSHOT_DIR)await page.screenshot({path:join(process.env.SCREENSHOT_DIR,'cached-search-desktop-dark.png')});
  const heldFailures=[];
  async function heldCase(name,run){try{await run();}catch(error){heldFailures.push(new Error(name,{cause:error}));}}
  async function editWhileHeld(path,trigger,expectedCount){
    const url=origin+path,ready=Promise.withResolvers(),release=Promise.withResolvers(),done=Promise.withResolvers();
    let invoked=false,fault=null;
    const handler=async route=>{
      invoked=true;
      try{
        const actual=await route.fetch({timeout:3500,maxRedirects:0,maxRetries:0});
        const native=await actual.json();
        ready.resolve({status:actual.status(),query:native.query,items:native.items?.length});
        await release.promise;
        await route.fulfill({response:actual});
      }catch(error){fault=error;ready.resolve(null);try{await route.abort();}catch{}}
      finally{done.resolve();}
    };
    await page.route(url,handler,{times:1});
    try{
      const outgoing=page.waitForRequest(r=>r.url()===url&&r.method()==='POST');
      await trigger.click();await outgoing;
      const actual=await ready.promise;if(fault)throw fault;
      assert.deepEqual(actual,{status:200,query:'match',items:expectedCount});
      assert.equal(await panel.getAttribute('aria-busy'),'true');assert.ok(await query.isDisabled());
      await query.evaluate(node=>{
        node.value='Match';
        node.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertFromComposition',data:'Match',isComposing:false}));
      });
      assert.equal(await query.inputValue(),'Match');assert.equal(await items.count(),0);
      release.resolve();await done.promise;if(fault)throw fault;
      await page.waitForFunction(()=>document.querySelector('[aria-label="Cached history search"]')?.getAttribute('aria-busy')==='false');
      assert.equal(await query.inputValue(),'Match');
      assert.equal(await status.textContent(),'Search text changed. Search cache to continue.');
      assert.equal(await items.count(),0);assert.ok(await next.isDisabled());assert.ok(await search.isEnabled());
    }finally{release.resolve();if(invoked)await done.promise;await page.unroute(url,handler);}
  }
  await heldCase('late edit while real search response is held',async()=>{
    await query.fill('match');const before=preview.counts();
    await editWhileHeld('/search',search,10);
    assert.deepEqual(preview.counts(),{searches:before.searches+1,nexts:before.nexts});
    await search.click();await wait('1 cached message on this page. No next page.');
    assert.equal(await items.count(),1);assert.equal(await items.nth(0).locator('p').textContent(),'Match uppercase only');
    assert.deepEqual(preview.counts(),{searches:before.searches+2,nexts:before.nexts});
  });
  await heldCase('late edit while real continuation response is held',async()=>{
    await query.fill('match');await search.click();await wait('10 cached messages on this page. More results available.');
    const before=preview.counts();await editWhileHeld('/next',next,3);
    assert.deepEqual(preview.counts(),{searches:before.searches,nexts:before.nexts+1});
    await search.click();await wait('1 cached message on this page. No next page.');
    assert.equal(await items.nth(0).locator('p').textContent(),'Match uppercase only');
    assert.deepEqual(preview.counts(),{searches:before.searches+1,nexts:before.nexts+1});
  });
  await heldCase('changed field without input event cannot consume old continuation',async()=>{
    await query.fill('match');await search.click();await wait('10 cached messages on this page. More results available.');
    const before=preview.counts();await query.evaluate(node=>{node.value='Match';});
    await next.click();
    await page.waitForFunction(()=>document.querySelector('[aria-label="Cached history search"]')?.getAttribute('aria-busy')==='false');
    assert.equal(await status.textContent(),'Search text changed. Search cache to continue.');
    assert.equal(await items.count(),0);assert.ok(await next.isDisabled());assert.deepEqual(preview.counts(),before);
    await search.click();await wait('1 cached message on this page. No next page.');
    assert.equal(await items.nth(0).locator('p').textContent(),'Match uppercase only');
  });
  if(heldFailures.length)throw new AggregateError(heldFailures,'Actual Chromium held-response query fencing failed.');
  preview.setAllowed(false);await search.click();await wait('Cached history unavailable. Search again.');assert.equal(await items.count(),0);assert.ok(await next.isDisabled());
  const beforeBad=preview.counts(),token=await page.locator('meta[name=fixture-token]').getAttribute('content');assert.ok(token);
  const headers=await fetch(preview.url);assert.match(headers.headers.get('content-security-policy')??'',/connect-src 'self'/);
  assert.equal((await fetch(origin+'/search')).status,404);assert.equal((await fetch(origin+'/README.md')).status,404);
  assert.equal((await fetch(origin+'/next',{method:'POST',headers:{origin,'content-type':'application/json'},body:'{}'})).status,404);
  assert.equal((await fetch(origin+'/search',{method:'POST',headers:{origin:'http://foreign.invalid','content-type':'application/json','x-fixture-token':token},body:'{}'})).status,404);
  assert.equal((await fetch(origin+'/search',{method:'POST',headers:{origin,'content-type':'text/plain','x-fixture-token':token},body:'{}'})).status,404);
  const validHeaders={origin,'content-type':'application/json','x-fixture-token':token};
  assert.equal((await fetch(origin+'/search',{method:'POST',headers:validHeaders,body:JSON.stringify({query:'match',scope:'foreign'})})).status,400);
  assert.equal((await fetch(origin+'/next',{method:'POST',headers:validHeaders,body:JSON.stringify({cursor:'foreign'})})).status,400);
  assert.equal((await fetch(origin+'/search',{method:'POST',headers:validHeaders,body:JSON.stringify({query:'x'.repeat(2048)})})).status,400);
  assert.deepEqual(preview.counts(),beforeBad);assert.deepEqual(external,[]);assert.deepEqual(errors,[]);
  process.stdout.write('Actual Linux cached-history search: literal keyboard query, bounded current pages, restart, deleted cursor, missing response body, explicit new search and denied scope. No provider or message ID lookup.\n');
}finally{try{await browser?.close();}finally{await preview.close();}}
