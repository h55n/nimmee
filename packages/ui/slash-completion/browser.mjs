import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {createHash} from "node:crypto";
import {createReadStream,existsSync,statfsSync,readFileSync} from "node:fs";
import {availableParallelism,loadavg} from "node:os";
import {join} from "node:path";
import {startPreview} from "./preview.mjs";

const executable=process.env.CHROMIUM_PATH,profile=process.env.PROFILE_DIR,screenshotDir=process.env.SCREENSHOT_DIR;
assert.ok(executable&&profile&&screenshotDir,"Use an authorized existing Chromium and new disposable fixture directories");
assert.ok(!existsSync(profile));
const hash=createHash("sha256");for await(const chunk of createReadStream(executable))hash.update(chunk);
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
  context=await chromium.launchPersistentContext(profile,{executablePath:executable,headless:true,chromiumSandbox:true,timeout:15000,
    viewport:{width:390,height:844},hasTouch:true,deviceScaleFactor:1,reducedMotion:"reduce",
    args:["--disable-background-networking","--disable-component-update","--disable-sync","--metrics-recording-only","--disable-breakpad","--disable-dev-shm-usage","--disable-gpu","--disk-cache-size=1048576"]});
  const page=context.pages()[0]??await context.newPage();page.setDefaultTimeout(4000);
  const external=[],errors=[];
  await context.route("**/*",route=>{
    if(route.request().url().startsWith(preview.url))return route.continue();
    external.push("Non-preview request");return route.abort();
  });
  page.on("pageerror",error=>errors.push(error.message));
  await page.goto(preview.url);
  const draft=page.getByRole("textbox",{name:"Unsent draft"}),list=page.getByRole("listbox",{name:"Slash completions"});
  const active=()=>draft.evaluate(el=>document.getElementById(el.getAttribute("aria-activedescendant"))?.textContent);
  const counts=async()=>[await page.locator("#insertions").textContent(),await page.locator("#submits").textContent()];
  await draft.fill("/rev");
  await list.getByRole("option",{name:/Review/}).first().tap();
  assert.equal((await draft.inputValue()).trim(),"/review");
  assert.deepEqual(await counts(),["1","0"]);
  await page.reload();
  await draft.fill("/r");
  await list.waitFor();assert.equal(await list.getByRole("option").count(),3);
  assert.match(await active(),/Route/);
  assert.equal(await list.getByRole("option",{name:/Report/}).getAttribute("aria-disabled"),"true");
  await draft.press("ArrowDown");assert.match(await active(),/Review/);
  await draft.press("ArrowDown");assert.match(await active(),/Route/);
  await gate("before-mobile-frame");
  assert.ok(!(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth)));
  await page.screenshot({path:join(screenshotDir,"mobile-390.png")});
  await draft.press("Enter");assert.equal(await draft.inputValue(),"/route ");
  assert.deepEqual(await counts(),["1","0"]);assert.ok(await draft.evaluate(el=>el===document.activeElement));
  await draft.fill("/route ह");assert.equal(await list.getByRole("option").count(),1);
  await list.getByRole("option",{name:/हिंदी/}).click();
  assert.equal(await draft.inputValue(),'/route "हिंदी 😊" ');assert.deepEqual(await counts(),["2","0"]);
  assert.ok(await draft.evaluate(el=>el===document.activeElement&&el.selectionStart===el.value.length));
  assert.ok(await page.getByRole("status").filter({hasText:"Argument 2 of 2: count"}).isVisible());
  await draft.fill('/route "Ta preserve this');
  await draft.evaluate(el=>{
    el.setSelectionRange('/route "Ta'.length,'/route "Ta'.length);
    el.dispatchEvent(new Event("select",{bubbles:true}));
  });
  assert.ok(!(await page.locator(".nimmee-slash-completion").isVisible()));
  assert.equal(await draft.inputValue(),'/route "Ta preserve this');
  assert.deepEqual(await counts(),["2","0"]);
  await draft.fill("/route \"A");assert.match(await active(),/<literal>/);
  assert.equal(await list.locator("literal").count(),0);
  await draft.press("Enter");assert.equal(await draft.inputValue(),'/route "A \\"note\\" \\\\ draft" ');
  assert.deepEqual(await counts(),["3","0"]);
  await draft.fill("/report");assert.equal(await draft.getAttribute("aria-activedescendant"),null);
  await draft.press("Enter");assert.deepEqual(await counts(),["3","0"]);
  await draft.fill("/r");await draft.press("Escape");assert.ok(!(await list.isVisible()));
  await draft.fill("/ro");assert.ok(await list.isVisible());await draft.press("Tab");
  assert.ok(await page.locator("#next").evaluate(el=>el===document.activeElement));assert.ok(!(await list.isVisible()));
  await draft.focus();await draft.fill("/r");
  await draft.evaluate(el=>{
    el.dispatchEvent(new CompositionEvent("compositionstart",{bubbles:true}));
    el.value="/route ह";el.setSelectionRange(el.value.length,el.value.length);
    el.dispatchEvent(new InputEvent("input",{bubbles:true,isComposing:true}));
    el.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true,isComposing:true}));
  });
  assert.ok(!(await list.isVisible()));assert.deepEqual(await counts(),["3","0"]);
  await draft.evaluate(el=>el.dispatchEvent(new CompositionEvent("compositionend",{bubbles:true})));
  assert.equal(await list.getByRole("option").count(),1);
  await draft.fill("/r");
  await draft.evaluate(el=>{
    const stale=document.querySelector('[role="option"]');
    document.getElementById("hide").click();stale.click();
  });
  assert.equal(await draft.inputValue(),"/r");assert.equal(await list.getByRole("option",{name:/Route/}).count(),0);
  assert.deepEqual(await counts(),["3","0"]);
  await draft.evaluate(()=>document.getElementById("switch").click());
  assert.ok(!(await list.isVisible()));
  await draft.evaluate(()=>document.getElementById("refresh").click());
  await draft.fill("/s");assert.equal(await list.getByRole("option").count(),1);
  assert.match(await active(),/Summarize/);
  for(const width of [320,390,768,1440]){
    await page.setViewportSize({width,height:844});
    assert.ok(await draft.isVisible());assert.ok(await list.isVisible());
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    assert.ok(await list.evaluate(el=>el.scrollWidth<=el.clientWidth));
  }
  await page.emulateMedia({colorScheme:"dark"});
  assert.equal(await page.evaluate(()=>getComputedStyle(document.documentElement).getPropertyValue("--canvas").trim()),"#141b1c");
  await gate("before-desktop-frame");
  await page.screenshot({path:join(screenshotDir,"desktop-dark-1440.png")});
  await draft.evaluate(()=>document.getElementById("disconnect").click());
  assert.ok(!(await list.isVisible()));assert.equal(await draft.getAttribute("aria-activedescendant"),null);
  await draft.fill("Ordinary text");await draft.press("Enter");
  assert.deepEqual(await counts(),["3","1"]);assert.equal(await draft.inputValue(),"Ordinary text");
  const headers=await fetch(preview.url);
  assert.match(headers.headers.get("content-security-policy")??"",/connect-src 'none'/);
  assert.equal((await fetch(new URL("/README.md",preview.url))).status,404);
  assert.equal((await fetch(preview.url,{method:"POST"})).status,404);
  assert.deepEqual(external,[]);assert.deepEqual(errors,[]);
  console.log("Actual Chromium: keyboard, disabled rows, insertion without submit, Unicode, unterminated quote preservation, literal escaping, focus, IME event fixture, stale detached row, revoked/scope refresh, 4 widths, dark theme, restricted local requests passed.");
}finally{try{await context?.close()}finally{await preview?.close()}}
