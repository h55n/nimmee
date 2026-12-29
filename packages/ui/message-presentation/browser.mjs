import assert from "node:assert/strict";
import{join}from"node:path";
import{startPreview}from"./preview.mjs";
const pw=await import(process.env.PLAYWRIGHT_MODULE??"playwright"),preview=await startPreview();
let browser;
try{
  browser=await pw.chromium.launch({executablePath:process.env.CHROMIUM_PATH??undefined,headless:true,chromiumSandbox:true,args:["--disable-dev-shm-usage","--disable-gpu","--renderer-process-limit=2"]});
  const context=await browser.newContext({viewport:{width:390,height:844},reducedMotion:"reduce"});
  const page=await context.newPage(),external=[],errors=[];
  page.setDefaultTimeout(3500);page.on("pageerror",e=>errors.push(e.message));
  await context.route("**/*",route=>{if(route.request().url().startsWith(preview.url))return route.continue();external.push("Non-preview request");return route.abort();});
  await page.goto(preview.url);
  const panel=page.getByRole("region",{name:"Visible conversation messages"}),zone=panel.getByLabel("Message time zone (IANA name)");
  const first=panel.locator('[data-message-id="m1"]'),second=panel.locator('[data-message-id="m2"]'),last=panel.locator('[data-message-id="m3"]');
  assert.ok(await panel.getByRole("region",{name:"Messages on 2024-03-09"}).isVisible());
  assert.ok(await panel.getByRole("region",{name:"Messages on 2024-03-10"}).isVisible());
  assert.equal(await first.locator("time").getAttribute("datetime"),"2024-03-10T04:30:00.000Z");
  assert.equal(await first.locator("time").textContent(),"23:30:00 GMT-5");
  assert.equal(await second.locator("time").textContent(),"03:30:00 GMT-4");
  assert.ok(await second.getByText("Edited",{exact:true}).isVisible());assert.ok(await second.getByText("Sent",{exact:true}).isVisible());
  assert.ok(await last.getByText("Delivery failed",{exact:true}).isVisible());
  assert.equal(await first.locator(".message-text").textContent(),"Synthetic literal <img src=x>.");
  assert.equal(await panel.locator("img").count(),0);assert.equal(await panel.getByText(/INTERNAL_SYNTHETIC_MALFORMED_PAYLOAD/).count(),0);
  assert.ok(await panel.getByRole("heading",{name:"Message unavailable"}).isVisible());
  if(process.env.SCREENSHOT_DIR)await page.screenshot({path:join(process.env.SCREENSHOT_DIR,"mobile-390.png")});
  await zone.fill("UTC");assert.equal(await panel.getByRole("region",{name:"Messages on 2024-03-09"}).count(),0);
  assert.equal(await panel.getByRole("region",{name:"Messages on 2024-03-10"}).count(),2);
  await zone.fill("+05:30");assert.equal(await panel.locator("article").count(),0);assert.equal(await zone.getAttribute("aria-invalid"),"true");
  await zone.fill("America/New_York");assert.equal(await zone.getAttribute("aria-invalid"),"false");
  const retry=panel.getByRole("button",{name:"Retry message",exact:true});
  await retry.focus();await page.keyboard.press("Enter");
  await page.waitForFunction(()=>document.querySelector("#count")?.textContent==="Recovered: 1");
  const recovered=panel.locator('[data-message-id="recover"]');
  assert.ok(await recovered.getByText("Recovered synthetic message.",{exact:true}).isVisible());
  assert.ok(await recovered.evaluate(el=>el===document.activeElement));
  assert.equal(await panel.getByRole("heading",{name:"Message unavailable"}).count(),0);
  const resetButton=page.getByRole("button",{name:"Reset synthetic snapshot",exact:true});
  const holdButton=page.getByRole("button",{name:"Hold next recovery",exact:true});
  const finishButton=page.getByRole("button",{name:"Complete held recovery",exact:true});
  const recoveryRow=panel.locator('[data-message-key="message:recover"]');
  async function startHeld(keyboard=false){
    await resetButton.click();await holdButton.click();
    if(keyboard){await retry.focus();await page.keyboard.press("Enter");}else await retry.click();
    assert.ok(await panel.getByRole("button",{name:"Recovering message"}).isDisabled());
    assert.ok(await finishButton.isEnabled());
  }
  async function completeHeld(){
    await finishButton.evaluate(el=>el.click());
    await recovered.getByText("Recovered synthetic message.",{exact:true}).waitFor({state:"visible"});
    assert.equal(await page.locator("#count").textContent(),"Recovered: 1");
  }
  for(const [label,owner] of [["external control",resetButton],["other message row",first],["time zone input",zone]]){
    await startHeld();await owner.focus();
    assert.ok(await owner.evaluate(el=>el===document.activeElement),label+" owns focus before completion");
    await completeHeld();
    assert.ok(await owner.evaluate(el=>el===document.activeElement),label+" retains focus after same-scope completion");
    assert.equal(await recovered.evaluate(el=>el===document.activeElement),false);
  }
  await startHeld(true);
  assert.ok(await recoveryRow.evaluate(el=>el===document.activeElement),"pending keyboard recovery falls back to initiating row");
  await completeHeld();
  assert.ok(await recovered.evaluate(el=>el===document.activeElement),"held recovery keeps focus in its initiating row");
  await page.getByRole("button",{name:"Reset synthetic snapshot"}).click();
  await page.getByRole("button",{name:"Hold next recovery"}).click();await retry.click();
  const pending=panel.getByRole("button",{name:"Recovering message"});
  assert.ok(await pending.isDisabled());await pending.evaluate(el=>el.click());
  assert.equal(await page.locator("#count").textContent(),"Recovered: 0");
  await page.getByRole("button",{name:"Switch conversation"}).click();await page.getByRole("button",{name:"Complete held recovery"}).click();
  assert.equal(await first.count(),0);assert.equal(await panel.getByText("Separate authorized conversation.",{exact:true}).count(),1);
  assert.equal(await page.locator("#count").textContent(),"Recovered: 0");
  await page.getByRole("button",{name:"Disconnect"}).click();assert.equal(await panel.locator("article").count(),0);
  await page.getByRole("button",{name:"Reconnect"}).click();assert.ok(await panel.getByText("Separate authorized conversation.",{exact:true}).isVisible());
  await page.getByRole("button",{name:"Switch conversation"}).click();
  for(const width of[320,390,768,1440]){await page.setViewportSize({width,height:820});assert.ok(await first.isVisible());assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));}
  await page.emulateMedia({colorScheme:"dark"});assert.equal(await page.evaluate(()=>getComputedStyle(document.documentElement).getPropertyValue("--canvas").trim()),"#141B1C");
  if(process.env.SCREENSHOT_DIR)await page.screenshot({path:join(process.env.SCREENSHOT_DIR,"desktop-dark-1440.png")});
  const headers=await fetch(preview.url);assert.match(headers.headers.get("content-security-policy")??"",/connect-src 'none'/);
  assert.equal((await fetch(new URL("/SECURITY.md",preview.url))).status,404);assert.equal((await fetch(preview.url,{method:"POST"})).status,404);
  assert.deepEqual(external,[]);assert.deepEqual(errors,[]);
  process.stdout.write("Actual Chromium: explicit day/offset, author/edited/delivery, literal text, isolated recovery, focus, duplicate/revoked scope, reconnect, 4 widths and dark passed.\n");
}finally{try{await browser?.close();}finally{await preview.close();}}
