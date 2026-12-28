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
  const field=page.getByRole('textbox',{name:'Message',exact:true}),send=page.getByRole('button',{name:'Send message'}),refresh=page.getByRole('button',{name:'Reconnect / refresh selected run'}),approve=page.getByRole('button',{name:'Approve once'}),deny=page.getByRole('button',{name:'Deny',exact:true});
  const connection=page.locator('#connection'),state=page.locator('#run-state'),runLabel=page.locator('#run-id'),payload=page.locator('#payload');
  async function connected(){await page.waitForFunction(()=>document.getElementById('connection')?.textContent==='Connected: fixture-workspace-a');}
  async function waitState(expected){await page.waitForFunction(s=>document.getElementById('run-state')?.textContent===s,expected);}
  await page.goto(url);await connected();await field.fill('Retain this synthetic draft');await refresh.click();await connected();assert.equal(await field.inputValue(),'Retain this synthetic draft');await field.fill(originalText);
  const submitted=page.waitForRequest(r=>r.url()===url+'/fixture/append'&&r.method()==='POST');await send.click();const captured=await submitted;
  await waitState('queued · none');assert.equal(await field.inputValue(),'');const runId=await runLabel.textContent();assert.ok(runId);
  const appendBody=captured.postData(),appendKey=await captured.headerValue('idempotency-key');assert.ok(appendBody&&appendKey);
  const replay=await host.request('a','/fixture/append',{method:'POST',headers:{'idempotency-key':appendKey},body:appendBody});assert.equal(replay.status,202);assert.equal((await replay.json()).runId,runId);assert.equal(ledger().length,0);
  await host.advance('a',runId);await refresh.click();await waitState('waiting · none');assert.equal(await payload.textContent(),originalText);assert.equal(await payload.locator('*').count(),0);
  const pending=await (await host.request('a','/fixture/run/'+runId)).json(),effect=parseVersioned(v1.effect,pending.approval.effect);assert.equal(effect.intentDigest,await intentDigest(effect.intent));assert.ok(await approve.isVisible()&&await deny.isVisible());
  await approve.scrollIntoViewIfNeeded();assert.ok(await approve.isVisible());assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  if(process.env.SCREENSHOT_DIR)await page.screenshot({path:join(process.env.SCREENSHOT_DIR,'pending-mobile.png'),fullPage:true});
  const oldPid=host.pid;await host.close();await refresh.click();await page.waitForFunction(()=>document.getElementById('connection')?.textContent?.startsWith('Disconnected.'));assert.ok(!await approve.isVisible());
  host=await launchFixture(config,port);assert.notEqual(host.pid,oldPid);await refresh.click();await connected();await waitState('waiting · none');assert.equal(await runLabel.textContent(),runId);assert.equal(await payload.textContent(),originalText);
  await field.fill('Retain during explicit decision');assert.ok(await send.isEnabled());
  const approvalRoute='**/fixture/run/*/approval/*';let release,markHeld;const held=new Promise(resolve=>{markHeld=resolve;});
  await page.route(approvalRoute,async route=>{await new Promise(resolve=>{release=resolve;markHeld();});await route.continue();});
  const choice=page.waitForRequest(r=>r.method()==='POST'&&r.url().includes('/approval/'));await approve.click();const recorded=await choice;await held;
  assert.ok(await approve.isDisabled()&&await deny.isDisabled()&&await send.isDisabled()&&await refresh.isDisabled());assert.equal(ledger().length,0);
  release();await waitState('queued · none');await page.unroute(approvalRoute);assert.equal(await field.inputValue(),'Retain during explicit decision');assert.equal(ledger().length,0);
  const decisionBody=recorded.postData(),decisionKey=await recorded.headerValue('idempotency-key'),version=await recorded.headerValue('if-match');assert.ok(decisionBody&&decisionKey&&version);
  assert.equal(JSON.parse(decisionBody).decision,'approve_once');assert.equal(JSON.parse(decisionBody).intentDigest,effect.intentDigest);assert.equal(version,`"${pending.version}"`);
  const decisionReplay=await host.request('a',new URL(recorded.url()).pathname,{method:'POST',headers:{'idempotency-key':decisionKey,'if-match':version},body:decisionBody});assert.equal(decisionReplay.status,200);assert.equal(ledger().length,0);
  await assert.rejects(host.advance('a',runId,true));assert.equal((await host.exited).code,87);const committed=ledger();assert.equal(committed.length,1);assert.equal(committed[0].digest,effect.intentDigest);assert.equal(committed[0].text,originalText);
  await refresh.click();await page.waitForFunction(()=>document.getElementById('connection')?.textContent?.startsWith('Disconnected.'));
  host=await launchFixture(config,port);await refresh.click();await connected();await waitState('running · dispatching');await host.advance('a',runId);await refresh.click();await waitState('succeeded · applied');
  assert.equal(await runLabel.textContent(),runId);assert.equal(await page.locator('#receipt').textContent(),'Synthetic receipt: '+committed[0].receipt);await host.advance('a',runId);assert.deepEqual(ledger(),committed);
  await page.setViewportSize({width:1440,height:900});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  if(process.env.SCREENSHOT_DIR)await page.screenshot({path:join(process.env.SCREENSHOT_DIR,'recovered-desktop.png')});
  await field.fill('A separate fictional denial.');await send.click();await waitState('queued · none');const deniedRun=await runLabel.textContent();assert.ok(deniedRun&&deniedRun!==runId);
  await host.advance('a',deniedRun);await refresh.click();await waitState('waiting · none');await deny.click();await waitState('cancelled · none');await host.advance('a',deniedRun);assert.deepEqual(ledger(),committed);
  assert.equal((await host.request('b','/fixture/run/'+runId)).status,404);assert.deepEqual(external,[]);assert.deepEqual(errors,[]);
  process.stdout.write('Actual sandboxed Chromium: composer submit, exact bytes/replay, literal approval, process restart/reconnect, explicit human approve/deny, crash after synthetic provider commit, one durable reconciled effect, two viewports and foreign tenant rejection passed.\n');
} finally{try{await browser?.close();}finally{await host?.close();}}
