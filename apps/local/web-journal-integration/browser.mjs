import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {join} from 'node:path';
import {statfsSync} from 'node:fs';
import {createFixture,launchFixture} from './runner.ts';
import {intentDigest} from '../../../packages/contracts/v1/policy.ts';
import {parseVersioned,v1} from '../../../packages/contracts/v1/wire.ts';

if(!process.env.PLAYWRIGHT_MODULE||!process.env.CHROMIUM_PATH)throw new Error('Use an independently installed Playwright module and sandbox-capable Chromium executable.');
const disk=statfsSync(process.cwd(),{bigint:true});if(disk.bavail*disk.bsize<3254779904n)throw new Error('Fixture disk reserve unavailable.');
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE);
const config=createFixture(),originalText='A fictional browser note. नमस्ते\n<literal>',external=[],errors=[];
let browser,host;
function ledger(){const db=new DatabaseSync(join(config.directory,'provider-a.sqlite'),{readOnly:true});try{return db.prepare('SELECT digest,target,text,receipt FROM main.notes ORDER BY effect_key').all();}finally{db.close();}}
try{
  browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH,headless:true,chromiumSandbox:true,args:['--disable-background-networking','--disable-component-update','--disable-dev-shm-usage','--disable-gpu','--renderer-process-limit=2']});
  host=await launchFixture(config);const port=host.port,url=host.url;
  const context=await browser.newContext({viewport:{width:390,height:844},reducedMotion:'reduce',extraHTTPHeaders:{'x-nimmee-fixture-session':config.tokens[0]}});
  await context.route('**/*',route=>{if(new URL(route.request().url()).origin===url)return route.continue();external.push('Non-fixture request');return route.abort();});
  const page=await context.newPage();page.setDefaultTimeout(5000);page.on('pageerror',()=>errors.push('Page error'));
  let decisionRequests=0,reviewRequests=0,contextRequests=0;
  const staleViews=[];
  page.on('request',request=>{
    const target=new URL(request.url());
    if(target.origin===url&&request.method()==='GET'&&target.pathname==='/fixture/context')contextRequests++;
    if(target.origin===url&&request.method()==='GET'&&target.pathname.startsWith('/fixture/pending/')&&target.pathname.includes('/review/'))reviewRequests++;
    if(target.origin===url&&request.method()==='POST'&&/^\/fixture\/run\/[^/]+\/approval\/[^/]+$/.test(target.pathname))decisionRequests++;
  });
  const field=page.getByRole('textbox',{name:'Message',exact:true}),send=page.getByRole('button',{name:'Send message'}),refresh=page.getByRole('button',{name:'Reconnect / refresh selected run'}),approve=page.getByRole('button',{name:'Approve once'}),deny=page.getByRole('button',{name:'Deny',exact:true});
  const connection=page.locator('#connection'),state=page.locator('#run-state'),runLabel=page.locator('#run-id'),payload=page.locator('#payload');
  async function connected(){await page.waitForFunction(()=>document.getElementById('connection')?.textContent==='Connected: fixture-workspace-a');}
  async function waitState(expected){await page.waitForFunction(s=>document.getElementById('run-state')?.textContent===s,expected);}
  const row=page.locator('#inbox .needs-you-row');
  const inboxCount=n=>page.waitForFunction(want=>document.querySelector('#inbox .needs-you-status')?.textContent===want,n===1?'1 pending request':n+' pending requests');
  const opened=()=>page.waitForFunction(()=>document.getElementById('inbox-message')?.textContent==='Exact request opened. No decision has been made.'&&document.activeElement?.id==='review-heading');
  async function openByKeyboard(){
    await inboxCount(1);const before=decisionRequests;
    const response=page.waitForResponse(r=>r.request().method()==='GET'&&r.url().startsWith(url+'/fixture/pending/')&&r.url().includes('/review/')&&r.status()===200);
    await row.focus();await row.press('Enter');const exact=await response;
    await opened();assert.equal(decisionRequests,before);return exact.json();
  }
  async function hostSnapshot(id){
    const response=await host.request('a','/fixture/run/'+id);assert.equal(response.status,200);return response.json();
  }
  async function failedSwitch(label,message,previousId,expectedLedger){
    const observed=await hostSnapshot(previousId),beforeDecisions=decisionRequests;
    assert.equal(await runLabel.textContent(),previousId);
    await page.waitForFunction(()=>document.getElementById('reconnect')?.disabled===false);
    await field.fill(message);
    const pattern=url+'/fixture/run/*';let failures=0;
    const failSnapshot=async route=>{
      const request=route.request(),target=new URL(request.url());
      if(target.origin!==url||request.method()!=='GET'||!/^\/fixture\/run\/[^/]+$/.test(target.pathname))return route.fallback();
      failures++;await route.fulfill({status:503,contentType:'application/json',body:'{}'});
    };
    let nextId;
    const viewCheck=(condition,detail)=>{if(!condition)staleViews.push(label+': '+detail);};
    await page.route(pattern,failSnapshot);
    try{
      const accepted=page.waitForResponse(r=>r.url()===url+'/fixture/append'&&r.request().method()==='POST'&&r.status()===202);
      const failed=page.waitForResponse(r=>r.url().startsWith(url+'/fixture/run/')&&r.request().method()==='GET'&&r.status()===503);
      await send.click();const result=await (await accepted).json();nextId=result.runId;
      assert.ok(typeof nextId==='string'&&/^[-A-Za-z0-9_:.]{1,128}$/.test(nextId)&&nextId!==previousId);assert.equal(result.state,'queued');
      assert.equal((await failed).url(),url+'/fixture/run/'+encodeURIComponent(nextId));
      await page.waitForFunction(()=>document.getElementById('connection')?.textContent==='Accepted. Reconnect to refresh selected run.'&&document.querySelector('form[aria-label="Message composer"]')?.getAttribute('aria-busy')==='false');
      assert.equal(failures,1);assert.equal(await field.inputValue(),'');
      viewCheck(!await page.locator('#selected').isVisible(),'old selected section visible');
      viewCheck(!await page.locator('#approval').isVisible(),'old approval visible');
      viewCheck(await page.locator('#approve').isDisabled()&&await page.locator('#deny').isDisabled(),'old decision controls enabled');
      for(const id of ['#run-id','#run-state','#receipt','#payload','#decision-status'])viewCheck(await page.locator(id).textContent()==='',id+' retains old text');
      viewCheck(await page.locator('#facts').locator('*').count()===0,'old approval facts remain');
      assert.equal(await page.evaluate(()=>JSON.parse(sessionStorage.getItem('nimmee.synthetic.run')??'null')?.runId),nextId);
      assert.equal(decisionRequests,beforeDecisions);assert.deepEqual(ledger(),expectedLedger);
      const durable=await hostSnapshot(nextId);assert.equal(durable.runId,nextId);assert.equal(durable.state,'queued');assert.equal(durable.effect,'none');assert.equal(durable.approval,undefined);assert.equal(durable.receipt,undefined);
      assert.deepEqual(await hostSnapshot(previousId),observed);
    }finally{await page.unroute(pattern,failSnapshot);}
    await refresh.click();await connected();await waitState('queued · none');assert.equal(await runLabel.textContent(),nextId);
    viewCheck(!await approve.isVisible()&&!await deny.isVisible(),'approval visible after reconnect');
    viewCheck(await page.locator('#receipt').textContent()===''&&await page.locator('#decision-status').textContent()==='','receipt or decision survives reconnect');
    assert.equal(decisionRequests,beforeDecisions);assert.deepEqual(ledger(),expectedLedger);assert.deepEqual(await hostSnapshot(previousId),observed);
    return nextId;
  }
  await page.goto(url);await connected();await inboxCount(0);
  assert.ok((await page.locator('#inbox-scope').innerText()).includes('This fixture room and agent only; not a workspace-wide inbox.'));
  await field.fill('Retain this synthetic draft');await refresh.click();await connected();assert.equal(await field.inputValue(),'Retain this synthetic draft');await field.fill(originalText);
  const submitted=page.waitForRequest(r=>r.url()===url+'/fixture/append'&&r.method()==='POST');await send.click();const captured=await submitted;
  await waitState('queued · none');assert.equal(await field.inputValue(),'');const runId=await runLabel.textContent();assert.ok(runId);
  const appendBody=captured.postData(),appendKey=await captured.headerValue('idempotency-key');assert.ok(appendBody&&appendKey);
  const replay=await host.request('a','/fixture/append',{method:'POST',headers:{'idempotency-key':appendKey},body:appendBody});assert.equal(replay.status,202);assert.equal((await replay.json()).runId,runId);assert.equal(ledger().length,0);
  await host.advance('a',runId);await refresh.click();await waitState('waiting · none');assert.equal(await payload.textContent(),originalText);assert.equal(await payload.locator('*').count(),0);
  const pending=await (await host.request('a','/fixture/run/'+runId)).json(),effect=parseVersioned(v1.effect,pending.approval.effect);assert.equal(effect.intentDigest,await intentDigest(effect.intent));assert.ok(await approve.isVisible()&&await deny.isVisible());
  await inboxCount(1);assert.equal(await row.count(),1);
  assert.ok(!(await page.locator('#inbox').innerText()).includes(originalText));
  const beforeOpening=await hostSnapshot(runId),beforeLedger=ledger();
  const staleRow=await row.elementHandle();await refresh.click();await connected();await inboxCount(1);
  const beforeStale=reviewRequests;await staleRow.evaluate(el=>el.click());assert.equal(reviewRequests,beforeStale);await staleRow.dispose();
  const displayedReview=await openByKeyboard();
  assert.equal(displayedReview.runId,runId);assert.equal(displayedReview.version,pending.version);assert.equal(displayedReview.approval.id,pending.approval.id);
  assert.equal(await payload.textContent(),originalText);assert.deepEqual(await hostSnapshot(runId),beforeOpening);assert.deepEqual(ledger(),beforeLedger);
  await page.getByRole('button',{name:'Back to inbox'}).click();
  assert.ok(await row.evaluate(el=>el===document.activeElement));assert.equal(await approve.isVisible(),false);
  await page.evaluate(()=>{
    const normal=window.fetch;let fire;
    const held=new Promise(resolve=>{fire=resolve;});
    window.nimmeeFixtureSettled=false;window.nimmeeFixtureReceived=false;
    window.nimmeeFixtureRelease=()=>fire();
    window.fetch=async function(...args){
      const response=await normal.apply(this,args);
      if(new URL(response.url).pathname.includes('/review/')){
        window.fetch=normal;window.nimmeeFixtureReceived=true;
        await held;window.nimmeeFixtureSettled=true;
      }
      return response;
    };
  });
  await row.press('Enter');await page.waitForFunction(()=>window.nimmeeFixtureReceived===true);
  await refresh.click();await connected();await inboxCount(1);
  await page.evaluate(()=>window.nimmeeFixtureRelease());
  await page.waitForFunction(()=>window.nimmeeFixtureSettled===true);
  assert.equal(await runLabel.textContent(),'');assert.equal(await approve.isVisible(),false);
  assert.equal(await page.locator('#back-to-inbox').isVisible(),false);assert.equal(decisionRequests,0);
  await openByKeyboard();assert.equal(await runLabel.textContent(),runId);
  const atNeutralInbox=()=>page.evaluate(()=>document.activeElement?.id==='inbox-scope'||document.activeElement===document.querySelector('#inbox .needs-you-refresh'));
  async function expectOffline(){
    const requestsBefore=contextRequests;
    await context.setOffline(true);
    await page.waitForFunction(()=>!navigator.onLine&&document.getElementById('connection')?.textContent?.startsWith('Disconnected.'));
    assert.equal(await page.locator('#inbox .needs-you').getAttribute('data-state'),'offline');assert.equal(await row.count(),0);
    assert.ok(!await approve.isVisible()&&!await deny.isVisible());
    assert.equal(await page.locator('#selected').isVisible(),false);
    assert.equal(await page.locator('#payload').textContent(),'');
    await context.setOffline(false);await page.waitForFunction(()=>navigator.onLine);
    assert.equal(contextRequests,requestsBefore);
    assert.equal(await page.locator('#inbox .needs-you').getAttribute('data-state'),'offline');
  }
  await approve.focus();await expectOffline();assert.ok(await atNeutralInbox());
  assert.equal(decisionRequests,0);assert.deepEqual(await hostSnapshot(runId),beforeOpening);
  await refresh.click();await connected();await openByKeyboard();
  const sendKey=page.getByLabel('Send key');
  await sendKey.focus();await expectOffline();assert.ok(await sendKey.evaluate(el=>el===document.activeElement));
  assert.equal(decisionRequests,0);assert.deepEqual(ledger(),beforeLedger);
  await refresh.click();await connected();await openByKeyboard();
  await page.getByRole('button',{name:'Back to inbox'}).focus();
  await page.waitForFunction(()=>document.getElementById('inbox-message')?.textContent?.startsWith('The last check has expired.'),undefined,{timeout:35000});
  assert.ok(await atNeutralInbox());assert.equal(await row.count(),0);
  assert.ok(!await approve.isVisible()&&!await deny.isVisible());assert.equal(await runLabel.textContent(),'');
  assert.equal(decisionRequests,0);assert.deepEqual(await hostSnapshot(runId),beforeOpening);assert.deepEqual(ledger(),beforeLedger);
  await refresh.click();await connected();await openByKeyboard();
  for(const width of [320,390,1440]){
    await page.setViewportSize({width,height:width===1440?900:844});
    for(const colorScheme of ['light','dark']){
      await page.emulateMedia({colorScheme});
      for(const scale of [100,200]){
        await page.evaluate(scale=>{document.documentElement.style.fontSize=scale+'%';},scale);
        assert.equal(await page.evaluate(()=>getComputedStyle(document.documentElement).fontSize),scale===100?'16px':'32px');
        assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
        assert.ok(await row.evaluate(el=>el.getBoundingClientRect().height>=44));
        if(process.env.SCREENSHOT_DIR&&width===1440&&scale===100&&colorScheme==='dark'){
          await page.screenshot({path:join(process.env.SCREENSHOT_DIR,'needs-you-desktop-dark.png'),fullPage:true});
        }
      }
    }
  }
  await page.emulateMedia({colorScheme:'light'});await page.evaluate(()=>document.documentElement.style.removeProperty('font-size'));
  await page.setViewportSize({width:390,height:844});
  if(process.env.SCREENSHOT_DIR){
    await page.locator('.inbox-column').screenshot({path:join(process.env.SCREENSHOT_DIR,'needs-you-local-room.png')});
  }
  await approve.scrollIntoViewIfNeeded();assert.ok(await approve.isVisible());assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  if(process.env.SCREENSHOT_DIR)await page.screenshot({path:join(process.env.SCREENSHOT_DIR,'pending-mobile.png'),fullPage:true});
  const oldPid=host.pid;await host.close();await refresh.click();await page.waitForFunction(()=>document.getElementById('connection')?.textContent?.startsWith('Disconnected.'));assert.ok(!await approve.isVisible());
  host=await launchFixture(config,port);assert.notEqual(host.pid,oldPid);await refresh.click();await connected();await waitState('waiting · none');assert.equal(await runLabel.textContent(),runId);assert.equal(await payload.textContent(),originalText);
  const postRestart=await openByKeyboard();
  assert.equal(postRestart.approval.id,pending.approval.id);assert.equal(postRestart.approval.effect.intentDigest,effect.intentDigest);
  await field.fill('Retain during explicit decision');assert.ok(await send.isEnabled());
  const approvalRoute='**/fixture/run/*/approval/*';let release,markHeld;const held=new Promise(resolve=>{markHeld=resolve;});
  await page.route(approvalRoute,async route=>{await new Promise(resolve=>{release=resolve;markHeld();});await route.continue();});
  const choice=page.waitForRequest(r=>r.method()==='POST'&&r.url().includes('/approval/'));await approve.click();const recorded=await choice;await held;
  assert.ok(await approve.isDisabled()&&await deny.isDisabled()&&await send.isDisabled()&&await refresh.isDisabled());assert.equal(ledger().length,0);
  release();await waitState('queued · none');await inboxCount(0);await page.unroute(approvalRoute);assert.equal(await field.inputValue(),'Retain during explicit decision');assert.equal(ledger().length,0);
  const decisionBody=recorded.postData(),decisionKey=await recorded.headerValue('idempotency-key'),version=await recorded.headerValue('if-match');assert.ok(decisionBody&&decisionKey&&version);
  assert.equal(JSON.parse(decisionBody).decision,'approve_once');assert.equal(JSON.parse(decisionBody).intentDigest,effect.intentDigest);assert.equal(version,`"${pending.version}"`);
  const decisionReplay=await host.request('a',new URL(recorded.url()).pathname,{method:'POST',headers:{'idempotency-key':decisionKey,'if-match':version},body:decisionBody});assert.equal(decisionReplay.status,200);assert.equal(ledger().length,0);
  await assert.rejects(host.advance('a',runId,true));assert.equal((await host.exited).code,87);const committed=ledger();assert.equal(committed.length,1);assert.equal(committed[0].digest,effect.intentDigest);assert.equal(committed[0].text,originalText);
  await refresh.click();await page.waitForFunction(()=>document.getElementById('connection')?.textContent?.startsWith('Disconnected.'));
  host=await launchFixture(config,port);await refresh.click();await connected();await waitState('running · dispatching');await host.advance('a',runId);await refresh.click();await waitState('succeeded · applied');
  assert.equal(await runLabel.textContent(),runId);assert.equal(await page.locator('#receipt').textContent(),'Synthetic receipt: '+committed[0].receipt);await host.advance('a',runId);assert.deepEqual(ledger(),committed);
  await page.setViewportSize({width:1440,height:900});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  if(process.env.SCREENSHOT_DIR)await page.screenshot({path:join(process.env.SCREENSHOT_DIR,'recovered-desktop.png')});
  const deniedRun=await failedSwitch('old receipt','A separate fictional denial.',runId,committed);
  await host.advance('a',deniedRun);await refresh.click();await waitState('waiting · none');await deny.click();await waitState('cancelled · none');await host.advance('a',deniedRun);assert.deepEqual(ledger(),committed);
  assert.equal(await page.locator('#decision-status').textContent(),'Decision recorded.');
  const waitingRun=await failedSwitch('old decision status','A synthetic outstanding approval.',deniedRun,committed);
  await host.advance('a',waitingRun);await refresh.click();await waitState('waiting · none');
  assert.ok(await approve.isVisible()&&await deny.isVisible());assert.equal(await payload.textContent(),'A synthetic outstanding approval.');
  const finalRun=await failedSwitch('old pending approval','An accepted separate synthetic run.',waitingRun,committed);
  assert.notEqual(finalRun,waitingRun);assert.equal((await hostSnapshot(waitingRun)).state,'waiting');assert.equal((await hostSnapshot(finalRun)).state,'queued');assert.deepEqual(ledger(),committed);
  const decisionsBefore=decisionRequests;
  await page.evaluate(()=>{
    const write=Storage.prototype.setItem;
    Storage.prototype.setItem=function(key,value){
      if(this===sessionStorage&&key==='nimmee.synthetic.run')throw new DOMException('Storage unavailable','QuotaExceededError');
      return write.call(this,key,value);
    };
  });
  await field.fill('Accepted during temporary storage failure.');
  const acceptedDuringFailure=page.waitForResponse(r=>r.url()===url+'/fixture/append'&&r.status()===202);
  await send.click();
  const latest=(await (await acceptedDuringFailure).json()).runId;
  assert.notEqual(latest,finalRun);
  await page.waitForFunction(id=>document.getElementById('run-id')?.textContent===id,latest);
  assert.equal(await page.evaluate(()=>JSON.parse(sessionStorage.getItem('nimmee.synthetic.run')).runId),finalRun);
  await refresh.click();
  await connected();
  assert.equal(await runLabel.textContent(),latest);
  await host.close();
  await refresh.click();
  await page.waitForFunction(()=>document.getElementById('connection')?.textContent?.startsWith('Disconnected.'));
  assert.equal(await runLabel.textContent(),'');
  host=await launchFixture(config,port);
  await refresh.click();
  await connected();
  assert.equal(await runLabel.textContent(),latest);
  assert.equal((await hostSnapshot(latest)).state,'queued');
  await page.reload();
  await connected();
  assert.equal(await runLabel.textContent(),'');
  assert.equal(await approve.isVisible(),false);
  await field.fill('A fresh selection after storage is available again.');
  const restoredWrite=page.waitForResponse(r=>r.url()===url+'/fixture/append'&&r.status()===202);
  await send.click();
  const restoredId=(await (await restoredWrite).json()).runId;
  await page.waitForFunction(id=>document.getElementById('run-id')?.textContent===id,restoredId);
  await page.reload();
  await connected();
  assert.equal(await runLabel.textContent(),restoredId);
  assert.equal(await field.inputValue(),'');
  assert.equal(decisionRequests,decisionsBefore);
  assert.deepEqual(ledger(),committed);
  assert.deepEqual(staleViews,[]);
  assert.equal((await host.request('b','/fixture/run/'+runId)).status,404);assert.deepEqual(external,[]);assert.deepEqual(errors,[]);
  process.stdout.write('Durable local Needs You: scoped counts, keyboard exact review, Back, stale retired row, offline/focus retirement, display expiry, restart, unchanged source, explicit decision and refreshed count passed.\n');
  process.stdout.write('Actual sandboxed Chromium: composer submit, exact bytes/replay, literal approval, process restart/reconnect, explicit human approve/deny, crash after synthetic provider commit, one durable reconciled effect, two viewports and foreign tenant rejection passed.\n');
} finally{try{await browser?.close();}finally{await host?.close();}}
