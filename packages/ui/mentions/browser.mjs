import assert from "node:assert/strict";
import {startPreview} from "./preview.mjs";

const playwright=await import(process.env.PLAYWRIGHT_MODULE??"playwright");
const preview=await startPreview();
let browser;
try {
  browser=await playwright.chromium.launch({executablePath:process.env.CHROMIUM_PATH||undefined,headless:true,chromiumSandbox:true,args:["--disable-dev-shm-usage","--disable-gpu","--renderer-process-limit=2"]});
  const context=await browser.newContext({viewport:{width:390,height:844},reducedMotion:"reduce",hasTouch:true});
  const page=await context.newPage();
  page.setDefaultTimeout(5000);
  const external=[],errors=[];
  page.on("pageerror",error=>errors.push(error.message));
  await context.route("**/*",route=>{
    if(route.request().url().startsWith(preview.url))return route.continue();
    external.push("Non-preview request");return route.abort();
  });
  await page.goto(preview.url);
  const field=page.getByRole("searchbox",{name:"Search by name or team"});
  const matches=page.getByRole("list",{name:"Matching members"});
  const selected=page.getByRole("list",{name:"Selected mentions"});
  await field.fill("asha");
  assert.equal(await matches.getByRole("button").count(),2);
  await field.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  assert.match(await page.locator(":focus").textContent(),/Engineering/);
  await page.keyboard.press("Enter");
  assert.match(await selected.textContent(),/Asha.*Engineering/);
  await page.getByRole("button",{name:"Rename member"}).click();
  assert.match(await selected.textContent(),/Renamed.*Engineering/);
  await page.getByRole("button",{name:"Inspect selected IDs"}).click();
  assert.equal(await page.locator("#output").textContent(),'["person-two"]');
  await page.getByRole("button",{name:"Revoke member"}).click();
  assert.match(await selected.textContent(),/Unavailable mention/);
  assert.doesNotMatch(await selected.textContent(),/Engineering/);
  await page.getByRole("button",{name:"Inspect selected IDs"}).click();
  assert.equal(await page.locator("#output").textContent(),"Projection unavailable.");
  await selected.getByRole("button",{name:/Remove unavailable/i}).click();
  await field.evaluate(el=>{
    el.dispatchEvent(new CompositionEvent("compositionstart",{bubbles:true}));
    el.value="Café";
    el.dispatchEvent(new InputEvent("input",{bubbles:true,isComposing:true}));
    el.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true,isComposing:true}));
  });
  assert.equal(await selected.getByRole("button").count(),0);
  await field.evaluate(el=>el.dispatchEvent(new CompositionEvent("compositionend",{bubbles:true})));
  assert.equal(await matches.getByRole("button").count(),1);
  assert.equal(await page.locator("literal").count(),0);
  await matches.getByRole("button").first().tap();
  assert.match(await selected.textContent(),/Research/);
  await page.getByRole("button",{name:"Switch conversation"}).click();
  assert.equal(await field.inputValue(),"");
  assert.match(await matches.textContent(),/Different person/);
  for(const width of [320,390,768,1440]){
    await page.setViewportSize({width,height:844});
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  }
  await page.getByRole("button",{name:"Toggle theme"}).click();
  assert.equal(await page.locator("html").getAttribute("data-theme"),"dark");
  await page.getByRole("button",{name:"Disconnect"}).click();
  assert.equal(await matches.getByRole("button").count(),0);
  assert.equal(await field.isDisabled(),true);
  assert.deepEqual(external,[]);assert.deepEqual(errors,[]);
  process.stdout.write("Browser checks passed.\n");
} finally {
  await browser?.close();
  await preview.close();
}
