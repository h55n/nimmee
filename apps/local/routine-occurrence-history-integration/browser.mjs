import assert from 'node:assert/strict';
import { seedHistory } from './fixture.ts';
import { startHistoryFixture } from './server.ts';
if(!process.env.CHROMIUM_PATH||!process.env.PLAYWRIGHT_MODULE)throw Error('Use verified sandboxed browser');
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE);
const f=seedHistory(),server=await startHistoryFixture(f);
function deadline(promise,label){let timer;const timeout=new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error(label+' timed out')),6000);});return Promise.race([promise,timeout]).finally(()=>clearTimeout(timer));}
let browser;
try{
  const before=f.snapshot();
  browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH,headless:true,chromiumSandbox:true,
    args:['--disable-background-networking','--disable-component-update']});
  const context=await browser.newContext({viewport:{width:390,height:844},extraHTTPHeaders:{'x-nimmee-fixture-session':server.session}});
  const external=[],errors=[],paths=[];
  await context.route('**/*',route=>{if(new URL(route.request().url()).origin===server.url){paths.push(new URL(route.request().url()).pathname);return route.continue();}external.push('external');return route.abort();});
  const page=await context.newPage();page.setDefaultTimeout(5000);page.on('pageerror',()=>errors.push('error'));
  const button=name=>page.getByRole('button',{name,exact:true});
  const detail=page.getByRole('region',{name:'Original schedule'}),list=page.getByRole('list',{name:'Occurrence history'});
  const status=text=>page.waitForFunction(text=>document.getElementById('status').textContent===text,text);
  const focus=locator=>locator.evaluate(el=>document.activeElement===el);
  await page.goto(server.url);
  await button('Open history').press('Enter');await status('Occurrence history loaded.');
  assert.ok(await focus(page.getByRole('heading',{name:'Selected routine'})));
  assert.equal(await list.getByRole('listitem').count(),2);
  assert.ok(await list.getByText('Late · 2026-12-01T00:02:00.000Z',{exact:true}).isVisible());
  await button('Review original schedule').first().press('Enter');await status('Original schedule loaded.');
  assert.ok(await focus(page.getByRole('heading',{name:'Original schedule'})));
  assert.ok(await detail.getByText('UTC',{exact:true}).isVisible());
  assert.ok(await detail.getByText('Latest within 120 seconds',{exact:true}).isVisible());
  await button('More occurrences').press('Enter');await status('Occurrence history loaded.');
  assert.equal(await detail.isVisible(),false);
  assert.ok(await list.getByText('Skipped span · 2026-12-01T00:03:00.000Z through 2026-12-01T00:04:59.999Z',{exact:true}).isVisible());
  await button('More occurrences').press('Enter');await status('Occurrence history loaded.');
  await button('Review original schedule').first().press('Enter');await status('Original schedule loaded.');
  assert.ok(await detail.getByText('Europe/Paris',{exact:true}).isVisible());
  assert.ok(await detail.getByText('Skip missed occurrences',{exact:true}).isVisible());
  assert.ok(await detail.getByText('Every 120 seconds from 2026-12-01T00:00:00.000Z',{exact:true}).isVisible());
  for(const width of [320,390,768,1440]){await page.setViewportSize({width,height:844});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));}
  await page.setViewportSize({width:320,height:844});await page.evaluate(()=>document.documentElement.style.fontSize='200%');
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await page.evaluate(()=>document.documentElement.style.fontSize='');
  await button('Close history').press('Escape');assert.ok(await focus(button('Open history')));
  assert.equal(await list.getByRole('listitem').count(),0);assert.equal(await detail.isVisible(),false);
  await button('Open history').press('Enter');await status('Occurrence history loaded.');
  const entered=Promise.withResolvers(),release=Promise.withResolvers(),finished=Promise.withResolvers();
  await page.route('**/fixture/occurrence/*',async route=>{
    try{const response=await route.fetch({timeout:4000,maxRedirects:0,maxRetries:0});entered.resolve(true);await deadline(release.promise,'Release');await route.fulfill({response}).catch(()=>{});}
    catch{entered.resolve(false);await route.abort().catch(()=>{});}
    finally{finished.resolve();}
  });
  try{
    await button('Review original schedule').first().press('Enter');assert.equal(await deadline(entered.promise,'Held response'),true);
    await button('Close history').press('Enter');assert.ok(await focus(button('Open history')));
  }finally{release.resolve();try{await deadline(finished.promise,'Released response');}finally{await page.unroute('**/fixture/occurrence/*');}}
  assert.equal(await detail.isVisible(),false);
  await button('Open history').press('Enter');await status('Occurrence history loaded.');
  await page.route('**/fixture/occurrence/*',route=>route.fulfill({contentType:'application/json; charset=utf-8',json:{kind:'detail',unexpected:'synthetic-private-canary'}}));
  await button('Review original schedule').first().press('Enter');await status('History unavailable. Refresh to try again.');
  assert.equal(await list.getByRole('listitem').count(),0);assert.equal(await detail.isVisible(),false);
  await page.unroute('**/fixture/occurrence/*');
  await button('Refresh history').press('Enter');await status('Occurrence history loaded.');
  await page.route('**/fixture/occurrence/*',route=>route.fulfill({contentType:'application/json; charset=utf-8',json:{
    kind:'detail',occurrence:{kind:'queued',revision:2,dueAt:'2026-12-01T00:06:00.000Z',recordedAt:'2026-12-01T00:06:00.000Z'},
    schedule:{timeZone:'Europe/Paris',rule:{kind:'interval',anchorUtc:'2026-12-01T00:00:00.000Z',everySeconds:120},missed:{kind:'skip'}}
  }}));
  await button('Review original schedule').first().press('Enter');await status('History unavailable. Refresh to try again.');
  assert.equal(await detail.isVisible(),false);await page.unroute('**/fixture/occurrence/*');
  await button('Refresh history').press('Enter');await status('Occurrence history loaded.');
  for(const body of [Buffer.from(' '.repeat(8193)),Buffer.from([0xff])]){
    await page.route('**/fixture/occurrence/*',route=>route.fulfill({contentType:'application/json; charset=utf-8',body}));
    await button('Review original schedule').first().press('Enter');await status('History unavailable. Refresh to try again.');
    assert.equal(await detail.isVisible(),false);await page.unroute('**/fixture/occurrence/*');
    await button('Refresh history').press('Enter');await status('Occurrence history loaded.');
  }
  server.revoke();await button('Review original schedule').first().press('Enter');await status('History unavailable. Refresh to try again.');
  assert.equal(await list.getByRole('listitem').count(),0);assert.equal(await detail.isVisible(),false);
  assert.equal((await page.locator('body').innerText()).includes('private-'),false);
  assert.deepEqual(await context.cookies(),[]);
  assert.deepEqual(await page.evaluate(()=>[localStorage.length,sessionStorage.length]),[0,0]);
  assert.ok(paths.every(path=>path==='/'||path==='/panel.css'||path==='/panel.mjs'||path==='/fixture/history'||/^\/fixture\/(history|occurrence)\/[a-f0-9]{64}$/.test(path)));
  assert.deepEqual(external,[]);assert.deepEqual(errors,[]);assert.deepEqual(f.snapshot(),before);assert.equal(f.clockReads(),0);
  console.log('Actual sandboxed Chromium: original A/B history, paginated queued/late/skipped, keyboard, responsive, stale/malformed/revoked view cleared, zero writes.');
}finally{await browser?.close();await server.close();f.close();}
