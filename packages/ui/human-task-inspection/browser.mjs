import assert from 'node:assert/strict';
import {readFile,mkdir} from 'node:fs/promises';
import {createServer} from 'node:http';
import {stripTypeScriptTypes} from 'node:module';
import {join} from 'node:path';
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE??'playwright-core');
const html='<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Human task inspection fixture</title><link rel="stylesheet" href="/view.css"><main id="fixture"></main><script type="module" src="/fixture.js"></script></html>';
const fixture="import {mountHumanTaskInspection} from '/view.ts';\n"+"const scope={workspaceId:'fixture-workspace',actorId:'fixture-owner',membershipRevision:'1',policyRevision:'2',taskId:'fixture-task'};\n"+"const recordedAt='2026-12-30T11:00:00.000Z',dueAt='2026-12-30T10:00:00.000Z';\n"+"const task={taskId:scope.taskId,roomId:'fixture-private-room',ownerId:scope.actorId,requesterId:'fixture-requester',assigneeId:'fixture-worker',assigneeRevision:'3',label:'Synthetic <b>task</b>',dueAt,recordedAt,revision:32,generation:1,state:'blocked',reason:'waiting-input',assignmentEvidence:['fixture-private-evidence'],completionEvidence:[]};\n"+"const history=Array.from({length:32},(_,i)=>({revision:i+1,generation:1,state:i===31?'blocked':i===0?'offered':'accepted',recordedAt}));\n"+"const input={scope,inspection:{task,overdue:true},history};globalThis.fixture={scope,input,view:mountHumanTaskInspection(document.getElementById('fixture'))};";
const files=new Map([['/',{type:'text/html',body:html}],['/fixture.js',{type:'text/javascript',body:fixture}],['/view.ts',{type:'text/javascript',body:stripTypeScriptTypes(await readFile(new URL('./view.ts',import.meta.url),'utf8'))}],['/view.css',{type:'text/css',body:await readFile(new URL('./view.css',import.meta.url),'utf8')}] ]);
const server=createServer((request,response)=>{const file=request.method==='GET'&&files.get(request.url);if(!file){response.writeHead(404).end();return;}response.writeHead(200,{'Content-Type':file.type,'Cache-Control':'no-store','Content-Security-Policy':"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'none'; form-action 'none'; base-uri 'none'"});response.end(file.body);});
await new Promise((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve));
let browser;
try{
 browser=await chromium.launch({chromiumSandbox:true,executablePath:process.env.CHROMIUM_PATH,args:['--disable-dev-shm-usage','--disable-gpu']});
 const url='http://127.0.0.1:'+server.address().port+'/';
 const context=await browser.newContext({serviceWorkers:'block',viewport:{width:320,height:800}}),page=await context.newPage(),errors=[],foreign=[];
 page.on('pageerror',e=>errors.push(e.message));await page.route('**/*',route=>{if(!route.request().url().startsWith(url)||route.request().method()!=='GET'){foreign.push(route.request().url());return route.abort();}return route.continue();});
 await page.goto(url);await page.waitForFunction(()=>globalThis.fixture);
 const show=()=>page.evaluate(()=>{globalThis.current=fixture.view.select(fixture.scope);return current.show(fixture.input);});
 const status=page.getByRole('status'),history=page.getByRole('region',{name:'Recorded history'});
 for(const width of [320,390,1440]){
  await page.setViewportSize({width,height:900});await page.evaluate(()=>document.documentElement.style.fontSize='200%');assert.equal(await show(),true);await page.getByRole('heading',{name:'Synthetic <b>task</b>'}).waitFor();
  assert.equal(await page.locator('main b').count(),0);assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  assert.match(await page.locator('main').innerText(),/Waiting for input/);assert.doesNotMatch(await page.locator('main').innerText(),/fixture-private-evidence|fixture-private-room|fixture-worker/);
  await history.focus();await page.keyboard.press('PageDown');await page.waitForFunction(()=>document.activeElement.scrollTop>0);
  if(process.env.HUMAN_TASK_SCREENSHOT_DIR){await mkdir(process.env.HUMAN_TASK_SCREENSHOT_DIR,{recursive:true});await page.screenshot({path:join(process.env.HUMAN_TASK_SCREENSHOT_DIR,'human-task-'+width+'.png'),fullPage:true});}
  assert.equal(await page.evaluate(()=>current.show(fixture.input)),false);
  await page.evaluate(()=>current.unavailable());assert.equal(await page.locator('main li').count(),0);assert.match(await status.innerText(),/Unable/);assert.equal(await page.evaluate(()=>document.activeElement.textContent),'Human task inspection');
 }
 assert.deepEqual(await page.evaluate(()=>{const old=fixture.view.select(fixture.scope);const newer=fixture.view.select(fixture.scope);old.unavailable();return [old.show(fixture.input),newer.show(fixture.input)];}),[false,true]);
 for(const mode of ['foreign','bad-history','wrong-scope','assignee-history','stale-assignee','wrong-due']){
  assert.equal(await page.evaluate(mode=>{const data=structuredClone(fixture.input);if(mode==='foreign')data.inspection.task.taskId='other';if(mode==='bad-history')data.history[1].revision=1;if(mode==='wrong-scope')data.scope.policyRevision='9';if(mode==='wrong-due')data.inspection.task.dueAt='invalid';if(mode==='controls')data.inspection.task.label='bad\u202e';if(mode==='assignee-history'||mode==='stale-assignee'){data.scope.actorId='fixture-worker';data.scope.membershipRevision=mode==='stale-assignee'?'4':'3';if(mode==='stale-assignee')data.history=null;}const selection=fixture.view.select(mode==='wrong-scope'?fixture.scope:data.scope);return selection.show(data);},mode),false,mode);
  assert.equal(await page.locator('main li').count(),0);
 }
 assert.equal(await page.evaluate(()=>{const data=structuredClone(fixture.input);data.inspection.task.label='A\u200fB';return fixture.view.select(data.scope).show(data);}),true);assert.match(await page.locator('main').innerText(),/Task label unavailable for safe display/);assert.match(await page.locator('main').innerText(),/Recorded state/);assert.equal(await page.locator('main li').count(),32);
 assert.equal(await page.evaluate(()=>{const data=structuredClone(fixture.input);data.scope.actorId='fixture-worker';data.scope.membershipRevision='3';data.history=null;return fixture.view.select(data.scope).show(data);}),true);assert.match(await page.locator('main').innerText(),/No history was supplied/);assert.equal(await page.locator('main li').count(),0);
 await history.focus();
 assert.equal(await page.evaluate(()=>{const old=document.querySelector('.nhti-history');old.addEventListener('blur',()=>{const selected=fixture.view.select(fixture.scope);selected.show(fixture.input);},{once:true});fixture.view.clear();return document.querySelector('.nhti [role=status]').textContent==='Selected task ready.'&&document.querySelectorAll('.nhti li').length===32;}),true);
 await page.evaluate(()=>fixture.view.clear());assert.match(await status.innerText(),/Choose/);assert.equal(await page.evaluate(()=>localStorage.length+sessionStorage.length),0);assert.deepEqual(errors,[]);assert.deepEqual(foreign,[]);
 console.log('Human task inspection: exact scoped status, owner-only history, literal display, revocation after show, stale selection, responsive 200% and keyboard in sandboxed Chromium PASS.');
}finally{try{await browser?.close();}finally{await new Promise(resolve=>server.close(resolve));}}
