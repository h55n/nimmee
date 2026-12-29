import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {fileURLToPath} from "node:url";
import {setTimeout as sleep} from "node:timers/promises";
const port=Number(process.env.TRANSCRIPT_FOCUS_PORT??4192);
assert.ok(Number.isInteger(port)&&port>=1024&&port<=65535);
const base="http://127.0.0.1:"+port;
const playwright=await import(process.env.PLAYWRIGHT_MODULE??"playwright");
const server=spawn(process.execPath,[fileURLToPath(new URL("../server.mjs",import.meta.url))],{env:{...process.env,PORT:String(port)},stdio:["ignore","pipe","pipe"]});
let browser;
const errors=[],external=[],draftText="Unsent synthetic reading draft",observed={};
async function read(page){
  return page.getByRole("region",{name:"Conversation history",exact:true}).evaluate(node=>({
    focused:document.activeElement===node,activeTag:document.activeElement?.tagName??null,
    activeId:document.activeElement?.id??null,top:node.scrollTop,max:node.scrollHeight-node.clientHeight,
    height:node.clientHeight,pageScroll:window.scrollY,
    heading:document.querySelector("#room-heading")?.textContent??null,
    draft:document.querySelector("#composer")?.value??null,visible:node.getClientRects().length>0,
  }));
}
async function takeReadingFocus(page){
  const field=page.getByRole("textbox",{name:"Preview message"});await field.focus();let seen=await read(page);
  for(let step=0;step<12&&!seen.focused;step++){await page.keyboard.press("Shift+Tab");seen=await read(page);}
  assert.equal(seen.focused,true,JSON.stringify(seen));
  assert.ok(seen.visible&&seen.height>0&&seen.max>=64,JSON.stringify(seen));return seen;
}
async function seed(page,marker){
  await page.getByRole("region",{name:"Conversation history",exact:true}).evaluate((node,marker)=>{
    node.dataset.beforeReplacement=marker;node.scrollTop=Math.min(80,Math.floor((node.scrollHeight-node.clientHeight)/3));
  },marker);
  const seen=await read(page);
  assert.ok(seen.focused&&seen.top>0&&seen.max-seen.top>=32,JSON.stringify(seen));return seen;
}
async function nativeScroll(page){
  const before=await read(page),samples=[];await page.keyboard.press("PageDown");
  for(let frame=0;frame<12;frame++){await sleep(50);samples.push(await read(page));}
  return {before,after:samples.at(-1),largest:Math.max(...samples.map(sample=>sample.top))};
}
try{
  await new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error("Preview server start deadline")),5000);
    server.stdout.on("data",chunk=>{if(String(chunk).includes(base)){clearTimeout(timer);resolve();}});
    server.once("error",error=>{clearTimeout(timer);reject(error);});
    server.once("exit",code=>{clearTimeout(timer);reject(Error("Preview server exited: "+code));});
  });
  browser=await playwright.chromium.launch({executablePath:process.env.CHROMIUM_PATH??undefined,headless:true,chromiumSandbox:true,args:["--disable-dev-shm-usage","--disable-gpu","--renderer-process-limit=2"]});
  const context=await browser.newContext({viewport:{width:390,height:700},colorScheme:"light",reducedMotion:"reduce"});
  await context.route("**/*",route=>{if(route.request().url().startsWith(base+"/"))return route.continue();external.push("Non-fixture request");return route.abort();});
  const page=await context.newPage();page.setDefaultTimeout(3500);page.on("pageerror",error=>errors.push(error.message));
  const anchor=new Date("2026-12-27T12:00:05.000Z");
  const expiryOffset=Date.parse("2027-01-01T12:00:00.000Z")-Date.parse("2026-12-27T12:00:00.000Z");
  await page.clock.install({time:new Date(anchor.getTime()-1000)});await page.clock.pauseAt(anchor);await page.goto(base);
  await page.getByRole("button",{name:/On this computer/}).focus();await page.keyboard.press("Enter");
  await page.getByRole("button",{name:"Open workspace preview"}).focus();await page.keyboard.press("Enter");
  await page.getByRole("heading",{name:"Studio planning"}).waitFor();
  const draft=page.getByRole("textbox",{name:"Preview message"}),approve=page.getByRole("button",{name:"Approve once"});
  assert.ok(await approve.isEnabled());await draft.fill(draftText);await takeReadingFocus(page);
  observed.expiryBefore=await seed(page,"expiry");
  await page.clock.fastForward(expiryOffset-1);assert.ok(await approve.isEnabled());await page.clock.runFor(1);assert.ok(await approve.isDisabled());
  assert.ok(await page.getByText("This preview request expired. No decision can be submitted.",{exact:true}).isVisible());
  assert.equal(await page.locator('.transcript[data-before-replacement="expiry"]').count(),0);observed.expiryAfter=await read(page);
  await page.clock.resume();observed.expiryKeyboard=await nativeScroll(page);await takeReadingFocus(page);observed.resizeBefore=await seed(page,"resize");
  await page.setViewportSize({width:1440,height:540});
  await page.waitForFunction(()=>document.querySelector(".transcript")?.dataset.beforeReplacement!=="resize");
  observed.resizeAfter=await read(page);observed.resizeKeyboard=await nativeScroll(page);
  await page.getByRole("button",{name:/Atlas Personal assistant/}).focus();await page.keyboard.press("Enter");await page.getByRole("heading",{name:"Atlas",exact:true}).waitFor();
  observed.otherRoom=await read(page);assert.ok(await page.getByRole("heading",{name:"Atlas",exact:true}).evaluate(node=>document.activeElement===node));
  await page.getByRole("button",{name:/Studio planning/}).focus();await page.keyboard.press("Enter");await page.getByRole("heading",{name:"Studio planning",exact:true}).waitFor();
  observed.returned=await read(page);assert.ok(await page.getByRole("heading",{name:"Studio planning",exact:true}).evaluate(node=>document.activeElement===node));
  process.stdout.write(JSON.stringify(observed)+"\n");
  for(const phase of ["expiry","resize"]){
    const before=observed[phase+"Before"],after=observed[phase+"After"],keyboard=observed[phase+"Keyboard"];
    assert.ok(after.visible&&after.height>0&&after.max-after.top>=32,JSON.stringify(after));assert.equal(after.top,Math.min(before.top,after.max),JSON.stringify(after));
    assert.equal(after.focused,true,phase+" lost native conversation history focus: "+JSON.stringify(after));assert.equal(keyboard.before.focused,true);
    assert.ok(keyboard.largest>keyboard.before.top,phase+" did not respond to native PageDown: "+JSON.stringify(keyboard));assert.equal(keyboard.after.focused,true);
    assert.equal(keyboard.after.pageScroll,keyboard.before.pageScroll);assert.equal(after.heading,"Studio planning");assert.equal(after.draft,draftText);
  }
  assert.equal(observed.otherRoom.focused,false);assert.equal(observed.otherRoom.heading,"Atlas");assert.equal(observed.otherRoom.draft,"");
  assert.equal(observed.returned.focused,false);assert.equal(observed.returned.draft,draftText);
  assert.equal(await page.getByText("Approved in preview",{exact:true}).count(),0);assert.equal(await page.getByText("Denied in preview",{exact:true}).count(),0);
  assert.deepEqual(external,[]);assert.deepEqual(errors,[]);
  process.stdout.write("Actual Chromium: native transcript focus and PageDown survive expiry and responsive replacement; room switch retains correct heading and unsent draft.\n");
}finally{try{await browser?.close();}finally{if(server.exitCode===null&&server.signalCode===null)server.kill("SIGTERM");}}
