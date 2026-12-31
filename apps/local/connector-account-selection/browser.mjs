import assert from 'node:assert/strict';
import {join} from 'node:path';
import {createConnection} from 'node:net';
import {randomUUID} from 'node:crypto';
import {startPreview} from './preview.mjs';
import {account,snapshot} from './fixture.ts';
const pw=await import(process.env.PLAYWRIGHT_MODULE??'playwright'),preview=await startPreview();
let browser;
try{
  browser=await pw.chromium.launch({chromiumSandbox:true,executablePath:process.env.CHROMIUM_PATH??undefined,headless:true,args:['--disable-dev-shm-usage','--disable-gpu','--renderer-process-limit=2']});
  const context=await browser.newContext({viewport:{width:390,height:844},reducedMotion:'reduce'}),page=await context.newPage();
  const external=[],errors=[];page.setDefaultTimeout(3500);page.on('pageerror',e=>errors.push(e.message));
  const origin=new URL(preview.url).origin;await context.route('**/*',route=>{if(new URL(route.request().url()).origin===origin)return route.continue();external.push('Non-preview request');return route.abort();});
  await page.goto(preview.url);
  const panel=page.getByRole('region',{name:'Connector account choice',exact:true}),status=panel.getByRole('status');
  const reload=panel.getByRole('button',{name:'Reload status'}),sync=panel.getByRole('button',{name:'Refresh metadata'}),save=panel.getByRole('button',{name:'Select account'});
  const wait=async message=>{await panel.getByText(message,{exact:true}).waitFor({state:'visible'});assert.equal(await status.textContent(),message);};
  await wait('Current account metadata needs refresh.');assert.equal(await panel.getByRole('radio').count(),0);assert.equal(preview.counts().receipts,0);
  await sync.click();await wait('Several connected accounts are available. Choose one.');assert.equal(preview.counts().receipts,1);
  const radio=id=>panel.locator('input[type=radio][value="'+id+'"]');
  assert.ok(await save.isDisabled());assert.equal(await panel.locator('input:checked').count(),0);
  for(const id of ['pending','expired','offline','revoked','unknown'])assert.ok(await radio(id).isDisabled());
  await radio('beta').focus();await page.keyboard.press('Space');assert.ok(await radio('beta').isChecked());assert.equal(preview.counts().receipts,1);assert.equal(await save.isDisabled(),false);
  await save.click();await wait('Selected account: Synthetic beta.');assert.equal(preview.counts().receipts,2);assert.ok(await save.isDisabled());
  if(process.env.SCREENSHOT_DIR)await page.screenshot({path:join(process.env.SCREENSHOT_DIR,'account-selection-mobile-390.png')});
  const offline='Offline. Reconnect, then reload account status.',online='Connection restored. Reload account status.';
  const uncertain='Outcome unknown. Reload status before taking another action.',offlineUnknown='Offline. Account change outcome unknown. Reconnect, then reload status before taking another action.';
  const noPrivate=async()=>{assert.equal(await panel.getByRole('radio').count(),0);assert.equal(await panel.getByText('Synthetic beta',{exact:true}).count(),0);assert.equal(await panel.getByText('Synthetic alpha',{exact:true}).count(),0);assert.ok(await save.isDisabled());assert.ok(await sync.isDisabled());};
  const invokeDisabled=async()=>{for(const button of [reload,sync,save])await button.evaluate(e=>e.dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true})));};
  const focusStatus=async()=>assert.ok(await status.evaluate(e=>e===document.activeElement));
  const snapshotCounts=preview.counts();await radio('beta').focus();assert.ok(await radio('beta').evaluate(e=>e===document.activeElement));
  await context.setOffline(true);await wait(offline);await noPrivate();assert.ok(await reload.isDisabled());await focusStatus();await invokeDisabled();assert.deepEqual(preview.counts(),snapshotCounts);
  await context.setOffline(false);await wait(online);await noPrivate();assert.ok(await reload.isEnabled());assert.deepEqual(preview.counts(),snapshotCounts);
  await reload.click();await wait('Selected account: Synthetic beta.');assert.deepEqual(preview.counts(),{...snapshotCounts,reads:snapshotCounts.reads+1});
  await page.evaluate(()=>{const b=document.createElement('button');b.id='unrelated-focus-witness';b.textContent='Unrelated focus';document.body.append(b);b.focus()});
  const unrelated=page.locator('#unrelated-focus-witness'),beforeUnrelated=preview.counts();
  await context.setOffline(true);await wait(offline);assert.ok(await unrelated.evaluate(e=>e===document.activeElement));await noPrivate();
  await context.setOffline(false);await wait(online);assert.ok(await unrelated.evaluate(e=>e===document.activeElement));assert.deepEqual(preview.counts(),beforeUnrelated);await unrelated.evaluate(e=>e.remove());
  await reload.click();await wait('Selected account: Synthetic beta.');
  const beforePagehide=preview.counts();await radio('beta').focus();await page.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pagehide',{persisted:true})));await noPrivate();assert.ok(await reload.isDisabled());await focusStatus();await invokeDisabled();assert.deepEqual(preview.counts(),beforePagehide);
  await page.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true})));await wait(online);await noPrivate();assert.ok(await reload.isEnabled());assert.deepEqual(preview.counts(),beforePagehide);
  await reload.click();await wait('Selected account: Synthetic beta.');
  let reachedRead,releaseRead,finishRead;const gotRead=new Promise(r=>reachedRead=r),waitRead=new Promise(r=>releaseRead=r),doneRead=new Promise(r=>finishRead=r);
  const heldRead=async route=>{try{const response=await route.fetch({timeout:8000});assert.equal(response.status(),200);await response.body();reachedRead();await waitRead;try{await route.fulfill({response})}catch{}}catch(e){reachedRead(e)}finally{finishRead()}};
  await page.route('**/state',heldRead);let readTimer;const readBefore=preview.counts();
  try{await reload.click();const outcome=await Promise.race([gotRead,new Promise((_,reject)=>{readTimer=setTimeout(()=>reject(Error('Held state response missing')),9000)})]);if(outcome instanceof Error)throw outcome;assert.deepEqual(preview.counts(),{...readBefore,reads:readBefore.reads+1});
   await context.setOffline(true);await wait(offline);await noPrivate();assert.ok(await reload.isDisabled());await invokeDisabled();
   await context.setOffline(false);await wait(online);assert.ok(await reload.isEnabled());releaseRead();await doneRead;await noPrivate();assert.deepEqual(preview.counts(),{...readBefore,reads:readBefore.reads+1});
  }finally{clearTimeout(readTimer);releaseRead();await page.unroute('**/state',heldRead)}
  await reload.click();await wait('Selected account: Synthetic beta.');
  const old=await radio('alpha').elementHandle();assert.ok(old);preview.reopen();await reload.click();await wait('Selected account: Synthetic beta.');assert.ok(await radio('beta').isChecked());
  await old.evaluate(el=>{el.checked=true;el.dispatchEvent(new Event('change',{bubbles:true}));});assert.ok(await radio('beta').isChecked());assert.ok(await save.isDisabled());
  assert.equal(preview.counts().receipts,2);
  preview.setReply({status:'current',snapshot:snapshot(2,[account('alpha')])});
  await radio('alpha').check();await save.click();await wait('Account status or preference changed. Reload status to continue.');assert.equal(await panel.getByRole('radio').count(),0);assert.equal(preview.counts().receipts,2);
  await reload.click();await wait('Current account metadata needs refresh.');await sync.click();await wait('The previous choice is no longer current. Choose an available account.');
  assert.equal(await radio('beta').count(),0);assert.equal(await radio('alpha').isChecked(),false);assert.ok(await save.isDisabled());assert.equal(preview.counts().receipts,3);
  await radio('alpha').check();const beforeMissingBody=preview.counts();
  const receiptBody=page.waitForResponse(r=>new URL(r.url()).origin===origin&&new URL(r.url()).pathname==='/choose'&&r.request().method()==='POST');
  preview.omitNextChoiceBody();await save.click();
  const received=await receiptBody;assert.equal(received.status(),200);
  assert.equal(received.headers()['content-type'],'application/json; charset=utf-8');assert.equal(received.headers()['content-length'],'0');
  assert.equal((await received.body()).byteLength,0);
  await wait('Outcome unknown. Reload status before taking another action.');
  const missingBody=preview.counts();assert.equal(missingBody.choices,beforeMissingBody.choices+1);assert.equal(missingBody.receipts,beforeMissingBody.receipts+1);assert.equal(missingBody.reads,beforeMissingBody.reads);assert.equal(missingBody.refreshes,beforeMissingBody.refreshes);
  assert.equal(await panel.getByRole('radio').count(),0);assert.ok(await save.isDisabled());assert.ok(await sync.isDisabled());
  await context.setOffline(true);await wait(offlineUnknown);await noPrivate();assert.ok(await reload.isDisabled());await invokeDisabled();assert.deepEqual(preview.counts(),missingBody);
  await context.setOffline(false);await wait(uncertain);await noPrivate();assert.ok(await reload.isEnabled());assert.deepEqual(preview.counts(),missingBody);
  preview.reopen();await reload.click();await wait('Selected account: Synthetic alpha.');assert.equal(preview.counts().receipts,missingBody.receipts);assert.equal(preview.counts().choices,missingBody.choices);assert.equal(preview.counts().reads,missingBody.reads+1);assert.equal(preview.counts().refreshes,missingBody.refreshes);
  for(const colorScheme of ['light','dark'])for(const width of [320,390,768,1440]){await page.emulateMedia({colorScheme});await page.setViewportSize({width,height:820});await page.locator('html').evaluate(e=>e.style.fontSize='32px');assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),colorScheme+' '+width+' at 200%');await radio('alpha').focus();assert.ok(await radio('alpha').evaluate(e=>e===document.activeElement));await reload.focus();assert.ok(await reload.evaluate(e=>e===document.activeElement));}
  await page.emulateMedia({forcedColors:'active',colorScheme:'dark'});await page.setViewportSize({width:320,height:820});assert.ok(await page.evaluate(()=>matchMedia('(forced-colors: active)').matches&&document.documentElement.scrollWidth<=innerWidth));await page.emulateMedia({forcedColors:'none',colorScheme:'dark'});await page.locator('html').evaluate(e=>e.style.removeProperty('font-size'));await page.setViewportSize({width:1440,height:820});
  await page.emulateMedia({colorScheme:'dark'});assert.equal(await page.evaluate(()=>getComputedStyle(document.documentElement).getPropertyValue('--canvas').trim()),'#141B1C');
  if(process.env.SCREENSHOT_DIR)await page.screenshot({path:join(process.env.SCREENSHOT_DIR,'account-selection-desktop-dark.png')});
  preview.setReply({status:'current',snapshot:snapshot(3,[account('alpha'),account('beta','connected',{accountRevision:2})])});
  await reload.click();await wait('Current account metadata needs refresh.');await sync.click();await radio('beta').waitFor({state:'visible'});await radio('beta').check();
  const heldChoiceBefore=preview.counts();let reachedChoice,releaseChoice,finishChoice;const gotChoice=new Promise(r=>reachedChoice=r),waitChoice=new Promise(r=>releaseChoice=r),doneChoice=new Promise(r=>finishChoice=r);
  const heldChoice=async route=>{try{const response=await route.fetch({timeout:8000});assert.equal(response.status(),200);const body=await response.json();assert.equal(body.outcome,'confirmed');reachedChoice();await waitChoice;try{await route.fulfill({response})}catch{}}catch(e){reachedChoice(e)}finally{finishChoice()}};
  await page.route('**/choose',heldChoice);let choiceTimer;
  try{await save.click();const outcome=await Promise.race([gotChoice,new Promise((_,reject)=>{choiceTimer=setTimeout(()=>reject(Error('Held choice response missing')),9000)})]);if(outcome instanceof Error)throw outcome;
   assert.deepEqual(preview.counts(),{...heldChoiceBefore,choices:heldChoiceBefore.choices+1,receipts:heldChoiceBefore.receipts+1});
   await context.setOffline(true);await wait(offlineUnknown);await noPrivate();assert.ok(await reload.isDisabled());await invokeDisabled();
   await context.setOffline(false);await wait(uncertain);await noPrivate();releaseChoice();await doneChoice;assert.deepEqual(preview.counts(),{...heldChoiceBefore,choices:heldChoiceBefore.choices+1,receipts:heldChoiceBefore.receipts+1});
  }finally{clearTimeout(choiceTimer);releaseChoice();await page.unroute('**/choose',heldChoice)}
  await reload.click();await wait('Selected account: Synthetic beta.');assert.deepEqual(preview.counts(),{...heldChoiceBefore,choices:heldChoiceBefore.choices+1,receipts:heldChoiceBefore.receipts+1,reads:heldChoiceBefore.reads+1});
  const malformedBefore=preview.counts();
  const duplicateState=async route=>{const response=await route.fetch({timeout:8000});assert.equal(response.status(),200);const data=await response.json();const body=JSON.stringify(data).replace('"status":','"status":"snapshot","status":');await route.fulfill({response,headers:{...response.headers(),'content-length':String(Buffer.byteLength(body))},body})};
  await page.route('**/state',duplicateState);try{await reload.click();await wait('Account status unavailable. Reload status to continue.');await noPrivate();assert.deepEqual(preview.counts(),{...malformedBefore,reads:malformedBefore.reads+1});}finally{await page.unroute('**/state',duplicateState)}
  await reload.click();await wait('Selected account: Synthetic beta.');
  preview.setReply({status:'denied'});await reload.click();await wait('Account status unavailable. Reload status to continue.');assert.equal(await panel.getByRole('radio').count(),0);assert.ok(await sync.isDisabled());
  const beforeBad=preview.counts(),token=await page.locator('meta[name=fixture-token]').getAttribute('content');assert.ok(token);
  const headers=await fetch(preview.url);assert.match(headers.headers.get('content-security-policy')??'',/connect-src 'self'/);
  assert.equal((await fetch(origin+'/state')).status,404);assert.equal((await fetch(origin+'/README.md')).status,404);
  assert.equal((await fetch(origin+'/choose',{method:'POST',headers:{origin,'content-type':'application/json'},body:'{}'})).status,404);
  assert.equal((await fetch(origin+'/choose',{method:'POST',headers:{origin:'http://foreign.invalid','content-type':'application/json','x-fixture-token':token},body:'{}'})).status,404);
  assert.equal((await fetch(origin+'/choose',{method:'POST',headers:{origin,'content-type':'text/plain','x-fixture-token':token},body:'{}'})).status,404);
  assert.equal((await fetch(origin+'/choose',{method:'POST',headers:{origin,'content-type':'application/json','x-fixture-token':token},body:JSON.stringify({padding:'x'.repeat(2048)})})).status,400);
  assert.deepEqual(preview.counts(),beforeBad);
  const port=Number(new URL(preview.url).port),host=new URL(preview.url).host;
  const getHeaders=['Host: '+host,'X-Fixture-Token: '+token,'Connection: close'];
  const mutationBody=Buffer.from(JSON.stringify({key:randomUUID(),expectedLocalRevision:1,expectedBrokerRevision:1,accountId:'alpha',accountRevision:1,statusRevision:1}));
  const postHeaders=['Host: '+host,'Origin: '+origin,'X-Fixture-Token: '+token,'Content-Type: application/json','Connection: close'];
  const rawBytes=(method,path,headers,body=Buffer.alloc(0))=>Buffer.concat([Buffer.from(method+' '+path+' HTTP/1.1\r\n'+headers.join('\r\n')+'\r\n\r\n'),Buffer.from(body)]);
  function rawSocket(bytes,halfClose=false){return new Promise((resolve,reject)=>{const chunks=[];let length=0;const socket=createConnection({host:'127.0.0.1',port},()=>{if(halfClose)socket.end(bytes);else socket.write(bytes)});socket.setTimeout(5000,()=>{socket.destroy();reject(Error('Raw local HTTP response timed out'))});socket.on('data',chunk=>{length+=chunk.length;if(length>100000){socket.destroy();reject(Error('Raw local HTTP response too large'));return}chunks.push(chunk)});socket.on('error',error=>{if(error.code!=='ECONNRESET'&&error.code!=='EPIPE')reject(error)});socket.on('close',()=>resolve(Buffer.concat(chunks).toString('latin1')));});}
  const cl='Content-Length: '+mutationBody.length;
  const validZero=await rawSocket(rawBytes('GET','/state',[...getHeaders,'Content-Length: 0']));assert.match(validZero,/^HTTP\/1\.1 200 /);assert.deepEqual(preview.counts(),{...beforeBad,reads:beforeBad.reads+1});
  const rawBaseline=preview.counts();
  const malformedRaw=[
   ['bodied GET',rawBytes('GET','/state',[...getHeaders,'Content-Length: 1'],'x')],
   ['noncanonical GET length',rawBytes('GET','/state',[...getHeaders,'Content-Length: 00'])],
   ['duplicate Host GET',rawBytes('GET','/state',[...getHeaders,'Host: '+host])],
   ['duplicate Origin GET',rawBytes('GET','/state',[...getHeaders,'Origin: '+origin,'Origin: '+origin])],
   ['duplicate token GET',rawBytes('GET','/state',[...getHeaders,'X-Fixture-Token: '+token])],
   ['duplicate type GET',rawBytes('GET','/state',[...getHeaders,'Content-Type: application/json','Content-Type: application/json'])],
   ['duplicate length GET',rawBytes('GET','/state',[...getHeaders,'Content-Length: 0','Content-Length: 0'])],
   ['encoded GET',rawBytes('GET','/state',[...getHeaders,'Content-Encoding: identity'])],
   ['advertised trailer GET',rawBytes('GET','/state',[...getHeaders,'Trailer: X-Test'])],
   ['chunked GET',rawBytes('GET','/state',[...getHeaders,'Transfer-Encoding: chunked'],'0\r\n\r\n')],
   ['duplicate token POST',rawBytes('POST','/choose',[...postHeaders,'X-Fixture-Token: '+token,cl],mutationBody)],
   ['duplicate host POST',rawBytes('POST','/choose',[...postHeaders,'Host: '+host,cl],mutationBody)],
   ['duplicate origin POST',rawBytes('POST','/choose',[...postHeaders,'Origin: '+origin,cl],mutationBody)],
   ['duplicate type POST',rawBytes('POST','/choose',[...postHeaders,'Content-Type: application/json',cl],mutationBody)],
   ['duplicate length POST',rawBytes('POST','/choose',[...postHeaders,cl,cl],mutationBody)],
   ['encoded POST',rawBytes('POST','/choose',[...postHeaders,'Content-Encoding: identity',cl],mutationBody)],
   ['trailer POST',rawBytes('POST','/choose',[...postHeaders,'Trailer: X-Test',cl],mutationBody)],
   ['chunked POST',rawBytes('POST','/choose',[...postHeaders,'Transfer-Encoding: chunked'],Buffer.concat([Buffer.from(mutationBody.length.toString(16)+'\r\n'),mutationBody,Buffer.from('\r\n0\r\n\r\n')]))],
   ['zero POST',rawBytes('POST','/choose',[...postHeaders,'Content-Length: 0'])],
   ['missing length POST',rawBytes('POST','/choose',postHeaders)],
   ['noncanonical POST length',rawBytes('POST','/choose',[...postHeaders,'Content-Length: 0'+mutationBody.length],mutationBody)],
   ['oversized POST',rawBytes('POST','/choose',[...postHeaders,'Content-Length: 2049'],Buffer.alloc(2049,32))],
   ['invalid UTF-8 POST',rawBytes('POST','/choose',[...postHeaders,'Content-Length: 2'],Buffer.from([0xc0,0xaf]))],
   ['invalid JSON POST',rawBytes('POST','/choose',[...postHeaders,'Content-Length: 1'],'{')],
   ['duplicate JSON keys',rawBytes('POST','/choose',[...postHeaders,'Content-Length: '+Buffer.byteLength('{"key":"a","key":"b"}')],'{"key":"a","key":"b"}')],
   ['truncated POST',rawBytes('POST','/choose',[...postHeaders,cl],mutationBody.subarray(0,mutationBody.length-1)),true],
   ['excess header fields',rawBytes('GET','/state',[...getHeaders,...Array.from({length:25},(_,i)=>'X-Test-'+i+': x')])],
   ['excess header bytes',rawBytes('GET','/state',[...getHeaders,'X-Long: '+'x'.repeat(5000)])],
   ['expect continue',rawBytes('POST','/choose',[...postHeaders,'Expect: 100-continue',cl],mutationBody)],
   ['expect unsupported',rawBytes('POST','/choose',[...postHeaders,'Expect: synthetic-invalid',cl],mutationBody)],
   ['denied pipelined follow-up',Buffer.concat([rawBytes('GET','/state',[...getHeaders.filter(h=>!h.startsWith('Connection')),'Connection: keep-alive','Content-Encoding: identity']),rawBytes('GET','/state',getHeaders)])]
  ];
  for(const [label,bytes,halfClose] of malformedRaw){const response=await rawSocket(bytes,halfClose);assert.ok(response===''||/^HTTP\/1\.1 (?:400|417|431)\b/.test(response),label+' must be denied');assert.ok(!/HTTP\/1\.1 200\b|"accounts"|"choice"|"outcome"/.test(response),label+' must not disclose or return native action');assert.deepEqual(preview.counts(),rawBaseline,label+' must not reach native fixture');}
  console.log('Malformed raw preview frames denied without native operations:',malformedRaw.length);assert.deepEqual(external,[]);assert.deepEqual(errors,[]);
  process.stdout.write('Actual Linux connector-account choice: explicit keyboard selection, durable restart, stale choice, invalidated preference, actual offline/reconnect, held state and committed choice, synthetic page lifecycle, missing receipt body and explicit reconciliation; no provider actions.\n');
}finally{try{await browser?.close();}finally{await preview.close();}}
