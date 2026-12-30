import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {spawnSync} from 'node:child_process';
import {chmodSync,mkdtempSync,mkdirSync,readFileSync,rmSync,statfsSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {isAbsolute,join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {randomUUID} from 'node:crypto';
import {createComputerControl} from '../computer-control/control.ts';
import {createOwnedBrowserDriver,viewport} from './driver.ts';

const modulePath=process.env.PLAYWRIGHT_MODULE,binary=process.env.CHROMIUM_PATH;
if(!modulePath||!binary||!isAbsolute(binary))throw Error('Use the independently installed locked Playwright and sandbox-capable Chromium');
const moduleUrl=modulePath.startsWith('file:')?new URL(modulePath):isAbsolute(modulePath)?pathToFileURL(modulePath):null;
if(moduleUrl?.protocol!=='file:')throw Error('Local locked Playwright module required');
const packageInfo=JSON.parse(readFileSync(new URL('./package.json',moduleUrl),'utf8'));
const browserVersion=spawnSync(binary,['--version'],{encoding:'utf8',timeout:5000});
if(packageInfo.name!=='playwright-core'||packageInfo.version!=='1.56.1'||browserVersion.status!==0||
  browserVersion.stdout.trim()!=='Chromium 141.0.7390.37')throw Error('Pinned browser runtime mismatch');
const disk=statfsSync(tmpdir(),{bigint:true});
if(disk.bavail*disk.bsize<3254779904n)throw Error('Fixture disk reserve unavailable');
const {chromium}=await import(moduleUrl.href);
const root=mkdtempSync(join(tmpdir(),'nimmee-browser-control-'));
chmodSync(root,0o700);
const folders={a:join(root,'profile-a'),b:join(root,'profile-b')};
mkdirSync(folders.a,{mode:0o700});mkdirSync(folders.b,{mode:0o700});
const external=[],errors=[],profiles=new Set(),bootIssued=new Set(),sockets=new Set(),gates=new Set();
const html=readFileSync(new URL('./fixture.html',import.meta.url),'utf8');
const assets=new Map([['/fixture.css',['text/css; charset=utf-8',readFileSync(new URL('./fixture.css',import.meta.url),'utf8')]],
  ['/fixture.js',['text/javascript; charset=utf-8',readFileSync(new URL('./fixture.js',import.meta.url),'utf8')]]]);
const security={'Cache-Control':'no-store','Content-Security-Policy':"default-src 'none'; script-src 'self'; style-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
  'X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer'};
let origin='',host='';
function bounded(promise,label,ms=7000){
  let timer;
  const timeout=new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error(label+' timed out')),ms);});
  return Promise.race([promise,timeout]).finally(()=>clearTimeout(timer));
}
function gate(){
  let entered,release;
  const started=new Promise(resolve=>{entered=resolve;}),hold=new Promise(resolve=>{release=resolve;});
  const object={started,async wait(){entered();await bounded(hold,'Owned fixture gate');},release(){release();gates.delete(object);}};
  gates.add(object);return object;
}
const server=createServer({maxHeaderSize:4096,requestTimeout:5000,headersTimeout:5000},(req,res)=>{
  if(req.method!=='GET'||req.headersDistinct.host?.length!==1||req.headersDistinct.host[0]!==host||req.rawHeaders.length>48){
    res.writeHead(403,security).end();return;
  }
  const path=req.url??'',asset=assets.get(path);
  if(asset){res.writeHead(200,{...security,'Content-Type':asset[0]}).end(asset[1]);return;}
  if(path==='/favicon.ico'){res.writeHead(204,security).end();return;}
  const match=/^\/([ab])\/(start|read|tab)(?![\s\S])/.exec(path);
  if(!match){res.writeHead(404,security).end();return;}
  const label=match[1].toUpperCase(),headers={...security,'Content-Type':'text/html; charset=utf-8'};
  if(match[2]==='start'&&!bootIssued.has(label)){
    bootIssued.add(label);headers['Set-Cookie']='fixture-profile='+label+'; Path=/; Max-Age=86400; HttpOnly; SameSite=Strict';
  }
  res.writeHead(200,headers).end(html.replaceAll('__PROFILE__',label));
});
server.maxHeadersCount=0;
server.on('connection',socket=>{sockets.add(socket);socket.once('close',()=>sockets.delete(socket));});
const denied=reason=>({ok:false,reason});
const val=result=>{assert.equal(result.ok,true,result.ok?'':'Expected success, got '+result.reason);return result.value;};
const current=p=>val(p.broker.client.inspect(p.human));
const tick=()=>new Promise(resolve=>setImmediate(resolve));
async function openProfile(id,reopen=false){
  const context=await chromium.launchPersistentContext(folders[id],{
    executablePath:binary,headless:true,chromiumSandbox:true,
    viewport,deviceScaleFactor:1,acceptDownloads:false,serviceWorkers:'block',reducedMotion:'reduce',
    args:['--disable-background-networking','--disable-component-update','--disable-dev-shm-usage','--disable-gpu','--renderer-process-limit=2',
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'],
  });
  try{
    const ownPaths=new Set(['/'+id+'/start','/'+id+'/read','/'+id+'/tab','/fixture.css','/fixture.js','/favicon.ico']);
    await context.route('**/*',route=>{
      const target=new URL(route.request().url());
      if(target.origin!==origin||!ownPaths.has(target.pathname)||target.search||target.hash){
        external.push('Unexpected fixture request');return route.abort();
      }
      return route.continue();
    });
    context.on('page',page=>page.on('pageerror',()=>errors.push('Synthetic page error')));
    const existing=context.pages();
    for(const page of existing)assert.ok(page.url()==='about:blank'||(page.url().startsWith(origin+'/'+id+'/')));
    const page=existing[0]??await context.newPage();
    page.on('pageerror',()=>errors.push('Synthetic page error'));
    for(const other of existing.slice(1))await other.close();
    const selected=origin+'/'+id+(reopen?'/read':'/start');
    await page.goto(selected,{waitUntil:'load'});await page.locator('#fixture-evidence').waitFor({state:'attached'});
    const secondary=await context.newPage();await secondary.goto(origin+'/'+id+'/tab',{waitUntil:'load'});
    assert.equal(context.pages().length,2);assert.equal(page.url(),selected);await page.bringToFront();
    const scope=Object.freeze({workspaceId:'fixture-workspace-'+id,hostId:'fixture-host',computerId:'fixture-computer-'+id,
      volume:'fixture-volume-'+randomUUID(),agentId:'fixture-agent-'+id});
    const agent='agent-'+randomUUID(),human='human-'+randomUUID(),fresh='fresh-'+randomUUID(),other='other-'+randomUUID();
    const identity=new Map([
      [agent,{role:'agent',principalId:scope.agentId,sessionId:agent,ops:new Set(['inspect','input','observe'])}],
      [human,{role:'human',principalId:'fixture-owner-'+id,sessionId:human,ops:new Set(['inspect','take','release','input'])}],
      [fresh,{role:'human',principalId:'fixture-owner-'+id,sessionId:fresh,ops:new Set(['inspect','take','release','input'])}],
      [other,{role:'human',principalId:'other-owner-'+id,sessionId:other,ops:new Set(['inspect','take','release','input'])}],
    ]);
    const revoked=new Set();let proof=scope,clock=1000,expires=10000,inputGate,frameGate,lose=false,closed=false,closing;
    const owned=createOwnedBrowserDriver(page,selected,scope.volume,{
      async beforeInputAck(){
        if(inputGate){const held=inputGate;inputGate=undefined;await held.wait();}
        if(lose){lose=false;throw Error('Synthetic lost acknowledgement');}
      },
      async beforeFrameReturn(){if(frameGate){const held=frameGate;frameGate=undefined;await held.wait();}},
    });
    const broker=createComputerControl({computer:scope,driver:owned.driver,timeoutMs:9000,now:()=>clock,
      verify(credential,computer,operation){
        const actor=identity.get(credential);
        if(!actor||revoked.has(credential)||!actor.ops.has(operation)||Object.keys(scope).some(k=>scope[k]!==computer[k]))return null;
        return {role:actor.role,principalId:actor.principalId,sessionId:actor.sessionId,computer:proof,operation,expiresAtMs:expires};
      }});
    let terminalDrain;
    function fence(){
      if(terminalDrain===undefined){
        terminalDrain=owned.waitForDrainAfter(owned.drainCount);
        broker.lifecycle.close();
      }
      return terminalDrain;
    }
    page.on('close',fence);
    page.on('crash',fence);
    page.on('framenavigated',frame=>{if(frame===page.mainFrame())fence();});
    const profile={context,scope,broker,owned,agent,human,fresh,other,revoked,
      setProof(value){proof=value;},expire(){clock=expires;},renew(){expires=clock+10000;},
      holdInput(){assert.equal(inputGate,undefined);return inputGate=gate();},holdFrame(){assert.equal(frameGate,undefined);return frameGate=gate();},
      loseNextInputAck(){lose=true;},
      async center(selector){const box=await page.locator(selector).boundingBox();assert.ok(box);return {x:Math.round(box.x+box.width/2),y:Math.round(box.y+box.height/2)};},
      async evidence(){return JSON.parse(await page.locator('#fixture-evidence').textContent());},
      async value(){return page.locator('#entry').inputValue();},
      async scrollGeometry(){return page.evaluate(()=>{const node=document.getElementById('scroll');return {horizontal:node.scrollWidth-node.clientWidth,vertical:node.scrollHeight-node.clientHeight};});},
      async stored(){return page.evaluate(()=>localStorage.getItem('fixture-note'));},
      async cookies(){return (await context.cookies(origin)).filter(c=>c.name==='fixture-profile').map(c=>c.value);},
      tabs(){return context.pages().map(p=>p.url()).sort();},
      closeSelectedPageForTest(){return page.close();},
      navigateSelectedAwayForTest(){return page.goto(origin+'/'+id+'/tab',{waitUntil:'load'});},
      get physicallyClosed(){return closed;},
      close(){
        if(!closing){
          const drain=fence();
          closing=(async()=>{
            try{await bounded(drain,'Owned browser drain',11000);await bounded(owned.waitIdle(),'Owned browser idle');}
            finally{if(!closed)await context.close();}
          })();
        }
        return closing;
      },
    };
    context.on('close',()=>{closed=true;fence();});
    profiles.add(profile);return profile;
  }catch(error){await context.close();throw error;}
}
const clickAt=p=>({kind:'click',button:'primary',...p});
async function click(p,who,selector,ticket=current(p).ticket){return val(await p.broker.client.input(who,ticket,clickAt(await p.center(selector))));}
async function text(p,who,value,ticket=current(p).ticket){return val(await p.broker.client.input(who,ticket,{kind:'text',text:value}));}
async function frame(p,ticket=current(p).ticket){
  const data=val(await p.broker.client.observe(p.agent,ticket));const bytes=Buffer.from(data);
  assert.equal(bytes.subarray(0,8).toString('hex'),'89504e470d0a1a0a');
  assert.equal(bytes.readUInt32BE(16),viewport.width);assert.equal(bytes.readUInt32BE(20),viewport.height);
  return data;
}
try{
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',()=>{server.off('error',reject);resolve();});});
  const address=server.address();assert.ok(address&&typeof address==='object');host='127.0.0.1:'+address.port;origin='http://'+host;
  let a=await openProfile('a'),b=await openProfile('b');
  const firstA=current(a).ticket,firstB=current(b).ticket;
  assert.deepEqual(await a.cookies(),['A']);assert.deepEqual(await b.cookies(),['B']);
  assert.equal(await a.stored(),null);assert.equal(await b.stored(),null);
  assert.deepEqual(a.tabs(),[origin+'/a/start',origin+'/a/tab']);assert.deepEqual(b.tabs(),[origin+'/b/start',origin+'/b/tab']);
  await click(a,a.agent,'#entry');
  val(await a.broker.client.input(a.agent,firstA,{kind:'key',code:'KeyA',modifiers:['Shift']}));
  assert.equal(await a.value(),'A');
  await text(a,a.agent,' synthetic नमस्ते 😀');
  const noteA='A synthetic नमस्ते 😀';
  assert.equal(await a.value(),noteA);await click(a,a.agent,'#save');assert.equal(await a.stored(),noteA);
  assert.equal(await b.stored(),null);assert.equal(await b.value(),'');
  await click(b,b.agent,'#entry');await text(b,b.agent,'Independent profile B');await click(b,b.agent,'#save');
  assert.equal(await b.stored(),'Independent profile B');assert.equal(await a.stored(),noteA);
  const drag=await a.center('#drag'),beforeDrag=await a.evidence();
  val(await a.broker.client.input(a.agent,firstA,{kind:'drag',button:'primary',x:drag.x-30,y:drag.y-15,toX:drag.x+30,toY:drag.y+15}));
  const afterDrag=await a.evidence();assert.ok(afterDrag.dragMoves>beforeDrag.dragMoves);assert.deepEqual(afterDrag.pointer,{x:drag.x+30,y:drag.y+15,button:0});
  const scroll=await a.center('#scroll');
  val(await a.broker.client.input(a.agent,firstA,{kind:'scroll',x:scroll.x,y:scroll.y,dx:80,dy:100}));
  const afterScroll=await a.evidence();assert.deepEqual(afterScroll.lastWheel,{dx:80,dy:100});
  assert.ok(afterScroll.scrollEnds>0&&(afterScroll.scrollX>0||afterScroll.scrollY>0));
  const bScroll=await b.center('#scroll'),geometry=await b.scrollGeometry();
  assert.ok(geometry.horizontal>100&&geometry.vertical>120);
  val(await b.broker.client.input(b.agent,firstB,{kind:'scroll',x:bScroll.x,y:bScroll.y,dx:100,dy:0}));
  const horizontal=await b.evidence();assert.equal(horizontal.scrollY,0);assert.ok(horizontal.scrollX>0&&horizontal.scrollEnds>0);
  val(await b.broker.client.input(b.agent,firstB,{kind:'scroll',x:bScroll.x,y:bScroll.y,dx:0,dy:120}));
  assert.ok((await b.evidence()).scrollY>0);
  const screenshot=await frame(a,firstA);
  if(process.env.SCREENSHOT_DIR)writeFileSync(join(process.env.SCREENSHOT_DIR,'browser-control-profile-a.png'),screenshot);
  screenshot[0]=0;await frame(a,firstA);await frame(b,firstB);
  const steps=a.owned.steps();
  assert.deepEqual(await a.broker.client.input(b.agent,firstA,clickAt(drag)),denied('denied'));
  assert.deepEqual(await a.broker.client.input(a.agent,firstB,clickAt(drag)),denied('stale'));
  a.setProof(b.scope);assert.deepEqual(await a.broker.client.observe(a.agent,firstA),denied('denied'));a.setProof(a.scope);
  a.expire();assert.deepEqual(await a.broker.client.input(a.agent,firstA,clickAt(drag)),denied('denied'));a.renew();
  assert.deepEqual(await a.broker.client.input(a.agent,firstA,{...clickAt(drag),extra:'synthetic'}),denied('invalid_input'));
  assert.deepEqual(a.owned.steps(),steps);

  const heldInput=a.holdInput(),heldFrame=a.holdFrame(),beforeHeld=await a.evidence();
  const admitted=a.broker.client.input(a.agent,firstA,clickAt(await a.center('#save')));
  await bounded(heldInput.started,'Real input witness');
  const capture=a.broker.client.observe(a.agent,firstA);
  await bounded(heldFrame.started,'Real frame captured');
  const drainCount=a.owned.drainCount,fenceSteps=a.owned.steps().length,take=a.broker.client.take(a.human,firstA);
  const draining=current(a);assert.equal(draining.phase,'draining');assert.equal(draining.ticket.generation,firstA.generation+1n);
  assert.deepEqual(await a.broker.client.input(a.agent,firstA,clickAt(drag)),denied('stale'));
  assert.deepEqual(await a.broker.client.input(a.human,draining.ticket,clickAt(drag)),denied('unavailable'));
  assert.deepEqual(await a.broker.client.observe(a.agent,draining.ticket),denied('unavailable'));
  assert.equal(a.owned.drainCount,drainCount);await tick();
  assert.deepEqual(a.owned.steps().slice(fenceSteps),['suspend','stop']);
  heldInput.release();val(await admitted);
  assert.equal(current(a).phase,'draining');assert.equal((await a.evidence()).pointerUps,beforeHeld.pointerUps+1);
  heldFrame.release();assert.deepEqual(await capture,denied('stale'));
  const shared=val(await take).ticket;assert.equal(current(a).phase,'human');assert.equal(a.owned.drainCount,drainCount+1);assert.deepEqual(a.owned.steps().slice(fenceSteps),['suspend','stop','drain']);
  assert.deepEqual(await a.broker.client.observe(a.agent,shared),denied('unavailable'));
  assert.deepEqual(await a.broker.client.input(a.other,shared,clickAt(drag)),denied('unavailable'));
  assert.deepEqual(await a.broker.client.input(a.fresh,shared,clickAt(drag)),denied('unavailable'));
  await click(a,a.human,'#entry',shared);
  const disconnectedDrain=a.owned.drainCount;
  assert.equal(a.broker.lifecycle.humanDisconnected(a.other,shared),false);
  assert.equal(a.broker.lifecycle.humanDisconnected(a.human,shared),true);
  assert.equal(current(a).phase,'locked');
  assert.deepEqual(await a.broker.client.input(a.agent,current(a).ticket,clickAt(drag)),denied('unavailable'));
  await bounded(a.owned.waitForDrainAfter(disconnectedDrain),'Disconnect drain');await tick();
  a.revoked.add(a.human);
  const locked=val(a.broker.client.inspect(a.fresh)).ticket;
  assert.deepEqual(await a.broker.client.release(a.human,locked),denied('denied'));
  assert.deepEqual(await a.broker.client.release(a.other,locked),denied('denied'));
  let released=val(await a.broker.client.release(a.fresh,locked)).ticket;
  a.revoked.delete(a.human);assert.equal(current(a).phase,'agent');assert.ok(released.generation>shared.generation);
  await frame(a,released);await frame(b,firstB);

  const revokedFrame=a.holdFrame(),revokedCapture=a.broker.client.observe(a.agent,released);
  await bounded(revokedFrame.started,'Revoked frame captured');a.revoked.add(a.agent);revokedFrame.release();
  assert.deepEqual(await revokedCapture,denied('denied'));a.revoked.delete(a.agent);
  const lifecycleFrame=a.holdFrame(),lifecycleCapture=a.broker.client.observe(a.agent,released);
  await bounded(lifecycleFrame.started,'Lifecycle revoke frame captured');
  const revokeDrain=a.owned.drainCount;
  a.broker.lifecycle.revoke();assert.equal(current(a).phase,'locked');
  assert.deepEqual(await a.broker.client.observe(a.agent,current(a).ticket),denied('unavailable'));
  lifecycleFrame.release();assert.deepEqual(await lifecycleCapture,denied('stale'));
  await bounded(a.owned.waitForDrainAfter(revokeDrain),'Lifecycle revoke drain');await tick();
  const review=val(await a.broker.client.take(a.human,current(a).ticket)).ticket;
  released=val(await a.broker.client.release(a.human,review)).ticket;assert.equal(current(a).phase,'agent');
  const closingFrame=a.holdFrame(),closingCapture=a.broker.client.observe(a.agent,released);
  await bounded(closingFrame.started,'Closing frame captured');
  const previousAgent=a.agent,previousTicket=released;
  await a.closeSelectedPageForTest();
  await frame(b,firstB);
  closingFrame.release();
  const pageClosedCapture=await closingCapture;
  assert.equal(pageClosedCapture.ok,false,'A closed selected page must not release its held real PNG');
  assert.deepEqual(pageClosedCapture,denied('stale'));
  assert.equal(current(a).phase,'closed');
  assert.deepEqual(await a.broker.client.input(a.agent,previousTicket,clickAt(drag)),denied('stale'));
  await bounded(a.close(),'Physical profile close');
  assert.equal(await b.stored(),'Independent profile B');assert.deepEqual(await b.cookies(),['B']);

  a=await openProfile('a',true);
  const reopened=current(a).ticket;
  assert.equal(reopened.generation,0n);assert.notEqual(reopened.volume,previousTicket.volume);
  assert.deepEqual(await a.broker.client.input(previousAgent,reopened,clickAt(drag)),denied('denied'));
  assert.deepEqual(await a.broker.client.observe(a.agent,previousTicket),denied('stale'));
  assert.deepEqual(await a.cookies(),['A']);assert.equal(await a.stored(),noteA);assert.equal(await a.value(),noteA);
  assert.deepEqual(a.tabs(),[origin+'/a/read',origin+'/a/tab']);
  assert.deepEqual(b.tabs(),[origin+'/b/start',origin+'/b/tab']);assert.deepEqual([...bootIssued].sort(),['A','B']);
  await frame(a,reopened);await frame(b,firstB);
  const navigationFrame=b.holdFrame(),navigationCapture=b.broker.client.observe(b.agent,firstB);
  await bounded(navigationFrame.started,'Navigation frame captured');
  await b.navigateSelectedAwayForTest();
  assert.equal(current(b).phase,'closed');await frame(a,reopened);
  navigationFrame.release();assert.deepEqual(await navigationCapture,denied('stale'));await bounded(b.close(),'Navigated profile close');
  b=await openProfile('b',true);
  const reopenedB=current(b).ticket;
  assert.notEqual(reopenedB.volume,firstB.volume);assert.equal(await b.stored(),'Independent profile B');
  assert.deepEqual(await b.cookies(),['B']);await frame(b,reopenedB);
  const disconnectedFrame=b.holdFrame(),disconnectedCapture=b.broker.client.observe(b.agent,reopenedB);
  await bounded(disconnectedFrame.started,'Unexpected context-close frame captured');
  await b.context.close();
  assert.equal(current(b).phase,'closed');assert.deepEqual(await b.broker.client.observe(b.agent,reopenedB),denied('stale'));
  const disconnectedClose=b.close();let cleanupSettled=false;
  void disconnectedClose.then(()=>{cleanupSettled=true;},()=>{cleanupSettled=true;});
  await tick();assert.equal(cleanupSettled,false,'Explicit cleanup must wait for held driver work after external context loss');
  assert.equal(b.close(),disconnectedClose);
  await frame(a,reopened);
  disconnectedFrame.release();assert.deepEqual(await disconnectedCapture,denied('stale'));
  await bounded(disconnectedClose,'Unexpected context-close drain');assert.equal(cleanupSettled,true);
  const uncertainStart=await a.evidence(),uncertainDrain=a.owned.drainCount;
  a.loseNextInputAck();
  assert.deepEqual(await a.broker.client.input(a.agent,reopened,clickAt(await a.center('#save'))),denied('input_unknown'));
  assert.equal(current(a).phase,'locked');
  assert.equal((await a.evidence()).pointerUps,uncertainStart.pointerUps+1);
  assert.deepEqual(await a.broker.client.input(a.agent,reopened,clickAt(drag)),denied('stale'));
  assert.deepEqual(await a.broker.client.input(a.agent,current(a).ticket,clickAt(drag)),denied('unavailable'));
  await bounded(a.owned.waitForDrainAfter(uncertainDrain),'Unknown input drain');await tick();
  assert.equal((await a.evidence()).pointerUps,uncertainStart.pointerUps+1);
  await bounded(a.close(),'Final owned profile close');
  assert.deepEqual(external,[]);assert.deepEqual(errors,[]);
  process.stdout.write('Actual sandboxed Chromium: two private persistent profiles, five broker input kinds and PNG, held action/frame takeover, stale/unauthorized/expired/late frames, fresh release, close/reopen independent storage, lost acknowledgement no retry. Zero non-fixture page requests.\n');
}finally{
  for(const pending of gates)pending.release();
  try{
    for(const p of profiles){
      try{await bounded(p.close(),'Fixture cleanup',13000);}catch{if(!p.physicallyClosed)await p.context.close().catch(()=>{});}
    }
  }finally{
    await new Promise((resolve,reject)=>{server.close(error=>error&&error.code!=='ERR_SERVER_NOT_RUNNING'?reject(error):resolve());for(const socket of sockets)socket.destroy();});
    rmSync(root,{recursive:true,force:true});
  }
}
