import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {createHash} from "node:crypto";
import {createReadStream,existsSync,statfsSync,readFileSync} from "node:fs";
import {availableParallelism,loadavg} from "node:os";
import {join} from "node:path";
import {startPreview} from "./preview.mjs";
const executable=process.env.CHROMIUM_PATH,profile=process.env.PROFILE_DIR,screenshotDir=process.env.SCREENSHOT_DIR;
assert.ok(executable&&profile&&screenshotDir,"Use an authorized existing Chromium and a new disposable profile/evidence directory");
assert.ok(!existsSync(profile));
const hash=createHash("sha256");for await(const b of createReadStream(executable))hash.update(b);
assert.equal(hash.digest("hex"),process.env.CHROMIUM_SHA256);
import {waitForCapacity} from '../../../tools/journal-browser/resource-gate.mjs';
function gate(label,initial=false){
 return waitForCapacity(label,()=>{
 const f=statfsSync(screenshotDir),free=f.bavail*f.bsize,
   mem=Number(readFileSync("/proc/meminfo","utf8").match(/^MemAvailable:\s+(\d+)\s+kB/m)?.[1])*1024,load=loadavg()[0],cores=availableParallelism();
 console.log(JSON.stringify({label,free,mem,load,cores}));
 return free>=3*1024**3+(initial?48*1024**2:0)&&mem>=3.5*1024**3&&load<=Math.max(2,cores*.65);
 });
}
await gate("before-launch",true);
const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE??"playwright");
let preview,context;
try{
 preview=await startPreview();
 context=await chromium.launchPersistentContext(profile,{
  executablePath:executable,headless:true,chromiumSandbox:true,timeout:15000,
  viewport:{width:1440,height:900},deviceScaleFactor:1,reducedMotion:"reduce",
  args:["--disable-background-networking","--disable-component-update","--disable-sync","--metrics-recording-only","--disable-breakpad","--disable-dev-shm-usage","--disable-gpu","--disk-cache-size=1048576"]
 });
 const external=[],errors=[];
 await context.route("**/*",route=>{
  if(route.request().url().startsWith(preview.url))return route.continue();
  external.push("Non-preview request");return route.abort();
 });
 const page=context.pages()[0]??await context.newPage();page.setDefaultTimeout(5000);page.on("pageerror",e=>errors.push(e.message));
 await page.goto(preview.url);
 const separator=page.getByRole("separator",{name:"Resize sidebar"}),toggle=page.locator("#toggle"),
   nav=page.locator("#navigation"),status=page.locator("#status"),writes=()=>page.locator("#writes").textContent();
 const width=async(w)=>{
  await page.waitForFunction(value=>document.querySelector('[role="separator"]')?.getAttribute("aria-valuenow")===String(value),w);
  assert.ok(Math.abs((await nav.boundingBox()).width-w)<1,"Sidebar actual box width differs");
 };
 async function beginDrag(){
  const rect=await separator.boundingBox();assert.ok(rect);
  const x=rect.x+rect.width/2,y=rect.y+Math.min(100,rect.height/2);
  await page.mouse.move(x,y);await page.mouse.down();return {x,y};
 }
 await width(280);assert.equal(await writes(),"0");assert.equal(await toggle.getAttribute("aria-expanded"),"true");
 await separator.focus();await separator.press("ArrowRight");await width(296);assert.equal(await writes(),"1");
 assert.ok(await separator.evaluate(el=>el===document.activeElement));
 await separator.press("Home");await width(220);assert.equal(await writes(),"2");
 await separator.press("ArrowLeft");assert.equal(await writes(),"2");
 await separator.press("ArrowRight");await width(236);assert.equal(await writes(),"3");
 let p=await beginDrag();await page.mouse.move(p.x+64,p.y,{steps:4});await width(300);
 assert.equal(await writes(),"3");assert.match(await status.textContent(),/Not saved yet/);
 await page.mouse.up();await width(300);assert.equal(await writes(),"4");
 p=await beginDrag();await page.mouse.move(p.x+48,p.y,{steps:3});await width(348);
 await page.keyboard.press("Escape");await width(300);await page.mouse.up();assert.equal(await writes(),"4");
 assert.match(await status.textContent(),/canceled/);
 await separator.evaluate(el=>el.addEventListener("pointerdown",e=>{el.dataset.testPointer=String(e.pointerId)},{once:true}));
 p=await beginDrag();await page.mouse.move(p.x+36,p.y,{steps:3});await width(336);
 await separator.evaluate(el=>el.dispatchEvent(new PointerEvent("pointercancel",{pointerId:Number(el.dataset.testPointer),bubbles:true})));
 await page.mouse.up();await width(300);assert.equal(await writes(),"4");
 await toggle.click();assert.ok(!(await nav.isVisible()));assert.equal(await toggle.getAttribute("aria-expanded"),"false");assert.equal(await writes(),"5");
 await page.reload();await toggle.waitFor();assert.equal(await toggle.textContent(),"Show sidebar");assert.ok(!(await nav.isVisible()));
 await toggle.click();await width(300);assert.equal(await writes(),"1");
 await page.getByRole("button",{name:"Switch workspace"}).click();await width(280);
 await separator.press("ArrowRight");await width(296);
 await page.getByRole("button",{name:"Switch workspace"}).click();await width(300);
 await page.getByRole("button",{name:"Switch device"}).click();await width(280);
 await page.getByRole("button",{name:"Switch device"}).click();await width(300);
 await separator.press("End");await width(480);
 const beforeResponsive=await writes();
 await page.setViewportSize({width:768,height:900});await width(392);
 await separator.press("End");assert.equal(await writes(),beforeResponsive);
 await page.setViewportSize({width:390,height:844});
 await page.waitForFunction(()=>document.querySelector("#layout").dataset.layoutMode==="compact");
 assert.ok(!(await separator.isVisible())&&!(await nav.isVisible()));
 await toggle.click();await nav.waitFor();assert.ok(Math.abs((await nav.boundingBox()).width-358)<1);
 assert.equal(await writes(),beforeResponsive);
 assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
 await gate("before-mobile-evidence");
 await page.screenshot({path:join(screenshotDir,"mobile-390.png")});
 await toggle.click();assert.ok(!(await nav.isVisible()));
 await page.setViewportSize({width:1440,height:900});await width(480);assert.equal(await writes(),beforeResponsive);
 await page.getByRole("button",{name:"Refuse next save"}).click();await separator.press("ArrowLeft");await width(480);
 assert.match(await status.textContent(),/not saved/);assert.equal(await writes(),beforeResponsive);
 p=await beginDrag();await page.mouse.move(p.x-40,p.y,{steps:3});await width(440);
 await page.evaluate(()=>document.querySelector("#revocation").click());assert.ok(!(await nav.isVisible()));assert.ok(await toggle.isDisabled());
 await page.mouse.up();assert.equal(await writes(),beforeResponsive);assert.match(await status.textContent(),/unavailable/);
 await page.getByRole("button",{name:"Authorize fixture scope"}).click();await width(480);
 const other=await context.newPage();other.on("pageerror",e=>errors.push(e.message));await other.goto(preview.url);await page.bringToFront();
 p=await beginDrag();await page.mouse.move(p.x-48,p.y,{steps:3});await width(432);
 await other.evaluate(()=>{
  const k='nimmee.sidebar-layout.v1:'+JSON.stringify(["fixture-viewer","fixture-a","fixture-device"]);
  const old=JSON.parse(localStorage.getItem(k));localStorage.setItem(k,JSON.stringify({schema:1,revision:old.revision+1,width:345,hidden:false}));
 });
 await width(345);await page.mouse.up();assert.equal(await writes(),beforeResponsive);
 await other.close();
 await page.getByRole("button",{name:"Switch workspace"}).click();await width(296);
 await page.getByRole("button",{name:"Switch device"}).click();await width(280);
 async function checkContentWidth(){
  const layout=await page.locator("#layout").boundingBox(),content=await page.locator("#content").boundingBox();
  assert.ok(layout&&content&&content.width>layout.width/2,"Main content must keep the flexible column");
 }
 await page.getByRole("button",{name:"Seed corrupt fixture preference"}).click();
 await checkContentWidth();
 assert.ok(!(await toggle.isDisabled())&&await nav.isVisible()&&!(await separator.isVisible()));
 assert.match(await status.textContent(),/Temporary default layout.*not been overwritten/);
 const beforeFallback=await writes();assert.ok(Math.abs((await nav.boundingBox()).width-280)<1);
 await toggle.click();assert.ok(!(await nav.isVisible()));await toggle.click();assert.ok(await nav.isVisible());
 assert.equal(await writes(),beforeFallback);
 assert.equal(await page.evaluate(()=>localStorage.getItem('nimmee.sidebar-layout.v1:'+JSON.stringify(["fixture-viewer","fixture-b","fixture-other"]))),"invalid fixture record");
 await page.getByRole("button",{name:"Toggle fixture storage availability"}).click();
 await checkContentWidth();
 assert.match(await status.textContent(),/storage is unavailable.*Temporary default/);assert.ok(await nav.isVisible()&&!(await separator.isVisible()));
 await toggle.click();assert.ok(!(await nav.isVisible()));await page.getByRole("button",{name:"Toggle fixture storage availability"}).click();
 assert.match(await status.textContent(),/invalid.*Temporary default/);assert.ok(await nav.isVisible());assert.equal(await writes(),beforeFallback);
 await page.getByRole("button",{name:"Switch device"}).click();await width(296);
 await page.getByRole("button",{name:"Switch workspace"}).click();await width(345);
 for(const w of [320,390,768,1440]){
  await page.setViewportSize({width:w,height:844});
  await page.waitForFunction(small=>document.querySelector("#layout").dataset.layoutMode===(small?"compact":"desktop"),w<768);
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
 }
 await width(345);await page.emulateMedia({colorScheme:"dark"});
 assert.equal(await page.evaluate(()=>getComputedStyle(document.documentElement).getPropertyValue("--canvas").trim()),"#141b1c");
 await gate("before-desktop-evidence");
 await page.screenshot({path:join(screenshotDir,"desktop-dark-1440.png")});
 const headers=await fetch(preview.url);
 assert.match(headers.headers.get("content-security-policy")??"",/connect-src 'none'/);
 assert.equal((await fetch(new URL("/README.md",preview.url))).status,404);assert.equal((await fetch(preview.url,{method:"POST"})).status,404);
 assert.deepEqual(external,[]);assert.deepEqual(errors,[]);
 console.log("Actual Chromium: localStorage reload, exact scoped preference, keyboard, native pointer capture/commit, Escape and pointercancel, responsive clamp, real cross-tab storage event, denied and failed save, corrupt/unavailable temporary fallback without overwrite, four widths and dark theme passed.");
}finally{try{await context?.close()}finally{await preview?.close()}}
