import assert from "node:assert/strict";
import { join } from "node:path";
import { startPreview } from "./preview.mjs";
const pw=await import(process.env.PLAYWRIGHT_MODULE??"playwright"), preview=await startPreview();
let browser;
try{
  browser=await pw.chromium.launch({executablePath:process.env.CHROMIUM_PATH??undefined,headless:true,args:["--disable-dev-shm-usage","--disable-gpu","--renderer-process-limit=2"]});
  const context=await browser.newContext({viewport:{width:390,height:844},reducedMotion:"reduce"});
  const page=await context.newPage(),external=[],errors=[];
  page.setDefaultTimeout(3500);
  page.on("pageerror",e=>errors.push(e.message));
  await context.route("**/*",route=>{if(route.request().url().startsWith(preview.url))return route.continue();external.push("Non-preview request");return route.abort();});
  await page.goto(preview.url);
  const card=page.getByRole("form",{name:"Question"}),send=card.getByRole("button",{name:"Submit answer"});
  const received=page.locator("#received"),summary=page.locator("#summary");
  const recommended=card.getByRole("radio",{name:"Review the layout <literal> Recommended"});
  assert.equal(await recommended.isChecked(),false);
  assert.ok(await send.isDisabled());
  assert.equal(await card.locator("literal").count(),0);
  await recommended.focus();await page.keyboard.press("Space");
  assert.ok(await recommended.isChecked());assert.ok(await recommended.evaluate(n=>document.activeElement===n));
  await card.getByRole("textbox",{name:"Optional notes"}).fill("A synthetic preference.");
  assert.ok(await send.isEnabled());
  if(process.env.SCREENSHOT_DIR)await page.screenshot({path:join(process.env.SCREENSHOT_DIR,"mobile-390.png")});
  await send.click();
  await card.getByText("Resolved by Synthetic reviewer",{exact:true}).waitFor();
  assert.equal(await received.textContent(),"Answers received: 1");
  assert.equal(await summary.textContent(),"a");
  assert.ok(!(await send.isVisible()));
  await page.getByRole("button",{name:"Multiple choice"}).click();
  const first=card.getByRole("checkbox",{name:"Review the layout <literal> Recommended"}), second=card.getByRole("checkbox",{name:"Check the budget"}), third=card.getByRole("checkbox",{name:"Inspect the schedule"});
  await third.check();await first.check();await second.check();
  assert.ok(await send.isDisabled());
  assert.ok(await card.getByText("Select at most 2 options.",{exact:true}).isVisible());
  await second.uncheck();assert.ok(await send.isEnabled());await send.click();
  await card.getByText("Resolved by Synthetic reviewer",{exact:true}).waitFor();
  assert.equal(await summary.textContent(),"a, c");
  await page.getByRole("button",{name:"Free text"}).click();
  const field=card.getByRole("textbox",{name:"Answer",exact:true});
  await field.fill("  ");assert.ok(await send.isDisabled());
  await field.fill("नमस्ते <literal>\nSecond line");
  await page.getByRole("button",{name:"Hold next answer"}).click();await send.click();
  assert.ok(await send.isDisabled());assert.ok(await field.isDisabled());
  await send.evaluate(node=>node.click()); assert.equal(await received.textContent(),"Answers received: 0");
  await page.getByRole("button",{name:"Multiple choice"}).click();await second.check();
  await page.getByRole("button",{name:"Complete held answer"}).click();
  assert.ok(await second.isChecked());assert.equal(await received.textContent(),"Answers received: 0");
  await page.getByRole("button",{name:"Disconnect"}).click();
  assert.ok(!(await second.isVisible()));assert.ok(!(await send.isVisible()));
  await page.getByRole("button",{name:"Reconnect"}).click();
  assert.equal(await second.isChecked(),false);
  await second.check();await page.getByRole("button",{name:"Disable answer"}).click();
  assert.ok(await send.isDisabled());assert.ok(await second.isDisabled());
  await page.getByRole("button",{name:"Enable answer"}).click();
  assert.equal(await second.isChecked(),false);
  await page.getByRole("button",{name:"Free text"}).click();await field.fill("Accessible multiline answer\nSecond line");
  for(const width of [320,390,768,1440]){
    await page.setViewportSize({width,height:820});assert.ok(await field.isVisible());assert.ok(await send.isVisible());
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  }
  await page.emulateMedia({colorScheme:"dark"});
  assert.equal(await page.evaluate(()=>getComputedStyle(document.documentElement).getPropertyValue("--canvas").trim()),"#141B1C");
  if(process.env.SCREENSHOT_DIR)await page.screenshot({path:join(process.env.SCREENSHOT_DIR,"desktop-dark-1440.png")});
  await send.click();await card.getByText("Resolved by Synthetic reviewer",{exact:true}).waitFor();
  assert.equal(await summary.textContent(),"Accessible multiline answer\nSecond line");
  const staleFailures=[];
  const notesField=card.getByRole("textbox",{name:"Optional notes"});
  async function staleCase(name,test){
    try{await test();}catch(error){staleFailures.push(new Error(name,{cause:error}));}
  }
  async function resetQuestion(name){
    await page.getByRole("button",{name,exact:true}).click();
    assert.equal(await received.textContent(),"Answers received: 0");
    assert.ok(await send.isVisible());
  }
  async function retainedHandle(locator){
    const old=await locator.elementHandle();assert.ok(old);return old;
  }
  async function detached(old){assert.equal(await old.evaluate(node=>node.isConnected),false);}
  async function staleInput(old,value){
    await old.evaluate((node,text)=>{
      node.value=text;
      node.dispatchEvent(new InputEvent("input",{bubbles:true,inputType:"insertText",data:text,isComposing:false}));
    },value);
  }
  async function submitExactly(expected){
    assert.equal(await received.textContent(),"Answers received: 0");
    assert.ok(await send.isEnabled());
    await send.click();
    await card.getByText("Resolved by Synthetic reviewer",{exact:true}).waitFor();
    assert.equal(await received.textContent(),"Answers received: 1");
    assert.equal(await summary.textContent(),expected);
    assert.ok(!(await send.isVisible()));
  }
  await staleCase("obsolete radio cannot select a new question option",async()=>{
    await resetQuestion("Single choice");
    const old=await retainedHandle(recommended);
    try{
      await resetQuestion("Multiple choice");await detached(old);
      await old.evaluate(node=>{node.checked=true;node.dispatchEvent(new Event("change",{bubbles:true}));});
      assert.equal(await first.isChecked(),false,"New question must not inherit an obsolete option event");
      assert.equal(await second.isChecked(),false);assert.ok(await send.isDisabled());
      assert.equal(await received.textContent(),"Answers received: 0");
      await second.check();await submitExactly("b");
    }finally{await old.dispose();}
  });
  await staleCase("obsolete free-text control cannot populate a new version",async()=>{
    await resetQuestion("Free text");await field.fill("Previous draft");
    const old=await retainedHandle(field);
    try{
      await resetQuestion("Free text");await detached(old);
      await staleInput(old,"Obsolete answer");
      assert.equal(await field.inputValue(),"","New question must start with an empty answer");
      assert.ok(await send.isDisabled());assert.equal(await received.textContent(),"Answers received: 0");
      await field.fill("Intended current answer");await submitExactly("Intended current answer");
    }finally{await old.dispose();}
  });
  await staleCase("obsolete notes cannot enter a changed question",async()=>{
    await resetQuestion("Single choice");await notesField.fill("Previous notes");
    const old=await retainedHandle(notesField);
    try{
      await resetQuestion("Multiple choice");await detached(old);
      await staleInput(old,"Obsolete notes");
      assert.equal(await notesField.inputValue(),"","New question must not inherit obsolete notes");
      assert.ok(await send.isDisabled());assert.equal(await received.textContent(),"Answers received: 0");
      await notesField.fill("Current notes");assert.equal(await notesField.inputValue(),"Current notes");
      await second.check();await submitExactly("b");
    }finally{await old.dispose();}
  });
  await staleCase("obsolete composition cannot lock or replace the current answer",async()=>{
    await resetQuestion("Free text");const old=await retainedHandle(field);
    try{
      await resetQuestion("Free text");await detached(old);
      await field.fill("Current answer remains available");assert.ok(await send.isEnabled());
      await old.evaluate(node=>{node.value="Obsolete composition";node.dispatchEvent(new CompositionEvent("compositionstart",{bubbles:true,data:""}));});
      assert.ok(await send.isEnabled(),"Obsolete composing state must not disable current answer");
      await old.evaluate(node=>node.dispatchEvent(new CompositionEvent("compositionend",{bubbles:true,data:"Obsolete composition"})));
      assert.equal(await field.inputValue(),"Current answer remains available");
      assert.ok(await send.isEnabled());await submitExactly("Current answer remains available");
    }finally{await old.dispose();}
  });
  await staleCase("current composition and genuine next input remain usable",async()=>{
    await resetQuestion("Free text");
    await field.evaluate(node=>{
      node.dispatchEvent(new CompositionEvent("compositionstart",{bubbles:true,data:""}));
      node.value="Current composition";
      node.dispatchEvent(new InputEvent("input",{bubbles:true,inputType:"insertCompositionText",data:"Current composition",isComposing:true}));
    });
    assert.ok(await send.isDisabled());
    await field.evaluate(node=>node.dispatchEvent(new CompositionEvent("compositionend",{bubbles:true,data:"Current composition"})));
    assert.equal(await field.inputValue(),"Current composition");assert.ok(await send.isEnabled());
    await field.fill("Genuine next answer");await submitExactly("Genuine next answer");
  });
  if(staleFailures.length)throw new AggregateError(staleFailures,"Actual Chromium synthetic detached-control event cases failed.");
  const headers=await fetch(preview.url);assert.match(headers.headers.get("content-security-policy")??"",/connect-src 'none'/);
  assert.equal((await fetch(new URL("/SECURITY.md",preview.url))).status,404);assert.equal((await fetch(preview.url,{method:"POST"})).status,404);
  assert.deepEqual(external,[]);assert.deepEqual(errors,[]);
  process.stdout.write("Actual Chromium: single/multi/free-text, recommendations, notes, keyboard focus, validation, pending duplicate/revoked scope, disconnected/disabled, 4 widths and dark passed.\n");
}finally{try{await browser?.close();}finally{await preview.close();}}
