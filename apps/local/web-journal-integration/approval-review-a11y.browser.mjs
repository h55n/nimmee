import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {join} from 'node:path';
import {statfsSync} from 'node:fs';
import {createFixture,launchFixture} from './runner.ts';
import {parseVersioned,v1} from '../../../packages/contracts/v1/wire.ts';
import {intentDigest} from '../../../packages/contracts/v1/policy.ts';
if(!process.env.PLAYWRIGHT_MODULE||!process.env.CHROMIUM_PATH)throw new Error('Use an independently installed Playwright module and sandbox-capable Chromium executable.');
const disk=statfsSync(process.cwd(),{bigint:true});if(disk.bavail*disk.bsize<3254779904n)throw new Error('Fixture disk reserve unavailable.');
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE);
const config=createFixture(),original=Array.from({length:50},(_,i)=>'Fictional note line '+String(i+1).padStart(2,'0')+': ordinary review text.').join('\n');
let browser,host,decisions=0;
const external=[],errors=[],observations=[];
function ledgerCount(){const db=new DatabaseSync(join(config.directory,'provider-a.sqlite'),{readOnly:true});try{return db.prepare('SELECT count(*) AS total FROM main.notes').get().total;}finally{db.close();}}
try{
  browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH,headless:true,chromiumSandbox:true,args:['--disable-background-networking','--disable-component-update','--disable-dev-shm-usage','--disable-gpu','--renderer-process-limit=2']});
  host=await launchFixture(config);const url=host.url;
  const context=await browser.newContext({viewport:{width:390,height:844},reducedMotion:'reduce',extraHTTPHeaders:{'x-nimmee-fixture-session':config.tokens[0]}});
  await context.route('**/*',route=>{if(new URL(route.request().url()).origin===url)return route.continue();external.push('Non-fixture request');return route.abort();});
  const page=await context.newPage();page.setDefaultTimeout(5000);page.on('pageerror',()=>errors.push('Page error'));page.on('request',r=>{if(r.method()==='POST'&&new URL(r.url()).pathname.includes('/approval/'))decisions++;});
  const field=page.getByRole('textbox',{name:'Message',exact:true}),send=page.getByRole('button',{name:'Send message'}),refresh=page.getByRole('button',{name:'Reconnect / refresh selected run'}),approve=page.getByRole('button',{name:'Approve once'}),payload=page.locator('#payload');
  const waitState=s=>page.waitForFunction(expected=>document.getElementById('run-state')?.textContent===expected,s);
  await page.goto(url);await page.waitForFunction(()=>document.getElementById('connection')?.textContent==='Connected: fixture-workspace-a');
  await field.fill(original);await send.click();await waitState('queued · none');
  const runId=await page.locator('#run-id').textContent();assert.ok(runId);
  await host.advance('a',runId);await refresh.click();await waitState('waiting · none');
  async function selected(){const r=await host.request('a','/fixture/run/'+runId);assert.equal(r.status,200);return r.json();}
  const pending=await selected(),effect=parseVersioned(v1.effect,pending.approval.effect);
  assert.equal(effect.intentDigest,await intentDigest(effect.intent));assert.equal(effect.intent.payload.text,original);
  assert.equal(await payload.textContent(),original);assert.equal(await payload.locator('*').count(),0);assert.equal(ledgerCount(),0);
  const metrics=()=>payload.evaluate(el=>({top:el.scrollTop,max:el.scrollHeight-el.clientHeight,pageTop:document.scrollingElement.scrollTop}));
  async function keyScroll(key,end){
    await page.keyboard.press(key);
    try{await page.waitForFunction(atEnd=>{const el=document.getElementById('payload');return atEnd?el.scrollTop>=el.scrollHeight-el.clientHeight-1:el.scrollTop<=1;},end,{timeout:3500});return true;}
    catch(error){if(error?.name!=='TimeoutError')throw error;return false;}
  }
  for(const width of [390,1440]){
    await page.setViewportSize({width,height:844});await approve.focus();
    const namedCount=await page.getByRole('region',{name:'Literal payload',exact:true}).count(),explicitTabIndex=await payload.getAttribute('tabindex');
    assert.ok((await metrics()).max>50);assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await page.keyboard.press('Shift+Tab');
    const keyboardEntered=await payload.evaluate(el=>document.activeElement===el),visibleFocus=await payload.evaluate(el=>el.matches(':focus-visible')&&getComputedStyle(el).outlineStyle!=='none'&&parseFloat(getComputedStyle(el).outlineWidth)>=2);
    let home=false,end=false,returnedHome=false,internalPageStable=false,keyboardExited=false;
    if(keyboardEntered){
      home=await keyScroll('Home',false);const before=await metrics();
      end=await keyScroll('End',true);const after=await metrics();
      returnedHome=await keyScroll('Home',false);const returned=await metrics();
      internalPageStable=before.pageTop===after.pageTop&&after.pageTop===returned.pageTop;
      await page.keyboard.press('Tab');keyboardExited=await approve.evaluate(el=>document.activeElement===el);
    }
    observations.push({width,namedCount,explicitTabIndex,keyboardEntered,visibleFocus,home,end,returnedHome,internalPageStable,keyboardExited});
    assert.equal(await payload.textContent(),original);assert.equal(await payload.locator('*').count(),0);
  }
  const stillPending=await selected();assert.equal(stillPending.state,'waiting');assert.equal(stillPending.version,pending.version);assert.equal(stillPending.approval.effect.intentDigest,effect.intentDigest);
  assert.equal(decisions,0);assert.equal(ledgerCount(),0);assert.deepEqual(external,[]);assert.deepEqual(errors,[]);
  process.stdout.write(JSON.stringify({approvalReviewAccessibility:observations,decisions,providerRows:ledgerCount()})+'\n');
  const expected=[390,1440].map(width=>({width,namedCount:1,explicitTabIndex:'0',keyboardEntered:true,visibleFocus:true,home:true,end:true,returnedHome:true,internalPageStable:true,keyboardExited:true}));
  assert.deepEqual(observations,expected);
}finally{try{await browser?.close();}finally{await host?.close();}}
