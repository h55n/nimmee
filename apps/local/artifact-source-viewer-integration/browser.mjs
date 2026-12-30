import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {join} from 'node:path';
import {statfsSync} from 'node:fs';
import {createFixture,textSource} from './fixture.ts';
if(!process.env.PLAYWRIGHT_MODULE||!process.env.CHROMIUM_PATH)throw new Error('Use an independently installed Playwright module and sandbox-capable Chromium executable.');
const disk=statfsSync(process.cwd(),{bigint:true});if(disk.bavail*disk.bsize<3254779904n)throw new Error('Fixture disk reserve unavailable.');
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE),fixture=await createFixture(),external=[],errors=[];
let browser,host,probeSeen=false;
const deny=createServer((req,res)=>{
  if(req.url==='http://'+req.headers.host+'/isolation-probe'&&!probeSeen)probeSeen=true;
  else external.push('Denied non-fixture request');
  res.writeHead(403,{'Connection':'close','Content-Type':'text/plain','Content-Length':'6'}).end('Denied');
});
deny.on('connect',(_req,socket)=>{external.push('Denied tunnel');socket.destroy();});
await new Promise((resolve,reject)=>{deny.once('error',reject);deny.listen(0,'127.0.0.1',resolve);});
const blocker='http://127.0.0.1:'+deny.address().port;
try{
  browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH,headless:true,chromiumSandbox:true,args:['--disable-background-networking','--disable-component-update','--disable-dev-shm-usage','--disable-gpu','--renderer-process-limit=2']});
  host=await fixture.start();const {url,port,session}=host,endpoint=url+'/fixture/source',before=fixture.evidence(),initialChecks=fixture.checks();const context=await browser.newContext({serviceWorkers:'block',proxy:{server:blocker,bypass:'127.0.0.1:'+port},viewport:{width:390,height:844},reducedMotion:'reduce'});
  const probe=await context.newPage();
  assert.equal((await probe.goto(blocker+'/isolation-probe',{timeout:5000})).status(),403);
  assert.equal(probeSeen,true);
  await probe.close();
  const bootstrap=route=>{const request=route.request(),target=new URL(request.url());if(target.origin!==url){external.push('Non-fixture request');return route.abort();}if(request.isNavigationRequest()&&target.pathname==='/'&&!target.search)return route.continue({headers:{...request.headers(),'x-nimmee-fixture-session':session}});return route.continue();};
  await context.route('**/*',bootstrap);
  const page=await context.newPage();page.setDefaultTimeout(5000);page.on('pageerror',()=>errors.push('Page error'));let reads=0;page.on('request',r=>{if(r.url()===endpoint&&r.method()==='GET')reads++;});
  const panel=page.getByRole('region',{name:'Selected source preview'}),source=page.locator('#source'),open=page.getByRole('button',{name:'Open selected source'}),refresh=page.getByRole('button',{name:'Refresh source'}),close=page.getByRole('button',{name:'Close preview'}),wrap=page.getByRole('checkbox',{name:'Wrap lines'});
  const status=async expected=>page.waitForFunction(value=>document.getElementById('status')?.textContent===value,expected);
  await page.goto(url);
  await context.unroute('**/*',bootstrap);
  context.on('request',request=>{if(new URL(request.url()).origin!==url)external.push('Unexpected origin');});
  await status('Preview closed.');assert.equal(reads,0);assert.equal(fixture.checks(),initialChecks);assert.ok(!await panel.isVisible());
  const firstGet=page.waitForRequest(r=>r.url()===endpoint&&r.method()==='GET');await open.click();assert.ok(await (await firstGet).headerValue('x-nimmee-fixture-session')===session);await status('Selected source loaded.');assert.equal(reads,1);assert.equal(await page.locator('#bytes').textContent(),`Showing 8190 of ${Buffer.byteLength(textSource)} source UTF-8 bytes.`);assert.equal(await page.locator('#extent').textContent(),'Truncated preview. This is not the complete artifact.');assert.ok(await source.evaluate(node=>node===document.activeElement));
  const visible=await source.textContent();for(const marker of ['U+FEFF BOM','CRLF','CR','LF','TAB','U+202E BIDI CONTROL','U+202C BIDI CONTROL','U+200B FORMAT CONTROL','U+2028 LINE SEPARATOR'])assert.ok(visible.includes('⟦'+marker+'⟧'));assert.ok(visible.includes('<script>window.syntheticSourceRan=true</script>')&&visible.includes('https://example.invalid'));assert.doesNotMatch(visible,/\p{Cf}|[\r\t\u2028\u2029]/u);assert.equal(await source.locator('script,a,section').count(),0);assert.ok(await page.evaluate(()=>globalThis.syntheticSourceRan===undefined));assert.ok(await source.locator('.control-marker').count()>0);assert.equal(await page.getByRole('button',{name:/copy|export|download|send/i}).count(),0);
  await wrap.uncheck();assert.ok(await source.evaluate(node=>node.scrollWidth>node.clientWidth));assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));await wrap.check();assert.ok(await source.evaluate(node=>node.scrollWidth<=node.clientWidth));const scroll=await source.evaluate(node=>{const before=window.scrollY;node.scrollTop=node.scrollHeight;return {source:node.scrollTop,before,after:window.scrollY};});assert.ok(scroll.source>0);assert.equal(scroll.before,scroll.after);assert.deepEqual(fixture.evidence(),before);
  function within(name,promise,until){let timer;return Promise.race([Promise.resolve(promise),new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('Timed out: '+name)),Math.max(1,Math.ceil(until-performance.now())));})]).finally(()=>clearTimeout(timer));}
  const left=until=>Math.max(1,Math.ceil(until-performance.now()));
  const holds=[],failedRequests=new Map();
  const onFailed=request=>{if(request.url()===endpoint)failedRequests.set(request,request.failure()?.errorText??'unknown request failure');};page.on('requestfailed',onFailed);
  const phase=(slot,name)=>process.stdout.write(JSON.stringify({browser:browser.version(),slot:slot.label,phase:name,remainingMs:left(slot.deadline),terminal:slot.terminal})+'\n');
  function queue(label,type){
    const gate=host.armNextSourceResponse(),deadline=performance.now()+5000;
    const request=page.waitForRequest(r=>r.url()===endpoint&&r.method()==='GET',{timeout:left(deadline)}).then(value=>({value}),error=>({error}));
    const slot={label,type,gate,deadline,requestPromise:request,request:null,bodyBytes:0,released:false,terminal:null};
    gate.finished.then(value=>{slot.terminal=value;});holds.push(slot);phase(slot,'armed');return slot;
  }
  function noFailure(slot){assert.equal(failedRequests.get(slot.request),undefined,'Real HTTP request failed: '+slot.label);}
  async function ready(slot,until=slot.deadline){
    const request=await within(slot.label+' actual request',slot.requestPromise,until);if(request.error)throw request.error;slot.request=request.value;phase(slot,'requested');
    const entered=await within(slot.label+' actual prepared native response',slot.gate.entered,until);assert.equal(entered.status,200);assert.equal(typeof entered.body,'string');
    const body=JSON.parse(entered.body);slot.bodyBytes=Buffer.byteLength(entered.body);
    assert.equal(body.kind,'inert-text-source');assert.equal(body.contentType,slot.type);assert.ok(body.text.includes(slot.type==='text/plain'?'window.syntheticSourceRan':'<script>synthetic()</script>'));
    assert.equal(slot.terminal,null);phase(slot,'prepared');noFailure(slot);
  }
  async function hold(button,label,type){const slot=queue(label,type);await within(label+' click',button.click({timeout:left(slot.deadline)}),slot.deadline);await ready(slot);return slot;}
  async function deliver(slot){
    const response=page.waitForResponse(r=>r.request()===slot.request&&r.status()===200,{timeout:left(slot.deadline)}).then(value=>({value}),error=>({error}));
    phase(slot,'release');slot.released=true;slot.gate.release();assert.equal(await within(slot.label+' actual server response finish',slot.gate.finished,slot.deadline),'sent');
    const received=await within(slot.label+' browser response status',response,slot.deadline);if(received.error)throw received.error;
    phase(slot,'headers');assert.equal(received.value.status(),200);assert.equal(await within(slot.label+' exact response length',received.value.headerValue('content-length'),slot.deadline),String(slot.bodyBytes));noFailure(slot);
  }
  function stillHeld(slot){assert.equal(slot.released,false);assert.equal(slot.terminal,null);noFailure(slot);}
  async function capCleared(id,...slots){const until=Math.min(...slots.map(s=>s.deadline));await within('application pending cap cleared',page.waitForFunction(id=>document.getElementById(id)?.disabled===false,id,{timeout:left(until)}),until);assert.ok(performance.now()<until);for(const slot of slots)noFailure(slot);}
  const state=()=>page.evaluate(()=>({status:document.getElementById('status').textContent,type:document.getElementById('type').textContent,text:document.getElementById('source').textContent,hidden:document.getElementById('source').hidden}));
  async function loaded(slot){await within(slot.label+' rendered source',status('Selected source loaded.'),slot.deadline);phase(slot,'rendered');noFailure(slot);}
    await page.evaluate(()=>{
      const original={parse:JSON.parse,add:document.addEventListener,remove:document.removeEventListener};
      const descriptors={parse:Object.getOwnPropertyDescriptor(JSON,'parse'),add:Object.getOwnPropertyDescriptor(document,'addEventListener'),remove:Object.getOwnPropertyDescriptor(document,'removeEventListener')};
      if(Object.hasOwn(globalThis,'__sourceWitness'))throw new Error('Unexpected existing source witness');
      const entries=[],parses=[];
      document.addEventListener=function(type,listener,...options){
        const result=Reflect.apply(original.add,this,[type,listener,...options]);
        if(type==='focusin'&&listener?.name==='observeFocus')entries.push({listener,removed:0});
        return result;
      };
      document.removeEventListener=function(type,listener,...options){
        const result=Reflect.apply(original.remove,this,[type,listener,...options]);
        if(type==='focusin')for(const entry of entries)if(entry.listener===listener)entry.removed++;
        return result;
      };
      JSON.parse=function(...args){
        const result=Reflect.apply(original.parse,this,args);
        if(result?.kind==='inert-text-source'&&typeof args[0]==='string')parses.push(args[0]);
        return result;
      };
      globalThis.__sourceWitness={
        reset(){entries.length=0;parses.length=0;},
        snapshot:()=>({removed:entries.map(entry=>entry.removed),parses:[...parses]}),
        restore(){
          Object.defineProperty(JSON,'parse',descriptors.parse);
          for(const [name,descriptor] of [['addEventListener',descriptors.add],['removeEventListener',descriptors.remove]]){if(descriptor)Object.defineProperty(document,name,descriptor);else delete document[name];}
          delete globalThis.__sourceWitness;
        }
      };
    });
  const completedRequests=new Set();
  const onFinished=request=>{if(request.url()===endpoint)completedRequests.add(request);};
  page.on('requestfinished',onFinished);
  async function verifyTransport(slots){
    const snapshot=await page.evaluate(()=>globalThis.__sourceWitness.snapshot());
    const expected=[];
    for(const slot of slots){
      assert.ok(completedRequests.has(slot.request),slot.label+' missing requestfinished');
      const response=await within(slot.label+' response',slot.request.response(),slot.deadline);
      assert.ok(response);
      const bytes=await within(slot.label+' browser bytes',response.body(),slot.deadline);
      const prepared=await slot.gate.entered;
      assert.ok(bytes.equals(Buffer.from(prepared.body)));
      expected.push(prepared.body);
      noFailure(slot);
    }
    assert.equal(snapshot.parses.length,expected.length);
    expected.sort();
    assert.ok(snapshot.parses.sort().every((value,i)=>value===expected[i]));
    assert.ok(snapshot.removed.every(n=>n===1));
  }
  try{
    const a=await hold(refresh,'A old refresh','text/plain');assert.ok(!await source.isVisible());assert.equal(await source.textContent(),'');
    await within('close first pending',close.click(),a.deadline);assert.ok(!await panel.isVisible());assert.ok(await open.evaluate(node=>node===document.activeElement));
    const b=await hold(open,'B reopened but retired','text/plain');assert.ok(await refresh.isDisabled());
    await within('close both pending',close.click(),Math.min(a.deadline,b.deadline));assert.ok(await open.isDisabled());assert.ok(!await panel.isVisible());
    await deliver(a);await capCleared('open',a,b);stillHeld(b);assert.ok(!await panel.isVisible());assert.equal(await source.textContent(),'');assert.equal((await state()).status,'Preview closed.');
    const c=await hold(open,'C current reopen','text/plain');assert.ok(await refresh.isDisabled());
    await deliver(b);await capCleared('refresh',b,c);stillHeld(c);assert.deepEqual(await state(),{status:'Loading selected source.',type:'',text:'',hidden:true});
    await deliver(c);await loaded(c);assert.ok((await source.textContent()).includes('window.syntheticSourceRan'));
    const old=await hold(refresh,'D obsolete text refresh','text/plain');fixture.select(fixture.ids.json.id);
    const latest=await hold(refresh,'E newer JSON refresh','application/json');assert.ok(await refresh.isDisabled());
    await deliver(latest);await loaded(latest);assert.ok(!await refresh.isDisabled());stillHeld(old);
    assert.equal(await page.locator('#type').textContent(),'Declared type: application/json');assert.ok((await source.textContent()).includes('<script>synthetic()</script>'));
    await deliver(old);
    const probe=queue('F current JSON probe','application/json'),until=Math.min(old.deadline,probe.deadline);
    const captured=await within('atomic newer state and pending-cap probe',page.evaluate(()=>{
      const seen={status:document.getElementById('status').textContent,type:document.getElementById('type').textContent,text:document.getElementById('source').textContent};const button=document.getElementById('refresh');button.click();return {...seen,capped:button.disabled};
    }),until);
    assert.equal(captured.status,'Selected source loaded.');assert.equal(captured.type,'Declared type: application/json');assert.ok(captured.text.includes('<script>synthetic()</script>'));assert.ok(!captured.text.includes('window.syntheticSourceRan'));
    await ready(probe,until);stillHeld(probe);
    if(captured.capped)await capCleared('refresh',old,probe);else{assert.ok(performance.now()<until);noFailure(old);assert.ok(!await refresh.isDisabled());}
    assert.deepEqual(await state(),{status:'Loading selected source.',type:'',text:'',hidden:true});
    await deliver(probe);await loaded(probe);assert.equal(await page.locator('#type').textContent(),'Declared type: application/json');assert.ok((await source.textContent()).includes('<script>synthetic()</script>'));assert.ok(!(await source.textContent()).includes('window.syntheticSourceRan'));
    assert.equal(holds.length,6);assert.ok(holds.every(slot=>slot.terminal==='sent'));assert.equal(failedRequests.size,0);
    await verifyTransport([a,b,c,latest,old,probe]);
    await page.evaluate(()=>globalThis.__sourceWitness.reset());
    async function fullyDelivered(slot){
      const finished=page.waitForEvent('requestfinished',{predicate:r=>r===slot.request,timeout:left(slot.deadline)}).then(value=>({value}),error=>({error}));
      await deliver(slot);
      const completed=await within(slot.label+' exact requestfinished',finished,slot.deadline);if(completed.error)throw completed.error;
      assert.equal(completed.value,slot.request);
      const response=await within(slot.label+' matched HTTP response',slot.request.response(),slot.deadline);
      assert.ok(response);assert.equal(response.status(),200);
      const body=await within(slot.label+' full browser body',response.body(),slot.deadline);
      const prepared=await slot.gate.entered;
      assert.deepEqual(body,Buffer.from(prepared.body,'utf8'));noFailure(slot);
      return prepared.body;
    }
    {
      fixture.select(fixture.ids.text.id);
      const g=await hold(refresh,'G stale body consumption','text/plain');
      fixture.select(fixture.ids.json.id);
      const h=await hold(refresh,'H newer JSON before stale completion','application/json');
      const until=Math.min(g.deadline,h.deadline);
      assert.deepEqual(await within('two distinct app load registrations',page.evaluate(()=>globalThis.__sourceWitness.snapshot()),until),{removed:[0,0],parses:[]});
      const hBody=await fullyDelivered(h);await loaded(h);stillHeld(g);
      const newest=await within('newest visible state',state(),until);
      assert.equal(newest.status,'Selected source loaded.');assert.equal(newest.type,'Declared type: application/json');assert.ok(newest.text.includes('<script>synthetic()</script>'));assert.equal(newest.hidden,false);
      const gBody=await fullyDelivered(g);
      await within('both app loads settled after successful parse',page.waitForFunction(({gBody,hBody})=>{
        const observed=globalThis.__sourceWitness.snapshot();
        return observed.removed.length===2&&observed.removed.every(n=>n===1)&&observed.parses.length===2&&observed.parses[0]===hBody&&observed.parses[1]===gBody;
      },{gBody,hBody},{timeout:left(until)}),until);
      assert.deepEqual(await within('stale completion leaves the newer generation visible',state(),until),newest);
      assert.ok(!await within('settled controls',refresh.isDisabled(),until));
      assert.ok(performance.now()<until);noFailure(g);noFailure(h);
      assert.equal(holds.length,8);assert.ok(holds.every(slot=>slot.terminal==='sent'));assert.equal(failedRequests.size,0);
      process.stdout.write('Actual G/H stale response: matched requestfinished, exact body, application parse and settled finally before next click; newer JSON unchanged.\n');
    }
  }catch(error){
    const stats=await page.evaluate(()=>{
      const {parses,removed}=globalThis.__sourceWitness.snapshot();
      return {parsed:parses.length,settled:removed.filter(n=>n===1).length};
    });
    process.stdout.write(JSON.stringify({...stats,transport:holds.map(slot=>({label:slot.label,finished:completedRequests.has(slot.request),failed:failedRequests.has(slot.request),sent:slot.terminal==='sent'}))})+'\n');
    throw error;
  }finally{
    page.off('requestfinished',onFinished);
    await page.evaluate(()=>globalThis.__sourceWitness.restore());
    for(const slot of holds)phase(slot,failedRequests.has(slot.request)?'failed':'end');page.off('requestfailed',onFailed);}
  fixture.setPreview(false);await refresh.click();await status('Source unavailable. Refresh to check access.');assert.ok(!await source.isVisible());assert.equal(await source.textContent(),'');fixture.setPreview(true);await refresh.click();await status('Selected source loaded.');fixture.select(fixture.ids.empty.id);await refresh.click();await status('Selected source loaded.');assert.equal(await page.locator('#empty').textContent(),'Empty source (0 UTF-8 bytes).');assert.ok(await page.locator('#empty').isVisible());assert.ok(!await source.isVisible());fixture.select(fixture.ids.reserved.id);await refresh.click();await status('Source unavailable. Refresh to check access.');assert.ok(!await source.isVisible());
  fixture.select(fixture.ids.text.id);await refresh.click();await status('Selected source loaded.');for(const width of [320,390,1440]){await page.setViewportSize({width,height:844});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));if(process.env.SCREENSHOT_DIR&&width!==320)await page.screenshot({path:join(process.env.SCREENSHOT_DIR,`source-${width}.png`),fullPage:true});}
  await page.route(endpoint,r=>r.fulfill({status:200,contentType:'application/json',body:JSON.stringify({kind:'inert-text-source',contentType:'text/plain',sourceByteLength:1,previewByteLength:1,truncated:false,text:'x',artifactId:'private-response-canary'})}));await refresh.click();await status('Source unavailable. Refresh to check access.');assert.equal(await source.textContent(),'');assert.ok(!(await page.locator('body').textContent()).includes('private-response-canary'));await page.unroute(endpoint);await refresh.click();await status('Selected source loaded.');
  assert.deepEqual(fixture.evidence(),before);await host.close();await refresh.click();await status('Source unavailable. Refresh to check access.');assert.equal(await source.textContent(),'');host=await fixture.start(port,session);await refresh.click();await status('Selected source loaded.');assert.equal(await page.locator('#bytes').textContent(),`Showing 8190 of ${Buffer.byteLength(textSource)} source UTF-8 bytes.`);assert.deepEqual(fixture.evidence().rows,before.rows);assert.deepEqual(external,[]);assert.deepEqual(errors,[]);
  process.stdout.write('Actual sandboxed Chromium: admitted explicit selected source, bounded bytes/control markers, no markup/link execution, native scroll/wrap, held genuine response close and newer-refresh fences, denied/empty/not-ready/malformed, durable reopen and responsive views. No storage mutation.\n');
}finally{try{await browser?.close();}finally{try{await host?.close();}finally{deny.closeAllConnections();deny.close();}}}
