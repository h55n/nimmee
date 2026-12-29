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
  await approve.focus();await page.keyboard.press('Shift+Tab');
  assert.ok(await payload.evaluate(el=>document.activeElement===el));
  await page.evaluate(()=>{
    const el=document.getElementById('payload'),root=document.scrollingElement,events=[];
    function pose(){const rect=el.getBoundingClientRect();return {inner:el.scrollTop,innerMax:el.scrollHeight-el.clientHeight,outer:root.scrollTop,outerMax:root.scrollHeight-root.clientHeight,focused:document.activeElement===el,rectTop:rect.top,rectBottom:rect.bottom,viewport:innerHeight,visualOffset:visualViewport?.offsetTop??0,overscroll:getComputedStyle(el).overscrollBehaviorY};}
    const probe={events,pose,overflow:false};
    function record(source,event){if(events.length>=512){probe.overflow=true;return;}events.push({source,type:event.type,at:performance.now(),pose:pose()});}
    for(const type of ['scroll','scrollend']){
      el.addEventListener(type,e=>record('inner',e));
      document.addEventListener(type,e=>{if(e.target===document||e.target===root)record('outer',e);});
    }
    window.__approvalScrollDiagnostic=probe;
  });
  const pose=()=>page.evaluate(()=>window.__approvalScrollDiagnostic.pose());
  async function mark(){return page.evaluate(()=>({from:window.__approvalScrollDiagnostic.events.length,start:window.__approvalScrollDiagnostic.pose()}));}
  async function eventsSince(from){return page.evaluate(n=>window.__approvalScrollDiagnostic.events.slice(n),from);}
  async function waitEnd(from,source,target){
    try{
      const observed=await page.waitForFunction(({from,source,target})=>window.__approvalScrollDiagnostic.events.slice(from).some(e=>e.source===source&&e.type==='scrollend'&&(target===null||Math.abs(e.pose[source]-target)<=1)),{from,source,target},{timeout:3500});await observed.dispose();return true;
    }catch(error){if(error?.name!=='TimeoutError')throw error;return false;}
  }
  async function position(source,target){
    const first=await pose(),max=first[source+'Max'];assert.ok(max>2);
    async function move(value){
      const before=await mark();
      await page.evaluate(({source,value})=>{if(source==='inner')document.getElementById('payload').scrollTo({top:value,behavior:'instant'});else window.scrollTo({top:value,behavior:'instant'});},{source,value});
      const ended=await waitEnd(before.from,source,value);const after=await pose();
      assert.ok(ended,JSON.stringify({positioning:source,value,before,after,events:await eventsSince(before.from)}));assert.ok(Math.abs(after[source]-value)<=1);
    }
    if(Math.abs(first[source]-target)<=1)await move(target<=1?Math.floor(max/2):0);
    await move(target);
  }
  const initial=await pose();assert.ok(initial.innerMax>50&&initial.outerMax>2);
  const outer=Math.min(initial.outerMax-1,Math.max(1,Math.round(initial.rectTop+initial.outer-initial.viewport/2))),middle=Math.floor(initial.innerMax/2);
  async function phase(label,innerStart,key,expectedSource,expectedPosition){
    await position('inner',innerStart);await position('outer',outer);
    const begin=await mark();assert.ok(begin.start.focused&&begin.start.rectBottom>0&&begin.start.rectTop<begin.start.viewport);
    await page.keyboard.press(key);
    const expectedEnded=await waitEnd(begin.from,expectedSource,expectedPosition);
    let events=await eventsSince(begin.from);
    const outerMoved=events.some(e=>e.source==='outer'&&e.type==='scroll');
    if(outerMoved&&!events.some(e=>e.source==='outer'&&e.type==='scrollend'))await waitEnd(begin.from,'outer',null);
    events=await eventsSince(begin.from);
    return {label,key,expectedSource,expectedEnded,before:begin.start,after:await pose(),events};
  }
  const boundary=await phase('boundary Home',0,'Home','outer',0);
  const insideEnd=await phase('nonboundary End',middle,'End','inner',initial.innerMax);
  const insideHome=await phase('nonboundary Home',middle,'Home','inner',0);
  const overflow=await page.evaluate(()=>window.__approvalScrollDiagnostic.overflow);assert.equal(overflow,false);
  await page.keyboard.press('Tab');assert.ok(await approve.evaluate(el=>document.activeElement===el));
  const confirmed=boundary.expectedEnded&&boundary.before.outer>1&&boundary.after.outer<=1&&boundary.before.inner<=1&&boundary.after.inner<=1&&boundary.events.some(e=>e.source==='outer'&&e.type==='scroll'&&e.pose.outer<boundary.before.outer);
  const interior=[insideEnd,insideHome].every(v=>v.expectedEnded&&Math.abs(v.before.outer-v.after.outer)<=1&&!v.events.some(e=>e.source==='outer'&&Math.abs(e.pose.outer-v.before.outer)>1));
  process.stdout.write(JSON.stringify({diagnosticOnly:true,confirmedBoundaryChain:confirmed,confirmedInteriorIsolation:interior,boundary,insideEnd,insideHome})+'\n');
  const stillPending=await selected();assert.equal(stillPending.state,'waiting');assert.equal(stillPending.version,pending.version);assert.equal(stillPending.approval.effect.intentDigest,effect.intentDigest);
  assert.equal(decisions,0);assert.equal(ledgerCount(),0);assert.deepEqual(external,[]);assert.deepEqual(errors,[]);
  assert.equal(boundary.expectedEnded,false);
  assert.equal(boundary.events.length,0);
  assert.ok(Math.abs(boundary.before.outer-boundary.after.outer)<=1&&boundary.before.inner<=1&&boundary.after.inner<=1&&boundary.after.focused);
  assert.ok(interior&&Math.abs(insideEnd.after.inner-initial.innerMax)<=1&&insideHome.after.inner<=1);

}finally{try{await browser?.close();}finally{await host?.close();}}
