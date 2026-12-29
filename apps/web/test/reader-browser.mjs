import assert from "node:assert/strict";
import {brokerFixture,record,request} from "../../local/transcript-export/fixture.ts";
import {exportTranscript} from "../../local/transcript-export/export.ts";

const {chromium} = await import(process.env.PLAYWRIGHT_MODULE ?? "playwright");
const base = "http://127.0.0.1:" + Number(process.env.PORT ?? 4175);
const sample = Array.from({length:51}, (_, i) => record(i + 1, {
  text: i === 44 ? "Check the launch notes for Friday. <img src=outside>" :
    i % 2 ? "The next review is scheduled for Friday." : "Which items need a second review?",
  attachments: i === 44 ? [{name:"notes.txt",size:128,mediaType:"text/plain"}] : []
}));
const data = Buffer.from((await exportTranscript(request,brokerFixture(sample).broker)).bytes);
const browser = await chromium.launch({chromiumSandbox:true,executablePath:process.env.CHROMIUM_PATH});
try {
  for (const width of [390,1440,320]) {
    const page = await browser.newPage({viewport:{width,height:900}, colorScheme:width===390?"dark":"light"});
    page.setDefaultTimeout(5000);
    const errors=[], requests=[];
    page.on("pageerror", e=>errors.push(e.message));
    await page.route("**/*", route=>new URL(route.request().url()).origin===base?route.continue():route.abort());
    await page.goto(base);
    await page.getByRole("link",{name:"Read a saved transcript"}).click();
    await page.waitForLoadState("load");
    page.on("request", r=>requests.push(r.method()));
    const pick=async buffer=>{
      const pending=page.waitForEvent("filechooser");
      await page.locator("#choose").press("Enter");
      await (await pending).setFiles({name:"sample.json",mimeType:"application/json",buffer});
    };
    await pick(data);
    await page.locator("#reader").waitFor();
    const rows=page.locator("#messages li"),query=page.locator("#query");
    assert.equal(await rows.count(),20);
    assert.ok(await query.evaluate(el=>document.activeElement===el));
    await page.locator("#next").press("Enter");
    assert.equal(await page.locator("#page").textContent(),"2 / 3");
    await query.fill("launch notes");
    await query.press("Enter");
    assert.equal(await rows.count(),1);
    const authorFilter=page.locator("#authorFilter");
    await authorFilter.fill("nonmatching author");
    assert.equal(await rows.count(),0);
    await authorFilter.fill(sample[44].author);
    assert.equal(await rows.count(),1);
    await page.locator("#files").check();
    await page.locator("#role").selectOption("assistant");
    assert.equal(await rows.count(),0);
    await page.locator("#role").selectOption("member");
    await page.locator("summary").press("Enter");
    assert.ok(await page.getByText(/notes.txt/).isVisible());
    assert.equal(await page.locator("img").count(),0);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    if (process.env.READER_EVIDENCE && width!==320) {
      await page.evaluate(()=>window.scrollTo(0,0));
      await page.screenshot({path:process.env.READER_EVIDENCE+"/reader-"+width+".png",fullPage:true});
    }
    await page.getByRole("button",{name:"Show in conversation"}).press("Enter");
    assert.equal(await rows.count(),11);
    assert.equal(await page.evaluate(()=>document.activeElement.value),45);
    await page.locator("#back").press("Enter");
    assert.equal(await rows.count(),1);
    assert.ok(await page.evaluate(()=>document.activeElement.closest("li")?.value===45));
    await page.locator("#reset").click();
    assert.equal(await rows.count(),20);
    assert.equal(await authorFilter.inputValue(),"");
    await query.fill("review");
    await page.locator("#next").click();
    await page.getByRole("button",{name:"Show in conversation"}).first().click();
    assert.equal(await page.locator("#position").textContent(),"Match 21 of 50");
    await page.locator("#earlier").click();
    assert.equal(await page.evaluate(()=>document.activeElement.value),20);
    await page.locator("#later").click();
    assert.equal(await page.evaluate(()=>document.activeElement.value),21);
    await page.locator("#back").click();
    assert.equal(await page.locator("#page").textContent(),"2 / 3");
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    if (width === 1440) {
      await page.evaluate(()=>{document.documentElement.style.fontSize="200%";});
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    }
    await pick(Buffer.from("invalid"));
    await page.locator("#notice[data-error]").waitFor();
    assert.equal(await rows.count(),0);
    await pick(data);
    await page.locator("#close").click();
    assert.equal(await rows.count(),0);
    assert.equal(await query.inputValue(),"");
    assert.ok(await page.evaluate(()=>document.activeElement.id==="choose" && !sessionStorage.length));
    if (width === 1440) {
      const full=Array.from({length:5000},(_,i)=>record(i+1));
      await pick(Buffer.from((await exportTranscript(request,brokerFixture(full).broker)).bytes));
      await page.locator("#reader").waitFor();
      assert.equal(await rows.count(),20);
      await query.fill("line 5000");
      assert.equal(await rows.count(),1);
      await page.getByRole("button",{name:"Show in conversation"}).click();
      assert.equal(await page.evaluate(()=>document.activeElement.value),5000);
      assert.equal(await rows.count(),20);
      await page.locator("#close").click();
    }
    assert.deepEqual(requests,[]);
    assert.deepEqual(errors,[]);
    await page.close();
    console.log("Reader passed at",width);
  }
} finally {
  await browser.close();
}
