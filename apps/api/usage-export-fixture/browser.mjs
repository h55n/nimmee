import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {pathToFileURL} from "node:url";
export async function runExportBrowser({url:rawUrl,session}, {expectedAmount="9007199254740993",start="2027-01-25",end="2027-02-03"}={}){
  const url=new URL(rawUrl),cookie=session.replace(/^fixture_session=/,"");
  if(url.protocol!=="http:"||url.hostname!=="127.0.0.1"||!url.port||url.pathname!=="/"||url.search||url.hash||url.username||url.password||!/^[a-f0-9]{64}$/.test(cookie)||!process.env.PLAYWRIGHT_MODULE||!process.env.CHROMIUM_PATH)throw Error("Private disposable fixture and sandbox-capable browser required.");
  const pw=await import(process.env.PLAYWRIGHT_MODULE);
  const browser=await pw.chromium.launch({chromiumSandbox:true,executablePath:process.env.CHROMIUM_PATH,headless:true,args:["--disable-background-networking","--disable-component-update","--disable-dev-shm-usage","--disable-gpu","--renderer-process-limit=2"]});
  try{
    const context=await browser.newContext({viewport:{width:390,height:844},reducedMotion:"reduce",acceptDownloads:true});
    await context.addCookies([{url:url.origin,name:"fixture_session",value:cookie,httpOnly:true,sameSite:"Strict"}]);
    const external=[],errors=[],requests=[],downloads=[];
    await context.route("**/*",route=>{if(new URL(route.request().url()).origin===url.origin)return route.continue();external.push("Unexpected external request");return route.abort()});
    const page=await context.newPage();page.setDefaultTimeout(15000);
    page.on("pageerror",()=>errors.push("Unexpected page error"));
    page.on("download",d=>downloads.push(d));
    page.on("request",r=>{const path=new URL(r.url());if(path.origin===url.origin&&path.pathname.startsWith("/fixture/"))requests.push({path:path.pathname,query:path.search,method:r.method()})});
    const preview=page.getByRole("button",{name:"Preview report",exact:true}),download=page.getByRole("button",{name:"Download CSV",exact:true});
    const status=page.getByRole("status"),startInput=page.getByLabel("Start date (UTC, inclusive)"),endInput=page.getByLabel("End date (UTC, exclusive)");
    const waitStatus=async text=>page.waitForFunction(text=>document.getElementById("status")?.textContent===text,text);
    const ready="Report preview loaded. Download CSV to read fresh values.",failure="Report unavailable. Check current access or connection and preview again.",changed="Date range changed. Preview the report again.";
    await page.goto(url.href);assert.equal(requests.length,0);assert.equal(downloads.length,0);assert.ok(await download.isDisabled());
    await startInput.fill(start);await endInput.fill(end);await preview.focus();assert.ok(await preview.evaluate(e=>document.activeElement===e));
    await page.keyboard.press("Enter");await waitStatus(ready);
    assert.equal(downloads.length,0);assert.equal(requests.length,1);assert.ok(await download.isEnabled());
    assert.ok(await page.locator("#preview-range").getByText(start+" to "+end+" (end exclusive)",{exact:true}).isVisible());
    for(const colorScheme of ["light","dark"])for(const width of [320,390,1440]){
      await page.emulateMedia({colorScheme});await page.setViewportSize({width,height:844});
      await page.locator("html").evaluate(e=>e.style.fontSize="32px");
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),colorScheme+" "+width+" document overflow");
      await download.focus();assert.ok(await download.evaluate(e=>e===document.activeElement));
    }
    await page.locator("html").evaluate(e=>e.style.removeProperty("font-size"));await page.setViewportSize({width:390,height:844});
    await download.focus();const downloaded=page.waitForEvent("download");await page.keyboard.press("Enter");const receipt=await downloaded;
    assert.equal(receipt.suggestedFilename(),"nimmee-usage.csv");
    const raw=await readFile(await receipt.path(),"utf8");
    assert.ok(raw.endsWith("\r\n"));
    const [header,...rows]=raw.slice(0,-2).split("\r\n");
    assert.equal(header,"record,provider,state,window_start,window_end,as_of,metric,unit,value");
    assert.ok(rows.length>0);
    assert.ok(rows.some(row=>row.split(",").at(-1)===expectedAmount),"Exact synthetic integer missing");
    for(const row of rows){const fields=row.split(",");assert.equal(fields.length,9);assert.ok(fields.every(c=>!/^\s*[=+\-@]/u.test(c)));assert.match(fields[8],/^(0|[1-9]\d{0,41})$/u)}
    assert.equal(requests.length,2);await waitStatus("CSV download requested. Preview again for another download.");assert.ok(await download.isDisabled());
    await receipt.delete();
    const query="?start="+start+"&end="+end;
    assert.deepEqual(requests.slice(0,2),[{path:"/fixture/preview",query,method:"GET"},{path:"/fixture/export",query,method:"GET"}]);
    await endInput.fill("2029-12-01");await preview.click();await waitStatus("Choose a valid UTC date range of 1–93 days.");assert.equal(requests.length,2);
    await endInput.fill(end);await preview.click();await waitStatus(ready);
    let reached,release,finish;const readyHeld=new Promise(r=>{reached=r}),waitHeld=new Promise(r=>{release=r}),finished=new Promise(r=>{finish=r});
    const held=async route=>{
      try{const upstream=await route.fetch({timeout:14000});assert.equal(upstream.status(),200);await upstream.body();reached();await waitHeld;try{await route.fulfill({response:upstream})}catch{}}
      catch(e){reached(e)}finally{finish()}
    };
    await page.route("**/fixture/export?*",held);let timer;
    try{
      await download.click();const result=await Promise.race([readyHeld,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error("Held CSV response missing")),15000)})]);if(result instanceof Error)throw result;
      await endInput.fill("2027-02-04");await waitStatus(changed);assert.ok(await download.isDisabled());
      release();await finished;assert.equal(downloads.length,1);assert.equal(await status.textContent(),changed);
    }finally{clearTimeout(timer);release();await page.unroute("**/fixture/export?*",held)}
    await endInput.fill(end);await preview.click();await waitStatus(ready);
    const malformed=async route=>{
      const response=await route.fetch({timeout:14000});assert.equal(response.status(),200);
      const body=await response.text(),lines=body.split("\r\n"),row=lines[1].split(",");row[1]="=1+1";lines[1]=row.join(",");
      await route.fulfill({response,body:lines.join("\r\n")});
    };
    await page.route("**/fixture/export?*",malformed);
    try{await download.click();await waitStatus(failure);assert.ok(await download.isDisabled());assert.equal(downloads.length,1)}
    finally{await page.unroute("**/fixture/export?*",malformed)}
    await preview.click();await waitStatus(ready);
    const partial=async route=>{
      const response=await route.fetch({timeout:14000});assert.equal(response.status(),200);
      const original=await response.text(),lines=original.split("\r\n"),wallet=lines.find(row=>row.startsWith("wallet,"));
      assert.ok(wallet);const body=lines[0]+"\r\n"+wallet+"\r\n";
      await route.fulfill({response,headers:{...response.headers(),"content-length":String(Buffer.byteLength(body))},body});
    };
    await page.route("**/fixture/export?*",partial);
    try{await download.click();await page.waitForFunction(()=>document.getElementById("status")?.textContent!=="Reading current CSV…");assert.equal(await status.textContent(),failure);assert.ok(await download.isDisabled());assert.equal(downloads.length,1)}
    finally{await page.unroute("**/fixture/export?*",partial)}
    await preview.click();await waitStatus(ready);
    const badWeek=async route=>{const response=await route.fetch({timeout:14000});assert.equal(response.status(),200);const rows=(await response.text()).split("\r\n");const body=rows.map(row=>{const cells=row.split(",");if(cells[0]==="allowance"&&cells[2]==="week"){cells[3]=cells[3].replace("+00",".000001+00");cells[4]=cells[4].replace("+00",".000001+00");return cells.join(",")}return row}).join("\r\n");await route.fulfill({response,headers:{...response.headers(),"content-length":String(Buffer.byteLength(body))},body})};
    await page.route("**/fixture/export?*",badWeek);try{await download.click();await waitStatus(failure);assert.equal(downloads.length,1)}finally{await page.unroute("**/fixture/export?*",badWeek)}
    const offline="Offline. Reconnect and preview the report again.",restored="Connection restored. Preview the report again.";
    const flush=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
    const cleared=async()=>{assert.ok(await page.locator("#results").isHidden());assert.ok(await download.isDisabled());};
    await preview.click();await waitStatus(ready);await download.focus();assert.ok(await download.evaluate(e=>e===document.activeElement));
    let before=requests.length;
    await context.setOffline(true);await waitStatus(offline);assert.ok(await preview.isDisabled(),"Preview must be disabled offline");await cleared();assert.ok(await startInput.evaluate(e=>e===document.activeElement));
    await page.locator("#range").evaluate(e=>e.dispatchEvent(new Event("submit",{bubbles:true,cancelable:true})));await download.evaluate(e=>e.dispatchEvent(new MouseEvent("click",{bubbles:true,cancelable:true})));await flush();assert.equal(requests.length,before);assert.equal(downloads.length,1);await waitStatus(offline);
    await endInput.fill("2027-02-04");await waitStatus(offline);assert.ok(await preview.isDisabled());await endInput.fill(end);await waitStatus(offline);
    await context.setOffline(false);await waitStatus(restored);assert.ok(await preview.isEnabled());await cleared();await flush();assert.equal(requests.length,before);assert.ok(await endInput.evaluate(e=>e===document.activeElement));
    const holdOffline=async mode=>{let reached,release,finish,timer;const seen=new Promise(r=>reached=r),gate=new Promise(r=>release=r),done=new Promise(r=>finish=r);const pattern="**/fixture/"+mode+"?*";const hold=async route=>{try{const response=await route.fetch({timeout:14000});assert.equal(response.status(),200);await response.body();reached();await gate;try{await route.fulfill({response})}catch{}}catch(e){reached(e)}finally{finish()}};await page.route(pattern,hold);const count=requests.length;
      try{await (mode==="preview"?preview:download).click();const result=await Promise.race([seen,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error("Held "+mode+" response missing")),15000)})]);if(result instanceof Error)throw result;assert.equal(requests.length,count+1);await context.setOffline(true);await waitStatus(offline);await cleared();assert.ok(await preview.isDisabled());await context.setOffline(false);await waitStatus(restored);assert.ok(await preview.isEnabled());release();await done;await flush();await cleared();await waitStatus(restored);assert.equal(requests.length,count+1);assert.equal(downloads.length,1)}finally{clearTimeout(timer);release();await page.unroute(pattern,hold)}};
    await holdOffline("preview");await preview.click();await waitStatus(ready);await holdOffline("export");
    await preview.click();await waitStatus(ready);await endInput.focus();before=requests.length;await context.setOffline(true);await waitStatus(offline);await cleared();assert.ok(await endInput.evaluate(e=>e===document.activeElement));await context.setOffline(false);await waitStatus(restored);await flush();assert.equal(requests.length,before);assert.ok(await endInput.evaluate(e=>e===document.activeElement));
    await preview.click();await waitStatus(ready);before=requests.length;
    await page.evaluate(()=>window.dispatchEvent(new PageTransitionEvent("pagehide",{persisted:true})));await cleared();assert.ok(await preview.isDisabled());await page.evaluate(()=>window.dispatchEvent(new PageTransitionEvent("pageshow",{persisted:true})));await waitStatus(restored);await cleared();assert.ok(await preview.isEnabled());await flush();assert.equal(requests.length,before);
    await preview.click();await waitStatus(ready);before=requests.length;await page.reload();await cleared();assert.ok(await preview.isEnabled());await flush();assert.equal(requests.length,before);
    await startInput.fill(start);await endInput.fill(end);before=requests.length;await preview.click();await waitStatus(ready);const finalDownload=page.waitForEvent("download");await download.click();const finalReceipt=await finalDownload;assert.equal(finalReceipt.suggestedFilename(),"nimmee-usage.csv");const finalRaw=await readFile(await finalReceipt.path(),"utf8");assert.ok(finalRaw.endsWith("\r\n")&&finalRaw.includes(expectedAmount));await finalReceipt.delete();await waitStatus("CSV download requested. Preview again for another download.");assert.equal(requests.length,before+2);assert.equal(downloads.length,2);
    await preview.click();await waitStatus(ready);await context.clearCookies();await download.click();await waitStatus(failure);assert.ok(await download.isDisabled());assert.equal(downloads.length,2);
    assert.deepEqual(external,[]);assert.deepEqual(errors,[]);
    console.log("PASS: actual CSV browser download, exact integer, explicit current preview, keyboard, 200% responsive, held stale/malformed response, real offline/reconnect, focus recovery, fresh explicit export and access loss.");
  }finally{await browser.close()}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)await runExportBrowser({url:process.env.FIXTURE_URL??"",session:process.env.FIXTURE_COOKIE??""},{expectedAmount:process.env.EXPECTED_USAGE_AMOUNT??"9007199254740993",start:process.env.START_DATE??"2027-01-25",end:process.env.END_DATE??"2027-02-03"});
