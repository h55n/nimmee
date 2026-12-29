import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {join} from 'node:path';
import {statfsSync} from 'node:fs';
import {createFixture,launchFixture} from './runner.ts';
import {intentDigest} from '../../../packages/contracts/v1/policy.ts';
import {createFixtureHost} from './host.ts';
import {startFixtureServer} from './server.ts';
import {LocalJournal} from '../src/journal.ts';
import {rmSync} from 'node:fs';

if(!process.env.PLAYWRIGHT_MODULE||!process.env.CHROMIUM_PATH)throw Error('Use an independently installed Playwright module and sandbox-capable Chromium executable.');
const disk=statfsSync(process.cwd(),{bigint:true});if(disk.bavail*disk.bsize<3254779904n)throw Error('Fixture disk reserve unavailable.');
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE);
const config=createFixture(),text='Local synthetic history note. नमस्ते\n<literal>',external=[],errors=[];
let browser,host;
function counts(){
  const journal=new DatabaseSync(join(config.directory,'journal-a.sqlite'),{readOnly:true}),provider=new DatabaseSync(join(config.directory,'provider-a.sqlite'),{readOnly:true});
  try{return ['run','events','command_receipt'].map(table=>journal.prepare('SELECT COUNT(*) AS n FROM '+table).get().n).concat(provider.prepare('SELECT COUNT(*) AS n FROM notes').get().n);}
  finally{journal.close();provider.close();}
}
function ledger(){const db=new DatabaseSync(join(config.directory,'provider-a.sqlite'),{readOnly:true});try{return db.prepare('SELECT digest,target,text,receipt FROM notes ORDER BY effect_key').all();}finally{db.close();}}
try{
  browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH,headless:true,chromiumSandbox:true,args:['--disable-background-networking','--disable-component-update','--disable-dev-shm-usage','--disable-gpu','--renderer-process-limit=2']});
  host=await launchFixture(config);const {port,url}=host;
  const context=await browser.newContext({viewport:{width:390,height:844},timezoneId:'Asia/Kolkata',locale:'en-US',reducedMotion:'reduce',extraHTTPHeaders:{'x-nimmee-fixture-session':config.tokens[0]}});
  await context.route('**/*',route=>{if(new URL(route.request().url()).origin===url)return route.continue();external.push('Non-fixture request');return route.abort();});
  const page=await context.newPage();page.setDefaultTimeout(5000);page.on('pageerror',()=>errors.push('Page error'));
  const history=page.locator('#history'),rows=history.locator('.history-row'),refresh=page.getByRole('button',{name:'Refresh history'}),reconnect=page.getByRole('button',{name:'Reconnect / refresh selected run'});
  const next=page.getByRole('button',{name:'Next (older)'}),previous=page.getByRole('button',{name:'Previous (newer)'}),back=page.getByRole('button',{name:'Back to history'});
  const toggle=history.locator('.history-technical-toggle');
  const selected=page.locator('#selected'),approve=page.getByRole('button',{name:'Approve once'}),deny=page.getByRole('button',{name:'Deny',exact:true});
  const detailRequests=[],decisionRequests=[],historyRequests=[];
  page.on('request',request=>{
    const target=new URL(request.url());if(target.origin!==url)return;
    if(request.method()==='GET'&&target.pathname.startsWith('/fixture/history/')){
      historyRequests.push(target.pathname);if(target.pathname.includes('/run/'))detailRequests.push(target.pathname);
    }
    if(request.method()==='POST'&&target.pathname.includes('/approval/'))decisionRequests.push(target.pathname);
  });
  const connected=()=>page.waitForFunction(()=>document.getElementById('connection')?.textContent==='Connected: fixture-workspace-a');
  const historyCount=n=>page.waitForFunction(n=>document.querySelector('#history .history-status')?.textContent===(n===1?'1 run in the anchored history':n+' runs in the anchored history'),n);
  const ids=()=>rows.evaluateAll(items=>items.map(item=>item.dataset.runId));
  const inboxCount=n=>page.waitForFunction(n=>document.querySelector('#inbox .needs-you-status')?.textContent===(n===1?'1 pending request':n+' pending requests'),n);
  const state=s=>page.waitForFunction(s=>document.getElementById('run-state')?.textContent===s,s);
  async function add(index){
    const r=await host.request('a','/fixture/append',{method:'POST',headers:{'idempotency-key':'history-fixture-'+index},
      body:JSON.stringify({id:'history-message-'+index,parts:[{kind:'text',text:index===0?text:'Separate synthetic run '+index}],mentions:['fixture-agent-a']})});
    assert.equal(r.status,202);return (await r.json()).runId;
  }
  async function choose(id){
    const button=rows.filter({has:page.locator('.history-run-id',{hasText:id})});
    const before=decisionRequests.length;
    const response=page.waitForResponse(r=>r.url().includes('/fixture/history/')&&r.url().includes('/run/'+id+'/')&&r.request().method()==='GET'&&r.status()===200);
    await button.focus();await button.press('Enter');const result=await response;
    await page.waitForFunction(id=>document.getElementById('run-id')?.textContent===id&&document.activeElement?.id==='selected-heading',id);
    assert.equal(decisionRequests.length,before);const value=await result.json();
    assert.equal(result.headers().etag,'"'+value.version+'"');assert.equal(value.runId,id);return value;
  }
  async function changePage(button,expected){
    await button.focus();await button.press('Enter');
    await page.waitForFunction(expected=>JSON.stringify([...document.querySelectorAll('#history .history-row')].map(row=>row.dataset.runId))===JSON.stringify(expected),expected);
    assert.deepEqual(await ids(),expected);assert.ok(await history.locator('h2').evaluate(el=>el===document.activeElement));
  }
  await page.goto(url);await connected();await historyCount(0);assert.equal(await rows.count(),0);
  assert.match(await page.locator('.workspace-scope').innerText(),/Synthetic fixture room and agent only/);
  const menu=page.locator('#open-room-menu'),drawer=page.locator('#room-drawer'),nav=page.locator('#room-nav');
  assert.equal(await nav.count(),1);
  const navRequests=[],trackNav=request=>navRequests.push(request.method());
  page.on('request',trackNav);
  await menu.focus();await page.keyboard.press('Enter');assert.ok(await drawer.evaluate(node=>node.matches(':modal')));
  assert.ok(await page.locator('#close-room-menu').evaluate(node=>node===document.activeElement));
  await page.keyboard.press('Shift+Tab');assert.ok(await page.locator('#scope-details summary').evaluate(node=>node===document.activeElement));
  await page.keyboard.press('Tab');assert.ok(await page.locator('#close-room-menu').evaluate(node=>node===document.activeElement));
  await page.setViewportSize({width:320,height:700});await page.evaluate(()=>{document.documentElement.style.fontSize='200%';});
  assert.ok(await drawer.evaluate(node=>node.getBoundingClientRect().width<=innerWidth&&node.scrollWidth<=node.clientWidth));
  await page.evaluate(()=>{document.documentElement.style.fontSize='';});
  await page.keyboard.press('Escape');assert.ok(!await drawer.isVisible());assert.ok(await menu.evaluate(node=>node===document.activeElement));
  await menu.press('Enter');await nav.getByRole('button',{name:'Approval inbox',exact:true}).press('Enter');
  assert.ok(!await drawer.isVisible());assert.ok(await page.locator('#inbox-scope').evaluate(node=>node===document.activeElement));
  await menu.press('Enter');await nav.getByRole('button',{name:'Conversation',exact:true}).press('Enter');
  assert.ok(await page.getByRole('textbox',{name:'Message',exact:true}).evaluate(node=>node===document.activeElement));
  await menu.press('Enter');await page.setViewportSize({width:1440,height:844});
  await page.waitForFunction(()=>!document.querySelector('#room-drawer').open&&document.querySelector('#room-rail').contains(document.querySelector('#room-nav')));
  assert.ok(!await menu.isVisible());assert.ok(await nav.isVisible());assert.ok(await nav.evaluate(node=>node.contains(document.activeElement)));
  await nav.getByRole('button',{name:'Run history',exact:true}).press('Enter');
  assert.ok(await page.locator('#history h2').evaluate(node=>node===document.activeElement));
  const binding=await host.request('a','/fixture/context');assert.equal(binding.status,200);const bound=await binding.json();
  assert.equal(await page.locator('#scope-ids').textContent(),'Room: '+bound.scope.thread+' · Agent: '+bound.agent);
  page.off('request',trackNav);assert.deepEqual(navRequests,[]);
  await page.setViewportSize({width:390,height:844});await menu.waitFor();
  await toggle.focus();await toggle.press('Enter');assert.equal(await toggle.getAttribute('aria-expanded'),'true');
  await context.setOffline(true);await page.waitForFunction(()=>!navigator.onLine&&document.querySelector('#history .host-workspace')?.getAttribute('data-state')==='offline');
  assert.equal(await history.locator('.history-exact,.history-technical-toggle').count(),0);
  assert.ok(await history.locator('h2').evaluate(el=>el===document.activeElement));
  await context.setOffline(false);await page.waitForFunction(()=>navigator.onLine);
  await reconnect.click();await connected();await historyCount(0);
  assert.equal(await toggle.getAttribute('aria-expanded'),'false');
  const created=[];for(let i=0;i<22;i++)created.push(await add(i));await historyCount(0);
  await refresh.click();await historyCount(22);const first=created.slice().reverse().slice(0,20),last=created.slice().reverse().slice(20);
  assert.deepEqual(await ids(),first);assert.match(await history.locator('.history-agent').innerText(),/Current fixture agent/);
  assert.match(await history.locator('.history-agent').innerText(),/Device journal/);
  const browserZone=await page.evaluate(()=>new Intl.DateTimeFormat().resolvedOptions().timeZone);
  assert.ok(['Asia/Kolkata','Asia/Calcutta'].includes(browserZone),'Requested Asia/Kolkata must resolve to an equivalent IANA zone');
  assert.equal(await history.locator('.history-time-zone').innerText(),'Times shown in your browser time zone: '+browserZone);
  assert.equal(await rows.locator('.history-run-id').first().isVisible(),false);
  assert.ok(!(await history.innerText()).includes(first[0]));
  assert.deepEqual(await rows.locator('.history-row-ordinal').allTextContents(),first.map((_,i)=>'Run '+(i+1)+' on this page'));
  assert.equal(await rows.locator('.history-run-state').first().textContent(),'queued');
  const localTime=rows.first().locator('.history-row-time time').first();
  assert.match(await localTime.textContent(),/GMT\+5:30/);
  const exactInstant=await localTime.getAttribute('datetime');
  assert.ok(exactInstant.endsWith('Z'));
  const localClock=await localTime.textContent();
  assert.equal(localClock,new Intl.DateTimeFormat('en-US',{year:'numeric',month:'short',day:'numeric',hour:'numeric',minute:'2-digit',second:'2-digit',timeZone:'Asia/Kolkata',timeZoneName:'shortOffset'}).format(new Date(exactInstant)));
  const presentationRequests=[],trackPresentation=request=>presentationRequests.push(request.method());
  page.on('request',trackPresentation);const beforePresentation=counts();
  await toggle.focus();await toggle.press('Enter');
  assert.equal(await toggle.getAttribute('aria-expanded'),'true');
  assert.ok(await rows.locator('.history-run-id').first().isVisible());
  assert.equal(await history.locator('.history-exact bdi').textContent(),'fixture-agent-a');
  assert.equal(await rows.first().locator('.history-exact time').first().textContent(),exactInstant.replace('T',' ').replace('Z',' UTC'));
  assert.ok(await toggle.evaluate(el=>el===document.activeElement));
  await toggle.press('Enter');assert.equal(await toggle.getAttribute('aria-expanded'),'false');
  assert.ok(!await rows.locator('.history-run-id').first().isVisible());
  assert.equal(await localTime.textContent(),localClock);
  page.off('request',trackPresentation);assert.deepEqual(presentationRequests,[]);assert.deepEqual(counts(),beforePresentation);
  assert.ok(await next.isEnabled()&&await previous.isDisabled());
  assert.ok(!(await history.innerText()).includes(text));assert.equal(await history.locator('.history-row').count(),20);
  const staleRow=await rows.first().elementHandle(),newRun=await add(22);created.push(newRun);const afterAppend=counts();
  await toggle.press('Enter');await changePage(next,last);assert.equal(await toggle.getAttribute('aria-expanded'),'false');assert.ok(!await rows.locator('.history-run-id').first().isVisible());assert.equal(await history.locator('.history-total').textContent(),'22');assert.ok(await previous.isEnabled()&&await next.isDisabled());
  const detailBefore=detailRequests.length;await staleRow.evaluate(el=>el.click());assert.equal(detailRequests.length,detailBefore);assert.equal(await selected.isVisible(),false);await staleRow.dispose();
  await changePage(previous,first);assert.ok(!(await ids()).includes(newRun));assert.deepEqual(counts(),afterAppend);
  await refresh.click();await historyCount(23);const newFirst=created.slice().reverse().slice(0,20),newLast=created.slice().reverse().slice(20);
  assert.deepEqual(await ids(),newFirst);assert.equal(newFirst[0],newRun);
  await host.advance('a',created[0]);await toggle.press('Enter');
  const stalePage=page.waitForResponse(r=>r.url().includes('/fixture/history/')&&r.url().includes('/page/')&&r.status()===412);
  await next.click();await stalePage;await page.waitForFunction(()=>document.querySelector('#history .host-workspace')?.getAttribute('data-state')==='unknown');
  assert.equal(await rows.count(),0);assert.equal(await history.locator('.history-summary').isVisible(),false);assert.equal(await history.locator('.history-exact,.history-run-id,.history-technical-toggle').count(),0);
  assert.ok(!await approve.isVisible()&&!await deny.isVisible());
  await reconnect.click();await connected();await historyCount(23);await inboxCount(1);
  await page.locator('#directory-older').press('Enter');await page.waitForFunction(text=>[...document.querySelectorAll('#directory-messages li p')].some(el=>el.textContent===text),text);
  assert.equal(await page.locator('#directory-messages li p').filter({hasText:'नमस्ते'}).textContent(),text);await changePage(next,newLast);
  const readBefore=counts(),waiting=await choose(created[0]);assert.equal(waiting.state,'waiting');assert.equal(waiting.approval.effect.intent.payload.text,text);
  assert.equal(waiting.approval.effect.intentDigest,await intentDigest(waiting.approval.effect.intent));assert.equal(await page.locator('#payload').textContent(),text);
  const effect=waiting.approval.effect;
  assert.equal(await page.locator('#technical-facts').isVisible(),false);assert.equal(await page.locator('#run-id').isVisible(),false);
  assert.deepEqual(await page.locator('#facts dt').allTextContents(),['Action','Destination','Account','Expires','Maximum charge (microUSD)','Resource']);
  assert.deepEqual(await page.locator('#facts dd').allTextContents(),[effect.intent.operation,effect.intent.destination,effect.intent.accountId,waiting.approval.expiresAt,effect.intent.maxChargeMicroUsd,effect.intent.preconditions.resourceId]);
  assert.ok(await page.locator('#facts').isVisible()&&await page.locator('#payload').isVisible());
  await page.locator('#approval-details summary').press('Enter');
  assert.ok(await page.locator('#technical-facts').isVisible());
  assert.deepEqual(await page.locator('#technical-facts dd').allTextContents(),[effect.intent.preconditions.resourceVersion,effect.intentDigest]);
  await page.locator('#run-details summary').press('Enter');assert.ok(await page.locator('#run-id').isVisible());
  assert.deepEqual(counts(),readBefore);assert.equal(ledger().length,0);await back.click();
  assert.equal(await page.locator('#technical-facts *').count(),0);assert.equal(await page.locator('#run-id').textContent(),'');
  assert.ok(!await page.locator('#approval-details').evaluate(el=>el.open)&&!await page.locator('#run-details').evaluate(el=>el.open));
  assert.equal(await selected.isVisible(),false);assert.ok(await rows.last().evaluate(el=>el===document.activeElement));
  await page.evaluate(()=>{
    const normal=window.fetch;let release;const held=new Promise(resolve=>{release=resolve;});
    window.historyReadReceived=false;window.historyReadSettled=false;window.releaseHistoryRead=release;
    window.fetch=async function(...args){
      const response=await normal.apply(this,args);
      if(new URL(response.url).pathname.includes('/fixture/history/')&&new URL(response.url).pathname.includes('/run/')){
        window.fetch=normal;window.historyReadReceived=true;await held;window.historyReadSettled=true;
      }
      return response;
    };
  });
  await rows.last().press('Enter');await page.waitForFunction(()=>window.historyReadReceived===true);await changePage(previous,newFirst);
  await page.evaluate(()=>window.releaseHistoryRead());await page.waitForFunction(()=>window.historyReadSettled===true);
  assert.equal(await selected.isVisible(),false);assert.equal(decisionRequests.length,0);assert.deepEqual(counts(),readBefore);
  await changePage(next,newLast);await choose(created[0]);await toggle.press('Enter');await approve.focus();
  const requestsBefore=historyRequests.length;
  await context.setOffline(true);await page.waitForFunction(()=>!navigator.onLine&&document.querySelector('#history .host-workspace')?.getAttribute('data-state')==='offline');
  assert.equal(await rows.count(),0);assert.equal(await history.locator('.history-exact,.history-run-id,.history-technical-toggle').count(),0);assert.equal(await selected.isVisible(),false);assert.ok(!await approve.isVisible());
  assert.equal(await page.locator('#scope-ids').textContent(),'Not connected.');assert.equal(await page.locator('#technical-facts *').count(),0);assert.equal(await page.locator('#run-id').textContent(),'');
  assert.ok(await history.evaluate(el=>el.contains(document.activeElement)));
  await context.setOffline(false);await page.waitForFunction(()=>navigator.onLine);
  assert.equal(historyRequests.length,requestsBefore);assert.equal(await rows.count(),0);
  await reconnect.click();await connected();await historyCount(23);await changePage(next,newLast);await choose(created[0]);await toggle.press('Enter');await page.getByRole('textbox',{name:'Message',exact:true}).fill('Synthetic unsent draft across directory expiry');await back.focus();
  await page.waitForFunction(()=>document.querySelector('#history .history-status')?.textContent?.startsWith('The history snapshot has expired.'),undefined,{timeout:35000});
  assert.equal(await rows.count(),0);assert.equal(await history.locator('.history-exact,.history-run-id,.history-technical-toggle').count(),0);assert.equal(await selected.isVisible(),false);
  assert.ok(await history.evaluate(el=>el.contains(document.activeElement)));
  assert.deepEqual(counts(),readBefore);assert.equal(decisionRequests.length,0);
  await refresh.click();await historyCount(23);assert.equal(await page.getByRole('textbox',{name:'Message',exact:true}).inputValue(),'Synthetic unsent draft across directory expiry');await page.getByRole('textbox',{name:'Message',exact:true}).fill('');await changePage(next,newLast);const exact=await choose(created[0]);
  const recorded=page.waitForRequest(r=>r.url().includes('/approval/')&&r.method()==='POST');
  await approve.click();const decision=await recorded;await state('queued · none');await historyCount(23);await inboxCount(0);
  assert.equal(JSON.parse(decision.postData()).decision,'approve_once');assert.equal(JSON.parse(decision.postData()).intentDigest,exact.approval.effect.intentDigest);
  assert.equal(await decision.headerValue('if-match'),'"'+exact.version+'"');assert.equal(ledger().length,0);
  assert.equal(decisionRequests.length,1);
  await host.advance('a',created[0]);const committed=ledger();assert.equal(committed.length,1);assert.equal(committed[0].text,text);
  const oldPid=host.pid;await host.close();await reconnect.click();await page.waitForFunction(()=>document.getElementById('connection')?.textContent?.startsWith('Disconnected.'));
  assert.equal(await rows.count(),0);assert.equal(await selected.isVisible(),false);
  host=await launchFixture(config,port);assert.notEqual(host.pid,oldPid);await reconnect.click();await connected();await historyCount(23);
  await state('succeeded · applied');assert.equal(await page.locator('#receipt').textContent(),'Synthetic receipt: '+committed[0].receipt);
  await changePage(next,newLast);const finished=await choose(created[0]);assert.equal(finished.state,'succeeded');assert.equal(finished.receipt,committed[0].receipt);
  assert.ok(!(await history.innerText()).includes(finished.receipt));assert.equal(await approve.isVisible(),false);
  await back.click();await changePage(previous,newFirst);
  await host.advance('a',created[1]);await reconnect.click();await connected();await historyCount(23);await inboxCount(1);
  await changePage(next,newLast);const stale=await choose(created[1]);assert.equal(stale.state,'waiting');
  const otherDecision=await host.request('a','/fixture/run/'+stale.runId+'/approval/'+stale.approval.id,{method:'POST',
    headers:{'idempotency-key':'history-refusal-fixture','if-match':'"'+stale.version+'"'},
    body:JSON.stringify({decision:'deny',intentDigest:stale.approval.effect.intentDigest})});
  assert.equal(otherDecision.status,200);assert.equal((await otherDecision.json()).state,'cancelled');const refusedBefore=counts();
  const refusal=page.waitForResponse(r=>r.request().method()==='POST'&&r.url().includes('/approval/'+stale.approval.id)&&r.status()===412);
  await approve.focus();await approve.click();await refusal;
  await page.waitForFunction(()=>document.querySelector('#history .history-selection-status')?.textContent==='Decision refused. Open the current run from history to review again.');
  assert.equal(await selected.isVisible(),false);assert.ok(!await approve.isVisible()&&!await deny.isVisible());
  assert.ok(await history.evaluate(el=>document.activeElement===el.querySelector('h2')||document.activeElement===el.querySelector('.history-refresh')));
  await historyCount(23);await inboxCount(0);
  assert.equal(decisionRequests.length,2);assert.deepEqual(counts(),refusedBefore);assert.deepEqual(ledger(),committed);
  assert.equal(await history.locator('.history-counts dt').filter({hasText:'cancelled'}).locator('..').locator('dd').textContent(),'1');
  await toggle.press('Enter');
  for(const width of [320,390,1440]){
    await page.setViewportSize({width,height:width===1440?900:844});
    for(const colorScheme of ['light','dark']){
      await page.emulateMedia({colorScheme});
      for(const scale of [100,200]){
        await page.evaluate(scale=>{document.documentElement.style.fontSize=scale+'%';},scale);
        assert.equal(await page.evaluate(()=>getComputedStyle(document.documentElement).fontSize),scale===100?'16px':'32px');
        assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
        assert.ok(await rows.first().evaluate(el=>el.getBoundingClientRect().height>=44));
        assert.ok(await history.locator('.history-list').evaluate(el=>el.scrollWidth<=el.clientWidth));
        assert.ok(await toggle.evaluate(el=>el.getBoundingClientRect().height>=44));
      }
    }
  }
  await toggle.press('Enter');
  await page.evaluate(()=>document.documentElement.style.removeProperty('font-size'));await page.emulateMedia({colorScheme:'light'});await page.setViewportSize({width:390,height:844});
  if(process.env.SCREENSHOT_DIR)await history.screenshot({path:join(process.env.SCREENSHOT_DIR,'workspace-history-mobile.png')});
  await page.setViewportSize({width:1440,height:900});if(process.env.SCREENSHOT_DIR)await page.screenshot({path:join(process.env.SCREENSHOT_DIR,'workspace-history-desktop.png'),fullPage:true});
  assert.equal(decisionRequests.length,2);assert.deepEqual(ledger(),committed);assert.deepEqual(errors,[]);assert.deepEqual(external,[]);
  const extra=createFixture(),file=join(extra.directory,'journal-a.sqlite');
  const seed=new LocalJournal(file,'fixture-workspace-a','fixture-owner-a');
  const literal='  Authorized member text <literal> नमस्ते  ';
  function addRoomMessage(thread,id,value){seed.create(thread,'directory-browser-'+id,{id,parts:[{kind:'text',text:value}],mentions:['fixture-agent-a']});}
  try{addRoomMessage('fixture-room-a','bound-message','Bound member text');addRoomMessage('fixture-room-other','other-message',literal);addRoomMessage('fixture-ungranted','ungranted-message','Never display this synthetic message');}finally{seed.close();}
  const local=createFixtureHost(extra.directory,extra.tokens,{rooms:{a:[{thread:'fixture-room-other',agent:'fixture-agent-a',label:'Other room'},{thread:'fixture-room-empty',agent:'fixture-agent-a',label:'Empty room'}]}});
  const localServer=await startFixtureServer(local),localUrl='http://127.0.0.1:'+localServer.port;
  const roomContext=await browser.newContext({viewport:{width:1440,height:900},reducedMotion:'reduce',extraHTTPHeaders:{'x-nimmee-fixture-session':extra.tokens[0]}});
  try{
    await roomContext.route('**/*',route=>{if(new URL(route.request().url()).origin===localUrl)return route.continue();external.push('Non-fixture directory request');return route.abort();});
    const roomPage=await roomContext.newPage();roomPage.setDefaultTimeout(5000);roomPage.on('pageerror',()=>errors.push('Directory page error'));
    const writes=[];roomPage.on('request',r=>{if(r.method()==='POST')writes.push(new URL(r.url()).pathname);});
    const measure=()=>{const db=new DatabaseSync(file,{readOnly:true});try{return ['run','events','command_receipt'].map(t=>db.prepare('SELECT COUNT(*) AS n FROM '+t).get().n);}finally{db.close();}};
    const before=measure();
    await roomPage.goto(localUrl);await roomPage.waitForFunction(()=>document.querySelector('#connection')?.textContent==='Connected: fixture-workspace-a');
    const button=label=>roomPage.getByRole('button',{name:label,exact:true});
    const current=button('Current room · Current'),other=button('Other room'),empty=button('Empty room');
    const messages=roomPage.locator('#directory-messages li p');
    assert.deepEqual(await messages.allTextContents(),['Bound member text']);
    await roomPage.evaluate(()=>{const real=window.fetch;let resume;const wait=new Promise(resolve=>{resume=resolve;});window.releaseRoom=resume;window.fetch=async function(...args){const r=await real.apply(this,args);if(new URL(r.url).pathname.includes('/messages')){window.fetch=real;window.heldRoom=true;await wait;window.retiredRoomSettled=true;}return r;};});
    await other.focus();await other.press('Enter');await roomPage.waitForFunction(()=>window.heldRoom);
    assert.equal(await messages.count(),0);assert.ok(!await roomPage.locator('#composer').isVisible());assert.ok(!await roomPage.locator('#bound-panels').isVisible());
    assert.ok(await roomPage.locator('#room-heading').evaluate(el=>el===document.activeElement));
    await current.press('Enter');await roomPage.waitForFunction(()=>document.querySelector('#directory-messages p')?.textContent==='Bound member text');
    await roomPage.evaluate(()=>window.releaseRoom());await roomPage.waitForFunction(()=>window.retiredRoomSettled);
    assert.deepEqual(await messages.allTextContents(),['Bound member text']);
    await other.press('Enter');await roomPage.waitForFunction(text=>document.querySelector('#directory-messages p')?.textContent===text,literal);
    assert.equal(await roomPage.locator('#directory-mode').textContent(),'Viewing · read-only');assert.ok(!await roomPage.locator('#composer').isVisible());
    await empty.press('Enter');await roomPage.waitForFunction(()=>document.querySelector('#directory-status')?.textContent==='No accepted member messages in this room.');
    assert.equal(await messages.count(),0);
    for(const width of [320,390,1440]){
      await roomPage.setViewportSize({width,height:844});
      for(const scale of [100,200]){
        await roomPage.evaluate(v=>{document.documentElement.style.fontSize=v+'%';},scale);
        assert.ok(await roomPage.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      }
    }
    await roomPage.evaluate(()=>{document.documentElement.style.fontSize='';});
    await roomPage.evaluate(()=>{const real=window.fetch;let resume;const wait=new Promise(resolve=>{resume=resolve;});window.releaseRevoked=resume;window.fetch=async function(...args){const r=await real.apply(this,args);if(new URL(r.url).pathname.includes('/messages')){window.fetch=real;window.heldRevoked=true;await wait;window.revokedSettled=true;}return r;};});
    await other.press('Enter');await roomPage.waitForFunction(()=>window.heldRevoked);
    local.revokeDirectory('a');await current.press('Enter');await roomPage.waitForFunction(()=>document.querySelector('#connection')?.textContent?.startsWith('Disconnected.'));
    await roomPage.evaluate(()=>window.releaseRevoked());await roomPage.waitForFunction(()=>window.revokedSettled);
    assert.equal(await messages.count(),0);assert.ok(!await roomPage.locator('#approve').isVisible());assert.ok(!await roomPage.getByRole('button',{name:'Send message'}).isEnabled());
    assert.deepEqual(writes,[]);assert.deepEqual(measure(),before);assert.deepEqual(errors,[]);assert.deepEqual(external,[]);
    process.stdout.write('Actual directory browser: two granted rooms and empty room, actual accepted member text, late selection and late revoked read retired, bound controls retired, responsive and no new writes passed.\n');
  }finally{await roomContext.close();await localServer.close();local.close();rmSync(extra.directory,{recursive:true,force:true});}
  const cfg=createFixture();
  const switching=await launchFixture({...cfg,roomSwitching:true}),origin=switching.url;
  const scoped=await browser.newContext({viewport:{width:1440,height:900},extraHTTPHeaders:{'x-nimmee-fixture-session':cfg.tokens[0]}});
  try{
    await scoped.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
    const tab=await scoped.newPage();tab.setDefaultTimeout(5000);
    tab.on('pageerror',()=>errors.push('Switch page error'));
    const button=name=>tab.getByRole('button',{name,exact:true});
    const field=tab.getByRole('textbox',{name:'Message',exact:true});
    const messages=tab.locator('#directory-messages li p');
    const ready=label=>tab.waitForFunction(label=>document.querySelector('#room-heading')?.textContent===label&&
      document.querySelector('#composer textarea:not(:disabled)')&&!document.querySelector('#composer').hidden,label);
    await tab.goto(origin);await ready('Home room');
    await field.fill('Keep this at home');
    await button('Studio').click();await button('Switch to Studio').click();
    await tab.waitForFunction(()=>document.querySelector('#directory-status').textContent.includes('resolve your draft'));
    await button('Home room · Current').click();await ready('Home room');
    assert.equal(await field.inputValue(),'Keep this at home');await field.fill('');
    await button('Studio').click();await button('Switch to Studio').press('Enter');await ready('Studio');
    const text='Only in Studio <literal> नमस्ते';
    const sent=tab.waitForResponse(r=>r.url()===origin+'/fixture/append'&&r.status()===202);
    await field.fill(text);await button('Send message').click();
    await tab.waitForFunction(text=>document.querySelector('#directory-messages p')?.textContent===text,text);
    assert.deepEqual(await messages.allTextContents(),[text]);
    const accepted=await (await sent).json();
    await switching.advance('a',accepted.runId);
    await tab.locator('#reconnect').click();
    const transcriptState=state=>tab.waitForFunction(state=>document.querySelector('#directory-messages small')?.textContent.startsWith('Run: '+state+' · '),state);
    await transcriptState('waiting');await button('Deny').waitFor();
    assert.equal(await tab.locator('#payload').textContent(),text);
    await button('Deny').click();
    await transcriptState('cancelled');
    assert.deepEqual(await messages.allTextContents(),[text]);
    await button('Archive').click();await tab.waitForFunction(()=>document.querySelector('#directory-status').textContent.startsWith('No accepted'));
    assert.ok(!await tab.locator('#activate-room').isVisible());assert.ok(!await field.isVisible());
    await button('Home room').click();await button('Switch to Home room').click();await ready('Home room');
    assert.equal(await messages.count(),0);
    await tab.reload();await ready('Home room');
    await button('Studio').click();await button('Switch to Studio').click();await ready('Studio');
    await transcriptState('cancelled');
    assert.deepEqual(await messages.allTextContents(),[text]);assert.deepEqual(errors,[]);
    process.stdout.write('PASS explicit room binding, draft retention, accepted transcript and decision refresh, scoped reload and read-only archive.\n');
  }finally{await scoped.close();await switching.close();}
  process.stdout.write('Actual browser host-backed synthetic workspace: 23 persisted runs, 20-row pages, immutable anchored ordering, new append excluded, changed anchored state refused, exact review, keyboard navigation, delayed reply retired, offline and freshness retirement, explicit decision, durable restart receipt, genuine stale decision refusal with visible status and focus, 12 responsive configurations passed.\n');
}finally{try{await browser?.close();}finally{await host?.close();}}
