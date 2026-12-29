import assert from "node:assert/strict";
import { join } from "node:path";
import { startPreview } from "./preview.mjs";

const playwright = await import(process.env.PLAYWRIGHT_MODULE ?? "playwright");
const preview = await startPreview();
let browser;
try {
  browser = await playwright.chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? undefined,
    headless: true, args: ["--disable-dev-shm-usage", "--disable-gpu", "--renderer-process-limit=2"] });
  const context = await browser.newContext({ viewport: {width:390,height:844}, reducedMotion: "reduce" });
  const page = await context.newPage(), external = [], errors = [];
  page.setDefaultTimeout(3500);
  page.on("pageerror", error => errors.push(error.message));
  await context.route("**/*", route => {
    if (route.request().url().startsWith(preview.url)) return route.continue();
    external.push("Non-preview request"); return route.abort();
  });
  await page.goto(preview.url);
  const field = page.getByRole("textbox",{name:"Message",exact:true}), send = page.getByRole("button",{name:"Send message"});
  const mode = page.getByLabel("Send key"), message = page.locator("#message"), count = page.locator("#count");
  await field.fill("First");
  await field.press("Shift+Enter");
  await field.press("End");
  await field.press("B");
  assert.equal(await field.inputValue(),"First\nB");
  await field.press("Enter");
  await page.waitForFunction(()=>document.querySelector("#message")?.textContent==="First\nB");
  assert.equal(await field.inputValue(),""); assert.equal(await count.textContent(),"Submitted: 1");
  await mode.selectOption("mod-enter");
  await field.fill("- first\n- second");
  await field.press("Control+a");
  await page.getByRole("button",{name:"Indent list"}).click();
  assert.equal(await field.inputValue(),"  - first\n  - second");
  assert.ok(await field.evaluate(node=>node===document.activeElement));
  if(process.env.SCREENSHOT_DIR) await page.screenshot({path:join(process.env.SCREENSHOT_DIR,"mobile-390.png")});
  await page.getByRole("button",{name:"Outdent list"}).click();
  assert.equal(await field.inputValue(),"- first\n- second");
  await field.press("End"); await field.press("Enter");
  assert.equal(await count.textContent(),"Submitted: 1");
  assert.ok((await field.inputValue()).split("\n").length>=3);
  await field.press("Control+Enter");
  await page.waitForFunction(()=>document.querySelector("#count")?.textContent==="Submitted: 2");
  await mode.selectOption("enter");
  await field.focus();
  await field.evaluate(node=>{
    node.dispatchEvent(new CompositionEvent("compositionstart",{bubbles:true}));
    node.value="नमस्ते";
    node.dispatchEvent(new InputEvent("input",{bubbles:true,isComposing:true}));
    node.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true,isComposing:true}));
  });
  assert.equal(await count.textContent(),"Submitted: 2"); assert.ok(await send.isDisabled());
  await field.evaluate(node=>node.dispatchEvent(new CompositionEvent("compositionend",{bubbles:true})));
  assert.ok(await send.isEnabled());
  await field.press("Enter");
  await page.waitForFunction(()=>document.querySelector("#message")?.textContent==="नमस्ते");
  await field.fill("Draft remains");
  await page.getByRole("button",{name:"Disable send"}).click();
  assert.ok(await send.isDisabled()); assert.equal(await field.inputValue(),"Draft remains");
  await page.getByRole("button",{name:"Enable send"}).click();
  await page.getByRole("button",{name:"Hold next submission"}).click(); await send.click();
  assert.ok(await send.isDisabled()); assert.ok(await field.evaluate(node=>node.readOnly));
  await field.evaluate(node=>node.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true,cancelable:true})));
  assert.equal(await count.textContent(),"Submitted: 3");
  await page.getByRole("button",{name:"Switch conversation"}).click();
  assert.equal(await field.inputValue(),""); await field.fill("New room draft");
  await page.getByRole("button",{name:"Complete held submission"}).click();
  assert.equal(await field.inputValue(),"New room draft"); assert.equal(await count.textContent(),"Submitted: 0");
  const switcher=page.getByRole("button",{name:"Switch conversation",exact:true});
  await field.focus();
  const obsolete=await field.elementHandle();assert.ok(obsolete);
  try{
    await obsolete.evaluate(node=>{
      node.dispatchEvent(new CompositionEvent("compositionstart",{bubbles:true}));
      node.value="Old conversation composition";
      node.dispatchEvent(new InputEvent("input",{bubbles:true,isComposing:true,data:node.value}));
    });
    await switcher.click();
    assert.equal(await field.inputValue(),"");assert.ok(await send.isDisabled());
    assert.ok(await switcher.evaluate(node=>node===document.activeElement));
    await obsolete.evaluate(node=>{
      node.dispatchEvent(new CompositionEvent("compositionend",{bubbles:true}));
      node.value="Obsolete final input";node.setSelectionRange(node.value.length,node.value.length);
      node.dispatchEvent(new InputEvent("input",{bubbles:true,isComposing:false,data:node.value,inputType:"insertText"}));
    });
    assert.equal(await field.inputValue(),"","Obsolete input must not populate the empty new conversation");
    assert.ok(await send.isDisabled());assert.equal(await count.textContent(),"Submitted: 0");
    assert.equal(await obsolete.evaluate(node=>node.isConnected),false);
    await field.focus();await page.keyboard.type("Genuine new draft");
    assert.equal(await field.inputValue(),"Genuine new draft");assert.ok(await send.isEnabled());
    await obsolete.evaluate(node=>{
      node.dispatchEvent(new CompositionEvent("compositionstart",{bubbles:true}));
      node.value="Obsolete second value";
      node.dispatchEvent(new InputEvent("input",{bubbles:true,isComposing:true,data:node.value}));
      node.dispatchEvent(new CompositionEvent("compositionend",{bubbles:true,data:node.value}));
      node.dispatchEvent(new InputEvent("input",{bubbles:true,isComposing:false,data:node.value,inputType:"insertText"}));
      node.dispatchEvent(new Event("select",{bubbles:true}));
      node.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true,cancelable:true}));
    });
    assert.equal(await field.inputValue(),"Genuine new draft","Stale field handlers must not replace genuine new typing");
    assert.ok(await field.evaluate(node=>node===document.activeElement));assert.ok(await send.isEnabled());
    assert.equal(await count.textContent(),"Submitted: 0","Stale Enter must not submit the new draft");
    await field.press("Enter");
    await page.waitForFunction(()=>document.querySelector("#count")?.textContent==="Submitted: 1");
    assert.equal(await message.textContent(),"Genuine new draft");assert.equal(await field.inputValue(),"");
  }finally{await obsolete.dispose();}
  await field.focus();await page.keyboard.type("Focused old draft");
  await switcher.evaluate(node=>node.click());
  assert.equal(await field.inputValue(),"");assert.ok(await field.evaluate(node=>node===document.activeElement),"Focused composer retains focus after host scope change");
  await page.keyboard.type("Current focused draft");assert.equal(await field.inputValue(),"Current focused draft");
  assert.equal(await count.textContent(),"Submitted: 0");
  await page.getByRole("button",{name:"Disconnect"}).click();
  assert.ok(await field.isDisabled()); assert.equal(await field.inputValue(),"");
  await page.getByRole("button",{name:"Reconnect"}).click();
  await field.fill("Accessible multiline\nmessage");
  for(const width of [320,390,768,1440]) {
    await page.setViewportSize({width,height:820});
    assert.ok(await field.isVisible()); assert.ok(await send.isVisible());
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  }
  await page.emulateMedia({colorScheme:"dark"});
  assert.equal(await page.evaluate(()=>getComputedStyle(document.documentElement).getPropertyValue("--canvas").trim()),"#141B1C");
  if(process.env.SCREENSHOT_DIR) await page.screenshot({path:join(process.env.SCREENSHOT_DIR,"desktop-dark-1440.png")});
  const headers=await fetch(preview.url);
  assert.match(headers.headers.get("content-security-policy")??"",/connect-src 'none'/);
  assert.equal((await fetch(new URL("/SECURITY.md",preview.url))).status,404);
  assert.equal((await fetch(preview.url,{method:"POST"})).status,404);
  assert.deepEqual(external,[]); assert.deepEqual(errors,[]);
  process.stdout.write("Actual Chromium: send preferences, multiline, list selection, IME, pending duplicate/revoked scope, reconnect, 4 widths and dark theme passed.\n");
} finally { try { await browser?.close(); } finally { await preview.close(); } }
