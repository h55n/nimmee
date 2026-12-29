import assert from 'node:assert/strict';
import {createFixture,prefix,textSource} from './fixture.ts';
if(!process.env.PLAYWRIGHT_MODULE||!process.env.CHROMIUM_PATH)throw new Error('Use existing authorized sandbox-capable Chromium and Playwright');
const kind=process.env.FOCUS_CASE??'success';assert.ok(['success','denied'].includes(kind));
const expectedStatus=kind==='success'?200:403,expectedMessage=kind==='success'?'Selected source loaded.':'Source unavailable. Refresh to check access.';
const start=performance.now(),phase=(name,detail={})=>process.stdout.write(JSON.stringify({case:kind,phase:name,ms:Math.round(performance.now()-start),...detail})+'\n');
function within(name,promise,until){let timer;return Promise.race([Promise.resolve(promise),new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('Timed out: '+name)),Math.max(1,Math.ceil(until-performance.now())));})]).finally(()=>clearTimeout(timer));}
const budget=()=>performance.now()+5000;
let browser,host,page,handler,endpoint,deadline=0;
const ready=Promise.withResolvers(),release=Promise.withResolvers();let intercepted=0,handlerFault=null;
try{
 phase('fixture-start');const fixture=await within('fixture seed',createFixture(),budget());
 host=await within('fixture listen',fixture.start(),budget());const {url,session}=host;endpoint=url+'/fixture/source';
 phase('fixture-ready');const {chromium}=await import(process.env.PLAYWRIGHT_MODULE);
 browser=await within('browser launch',chromium.launch({executablePath:process.env.CHROMIUM_PATH,headless:true,chromiumSandbox:true,timeout:5000,args:['--disable-background-networking','--disable-component-update','--disable-dev-shm-usage','--disable-gpu','--renderer-process-limit=2']}),budget());
 phase('browser-ready');const context=await within('browser context',browser.newContext({viewport:{width:390,height:844},reducedMotion:'reduce'}),budget());
 await within('context route',context.route('**/*',route=>{const req=route.request(),target=new URL(req.url());if(target.origin!==url)return route.abort();if(req.isNavigationRequest()&&target.pathname==='/'&&!target.search)return route.continue({headers:{...req.headers(),'x-nimmee-fixture-session':session}});return route.continue();}),budget());
 page=await within('new page',context.newPage(),budget());page.setDefaultTimeout(5000);
 await within('navigate fixture',page.goto(url,{timeout:5000}),budget());
 const open=page.getByRole('button',{name:'Open selected source'}),refresh=page.getByRole('button',{name:'Refresh source'}),close=page.getByRole('button',{name:'Close preview'}),source=page.locator('#source');
 await within('initial open',open.click({timeout:5000}),budget());
 await within('initial render',page.waitForFunction(()=>document.getElementById('status')?.textContent==='Selected source loaded.',null,{timeout:5000}),budget());
 assert.ok(await within('initial focus',source.evaluate(node=>node===document.activeElement),budget()));phase('initial-open-focus-positive');
 if(kind==='denied')fixture.setPreview(false);
 handler=async route=>{
  try{
   intercepted++;phase('intercept-enter',{count:intercepted});assert.equal(intercepted,1);
   const remaining=Math.max(1,Math.ceil(deadline-performance.now()));
   const actual=await within('actual held HTTP',route.fetch({timeout:remaining}),deadline);
   phase('actual-http',{status:actual.status()});if(actual.status()===200){const raw=await within('native response full bytes',actual.body(),deadline);const payload=JSON.parse(raw.toString('utf8'));assert.equal(payload.text,prefix);assert.equal(payload.previewByteLength,8190);assert.equal(payload.sourceByteLength,Buffer.byteLength(textSource));phase('native-response-body-verified',{bytes:raw.length});}ready.resolve({status:actual.status()});
   await within('parent release',release.promise,deadline);phase('fulfill-start');
   await within('fulfill held response',route.fulfill({response:actual}),deadline);phase('fulfill-complete');
  }catch(error){handlerFault=error;phase('route-fault',{message:String(error)});ready.resolve({error});try{await within('route cleanup abort',route.abort(),performance.now()+1000);}catch(cleanup){phase('route-cleanup-fault',{message:String(cleanup)});}}
 };
 await within('route install',page.route(endpoint,handler),budget());phase('route-installed');deadline=performance.now()+5000;
 await within('refresh click',refresh.click({timeout:5000}),deadline);phase('refresh-clicked');
 const held=await within('held response ready',ready.promise,deadline);if(held.error)throw held.error;
 assert.equal(held.status,expectedStatus);assert.ok(!await within('source hidden',source.isVisible(),deadline));
 await within('deliberate close focus',close.focus({timeout:Math.max(1,Math.ceil(deadline-performance.now()))}),deadline);
 assert.ok(await within('close focus before release',close.evaluate(node=>node===document.activeElement),deadline));phase('close-focus-before-release');
 const response=page.waitForResponse(r=>r.url()===endpoint&&r.status()===expectedStatus,{timeout:Math.max(1,Math.ceil(deadline-performance.now()))}).then(value=>({value}),error=>({error}));
 release.resolve();phase('released');
 const completed=await within('page actual response',response,deadline);if(completed.error)throw completed.error;
 assert.equal(completed.value.status(),expectedStatus);phase('page-response-headers',{status:completed.value.status()});
 await within('renderer status',page.waitForFunction(value=>document.getElementById('status')?.textContent===value,expectedMessage,{timeout:Math.max(1,Math.ceil(deadline-performance.now()))}),deadline);
 const observed=await within('focus observation',page.evaluate(()=>({focus:document.activeElement?.id??'',status:document.getElementById('status')?.textContent,sourceHidden:document.getElementById('source')?.hidden,bytesText:document.getElementById('bytes')?.textContent,sourceText:document.getElementById('source')?.textContent})),deadline);
 phase('observed',{focus:observed.focus,status:observed.status,sourceHidden:observed.sourceHidden});if(handlerFault)throw handlerFault;if(expectedStatus===200){assert.equal(observed.bytesText,'Showing 8190 of '+Buffer.byteLength(textSource)+' source UTF-8 bytes.');assert.ok(observed.sourceText?.includes('<script>window.syntheticSourceRan=true</script>'));}else{assert.equal(observed.sourceText,'');}
 assert.equal(observed.status,expectedMessage);assert.equal(observed.sourceHidden,expectedStatus!==200);
 assert.equal(observed.focus,'close','Real completed request must not steal deliberate Close focus');phase('focus-preserved');
}finally{
 release.resolve();
 if(page&&handler&&endpoint)try{await within('route removal',page.unroute(endpoint,handler),performance.now()+1000);}catch(e){phase('cleanup-unroute-fault',{message:String(e)});process.exitCode=1;}
 const shutdown=[];if(browser)shutdown.push(within('browser close',browser.close(),budget()));if(host)shutdown.push(within('host close',host.close(),budget()));
 for(const result of await Promise.allSettled(shutdown))if(result.status==='rejected'){phase('cleanup-fault',{message:String(result.reason)});process.exitCode=1;}
}
