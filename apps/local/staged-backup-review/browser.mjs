import assert from 'node:assert/strict';
import {join} from 'node:path';
import {startPreview} from './preview.mjs';
const pw=await import(process.env.PLAYWRIGHT_MODULE??'playwright'),preview=await startPreview();let browser;
try{
 browser=await pw.chromium.launch({executablePath:process.env.CHROMIUM_PATH??undefined,headless:true,chromiumSandbox:true,args:['--disable-dev-shm-usage','--disable-gpu','--renderer-process-limit=2']});
 const context=await browser.newContext({viewport:{width:390,height:844},reducedMotion:'reduce'}),page=await context.newPage();const external=[],errors=[];page.setDefaultTimeout(3500);page.on('pageerror',e=>errors.push(e.message));const origin=new URL(preview.url).origin;
 await context.route('**/*',route=>{if(new URL(route.request().url()).origin===origin)return route.continue();external.push('Non-preview request');return route.abort();});await page.goto(preview.url);
 const panel=page.getByRole('region',{name:'Staged backup verification',exact:true}),status=panel.getByRole('status'),list=panel.getByRole('list',{name:'Verified staged objects',exact:true}),rows=list.getByRole('listitem');
 const verify=panel.getByRole('button',{name:'Verify staged objects',exact:true}),recheck=panel.getByRole('button',{name:'Recheck exact verification',exact:true}),cancel=panel.getByRole('button',{name:'Cancel verification',exact:true}),filter=panel.getByLabel('Show verification status',{exact:true});
 const wait=async m=>{await panel.getByText(m,{exact:true}).waitFor({state:'visible'});assert.equal(await status.textContent(),m);};
 const before=preview.inventoryEvidence(),total=before.slice(0,3).reduce((sum,x)=>sum+x.size,0),firstCounts=preview.counts();
 await wait('Verify the selected staged backup.');assert.equal(firstCounts.stageOpens,0);assert.ok(await recheck.isDisabled());assert.ok(await cancel.isDisabled());
 await verify.focus();await page.keyboard.press('Enter');await wait('Staged integrity and conflict verification complete. No restore was performed.');
 assert.equal(await rows.count(),3);assert.deepEqual(await rows.locator('strong').allTextContents(),['artifacts/c.txt','notes/b.txt','profiles/a.json']);
 assert.deepEqual(await rows.locator('.backup-status').allTextContents(),['Add','Conflict','Identical']);await panel.getByText('Verified 3 staged objects ('+total+' bytes). Add: 1. Identical: 1. Conflict: 1.',{exact:true}).waitFor();assert.equal(preview.counts().yieldedBytes,total);assert.equal(preview.counts().streamsClosed,3);
 if(process.env.SCREENSHOT_DIR)await page.screenshot({path:join(process.env.SCREENSHOT_DIR,'staged-backup-mobile-390.png')});
 const beforeFilter=preview.counts();await filter.selectOption('conflict');assert.equal(await rows.count(),1);assert.equal(await rows.locator('strong').textContent(),'notes/b.txt');await panel.getByText('1 displayed of 3 verified staged objects.',{exact:true}).waitFor();assert.deepEqual(preview.counts(),beforeFilter);
 await recheck.click();await wait('Exact prior verification is still current. No restore was performed.');assert.equal(await rows.count(),3);assert.equal(preview.counts().yieldedBytes,total*2);assert.equal(preview.counts().streamsClosed,6);assert.deepEqual(preview.inventoryEvidence(),before);
 preview.changeStage();await recheck.click();await wait('Verification unavailable or changed. Verify again.');assert.equal(await rows.count(),0);assert.ok(await recheck.isDisabled());assert.equal(await panel.locator('.backup-counts').isVisible(),false);
 const beforeCancel=preview.counts(),held=preview.armHold();await verify.click();let timer;
 try{await Promise.race([held,new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('Actual disk stream did not reach held phase')),3000);})]);}finally{clearTimeout(timer);}
 assert.equal(preview.counts().streamsOpened,beforeCancel.streamsOpened+1);assert.ok(preview.counts().yieldedBytes>beforeCancel.yieldedBytes);assert.ok(await verify.isDisabled());assert.equal(await cancel.isDisabled(),false);
 await cancel.click();await wait('Verification cancelled. No restore was performed.');assert.equal(await rows.count(),0);assert.equal(preview.counts().cancels,beforeCancel.cancels+1);assert.equal(preview.counts().streamsClosed,beforeCancel.streamsClosed+1);assert.equal(preview.counts().yieldedBytes-beforeCancel.yieldedBytes,7);assert.deepEqual(preview.inventoryEvidence(),before);
 await verify.click();await wait('Staged integrity and conflict verification complete. No restore was performed.');assert.equal(await rows.count(),3);assert.equal(preview.counts().streamsOpened,preview.counts().streamsClosed);
 for(const width of [320,390,768,1440]){await page.setViewportSize({width,height:820});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));}
 await page.emulateMedia({colorScheme:'dark'});assert.equal(await page.evaluate(()=>getComputedStyle(document.documentElement).getPropertyValue('--canvas').trim()),'#141B1C');if(process.env.SCREENSHOT_DIR)await page.screenshot({path:join(process.env.SCREENSHOT_DIR,'staged-backup-desktop-dark.png')});
 preview.setAllowed(false);const denied=preview.counts();await verify.click();await wait('Verification unavailable or changed. Verify again.');assert.equal(preview.counts().stageOpens,denied.stageOpens);assert.equal(preview.counts().yieldedBytes,denied.yieldedBytes);assert.equal(await rows.count(),0);assert.ok(await recheck.isDisabled());assert.deepEqual(preview.inventoryEvidence(),before);
 const bad=preview.counts(),token=await page.locator('meta[name=fixture-token]').getAttribute('content');assert.ok(token);const headers=await fetch(preview.url);assert.match(headers.headers.get('content-security-policy')??'',/connect-src 'self'/);
 assert.equal((await fetch(origin+'/verify')).status,404);assert.equal((await fetch(origin+'/README.md')).status,404);
 assert.equal((await fetch(origin+'/verify',{method:'POST',headers:{origin,'content-type':'application/json'},body:'{}'})).status,404);
 assert.equal((await fetch(origin+'/verify',{method:'POST',headers:{origin:'http://foreign.invalid','content-type':'application/json','x-fixture-token':token},body:'{}'})).status,404);
 assert.equal((await fetch(origin+'/verify',{method:'POST',headers:{origin,'content-type':'text/plain','x-fixture-token':token},body:'{}'})).status,404);
 const h={origin,'content-type':'application/json','x-fixture-token':token};
 assert.equal((await fetch(origin+'/verify',{method:'POST',headers:h,body:JSON.stringify({operationKey:'foreign',stageId:'foreign'})})).status,400);
 assert.equal((await fetch(origin+'/recheck',{method:'POST',headers:h,body:JSON.stringify({operationKey:'foreign',reviewDigest:'foreign'})})).status,400);
 assert.equal((await fetch(origin+'/restore',{method:'POST',headers:h,body:'{}'})).status,404);assert.equal((await fetch(origin+'/verify',{method:'POST',headers:h,body:JSON.stringify({padding:'x'.repeat(2048)})})).status,400);
 assert.deepEqual(preview.counts(),bad);assert.deepEqual(external,[]);assert.deepEqual(errors,[]);
 process.stdout.write('Actual sandboxed staged-backup review: disk byte verification, exact conflict metadata and recheck, changed stage, real cooperative stream cancellation, explicit fresh verify and denied scope. No restore or writes.\n');
}finally{try{await browser?.close();}finally{await preview.close();}}
