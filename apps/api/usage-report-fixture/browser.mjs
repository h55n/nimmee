import assert from "node:assert/strict";
const url=new URL(process.env.FIXTURE_URL??"");
if(url.protocol!=="http:"||url.hostname!=="127.0.0.1"||!url.port||url.pathname!=="/"||url.search||url.hash||url.username||url.password||!/^[a-f0-9]{64}$/.test(process.env.FIXTURE_COOKIE??""))throw Error("Private fixture only");
const pw=await import(process.env.PLAYWRIGHT_MODULE??"playwright");
const browser=await pw.chromium.launch({chromiumSandbox:true,executablePath:process.env.CHROMIUM_PATH??undefined,headless:true,args:["--disable-dev-shm-usage","--disable-gpu","--renderer-process-limit=2"]});
try{
 const context=await browser.newContext({viewport:{width:390,height:844},reducedMotion:"reduce"});
 await context.addCookies([{url:url.origin,name:"fixture_session",value:process.env.FIXTURE_COOKIE,httpOnly:true,sameSite:"Strict"}]);
 const page=await context.newPage(),errors=[],external=[],reads=[];
 page.on("request",r=>{if(new URL(r.url()).pathname==="/report")reads.push(r.url())});
 page.setDefaultTimeout(12000);page.on("pageerror",e=>errors.push(e.message));
 await context.route("**/*",route=>{if(new URL(route.request().url()).origin===url.origin)return route.continue(); external.push("Unexpected external request");return route.abort()});
 await page.goto(url.href);
 const status=page.getByRole("status"),realized=page.getByRole("table",{name:"Realized usage (USD)"}),reserved=page.getByRole("table",{name:"Unresolved reservations (USD)"});
 const start=page.getByLabel("Start date (UTC, inclusive)"),end=page.getByLabel("End date (UTC, exclusive)"),view=page.getByRole("button",{name:"View usage"});
 const funding=page.getByRole("table",{name:"Active allowance windows (USD)"});
 assert.equal(reads.length,0,"No automatic report read");assert.equal(await realized.count(),0);assert.ok(await view.isEnabled());
 await view.click();await page.getByText("Usage report loaded.",{exact:true}).waitFor();assert.equal(reads.length,1);
 const week=funding.getByRole("row",{name:/^week /}),month=funding.getByRole("row",{name:/^month /});
 assert.equal(await funding.getByRole("columnheader",{name:"End / reset UTC"}).count(),1);
 assert.match(await week.innerText(),/2027-02-08 00:00:00\+00/);assert.match(await month.innerText(),/2027-03-01 00:00:00\+00/);
 assert.equal(await week.getByRole("cell").nth(5).innerText(),"$0.000000");assert.deepEqual(await week.getByRole("cell").allTextContents().then(v=>v.slice(6)),Array(4).fill("Not applicable"));
 assert.equal(await month.getByRole("cell").nth(5).innerText(),"$0.000900");assert.equal(await month.getByRole("cell").nth(9).innerText(),"$0.000930");
 assert.ok(await realized.getByRole("row",{name:"Synthetic 1 $9007199254.740993 $0.000000 $0.000000 $9007199254.740993",exact:true}).isVisible());
 assert.ok(await realized.getByRole("row",{name:"Synthetic secondary 1 $0.000050 $0.000070 $0.000010 $0.000130",exact:true}).isVisible());
 assert.ok(await reserved.getByRole("row",{name:"Synthetic unknown 1 $0.000030 $0.000000 $0.000030",exact:true}).isVisible());
 const region=page.getByRole("region",{name:"Realized usage (USD)"});await region.focus();assert.ok(await region.evaluate(e=>e===document.activeElement));
 let before=reads.length;
 const offline="Offline. Reconnect, then view usage again.",restored="Connection restored. View usage again.";
 const waitStatus=text=>page.getByText(text,{exact:true}).waitFor();
 const flush=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
 await context.setOffline(true);await waitStatus(offline);
 assert.ok(await view.isDisabled());assert.equal(await realized.count(),0);assert.equal(await funding.count(),0);assert.ok(await start.evaluate(e=>e===document.activeElement));
 await page.locator("#range").evaluate(e=>e.dispatchEvent(new Event("submit",{bubbles:true,cancelable:true})));await flush();assert.equal(reads.length,before);
 await context.setOffline(false);await waitStatus(restored);await flush();
 assert.ok(await view.isEnabled());assert.equal(reads.length,before);assert.equal(await realized.count(),0);
 await end.focus();await context.setOffline(true);await waitStatus(offline);assert.ok(await end.evaluate(e=>e===document.activeElement));
 await context.setOffline(false);await waitStatus(restored);assert.ok(await end.evaluate(e=>e===document.activeElement));assert.equal(reads.length,before);
 await view.focus();await context.setOffline(true);await waitStatus(offline);assert.ok(await start.evaluate(e=>e===document.activeElement));
 await context.setOffline(false);await waitStatus(restored);assert.equal(reads.length,before);
 await view.click();await waitStatus("Usage report loaded.");assert.equal(reads.length,before+1);
 for(const colorScheme of ["light","dark"])for(const width of [320,390,1440]){await page.emulateMedia({colorScheme});await page.setViewportSize({width,height:844});await page.locator("html").evaluate(e=>e.style.fontSize="32px");assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),width+" at 200%");await region.focus();assert.ok(await region.evaluate(e=>e===document.activeElement))}
 await page.locator("html").evaluate(e=>e.style.removeProperty("font-size"));await page.setViewportSize({width:390,height:844});
 before=reads.length;await region.focus();await page.evaluate(()=>window.dispatchEvent(new PageTransitionEvent("pagehide",{persisted:true})));assert.ok(await view.isDisabled());assert.equal(await realized.count(),0);assert.ok(await start.evaluate(e=>e===document.activeElement));
 await page.evaluate(()=>window.dispatchEvent(new PageTransitionEvent("pageshow",{persisted:true})));await waitStatus(restored);await flush();assert.ok(await view.isEnabled());assert.equal(reads.length,before);
 let reachedOffline,releaseOffline,finishedOffline;const arrivedOffline=new Promise(r=>reachedOffline=r),waitOffline=new Promise(r=>releaseOffline=r),doneOffline=new Promise(r=>finishedOffline=r);
 const offlineHeld=async route=>{try{const response=await route.fetch({timeout:8000});assert.equal(response.status(),200);await response.body();reachedOffline();await waitOffline;try{await route.fulfill({response})}catch{}}catch(e){reachedOffline(e)}finally{finishedOffline()}};
 await page.route("**/report?*",offlineHeld);let offlineTimer;
 try{await view.click();const observed=await Promise.race([arrivedOffline,new Promise((_,reject)=>{offlineTimer=setTimeout(()=>reject(Error("Held report missing")),10000)})]);if(observed instanceof Error)throw observed;
  await context.setOffline(true);await waitStatus(offline);assert.ok(await view.isDisabled());assert.equal(await realized.count(),0);
  await context.setOffline(false);await waitStatus(restored);assert.ok(await view.isEnabled());releaseOffline();await doneOffline;await flush();assert.equal(await realized.count(),0);assert.equal(await funding.count(),0);assert.equal(reads.length,before+1);
 }finally{clearTimeout(offlineTimer);releaseOffline();await page.unroute("**/report?*",offlineHeld)}
 await view.click();await waitStatus("Usage report loaded.");
 await end.evaluate(e=>{e.value="2027-02-04";e.dispatchEvent(new Event("change",{bubbles:true}))});await waitStatus("Date range changed. View usage again.");assert.equal(await funding.count(),0);
 await end.fill("2027-02-03");
 await start.fill("2027-01-25");await end.fill("2027-02-01");
 assert.equal(await realized.count(),0);assert.ok(await page.getByText("Date range changed. View usage again.",{exact:true}).isVisible());
 await view.click();await page.getByText("No settled usage in this range.").waitFor();
 assert.ok(await page.getByText("No unresolved reservations created in this range.").isVisible());
 await end.fill("2027-12-01");await view.click();
 await page.getByText("Choose a valid UTC date range of 1–93 days.").waitFor();
 assert.equal(await realized.count(),0);
 let signal,responseHeld;
 const reached=new Promise(resolve=>{signal=resolve});
 let release;const wait=new Promise(resolve=>{release=resolve});
 const heldHandler=async route=>{
   const address=new URL(route.request().url());
   if(address.searchParams.get("end")!=="2027-02-03")return route.continue();
   responseHeld=await route.fetch({timeout:8000});signal();await wait;
   try{await route.fulfill({response:responseHeld})}catch{}
 };
 await page.route("**/report?*",heldHandler);
 let timer;
 try{
   await end.fill("2027-02-03");await view.click();
   await Promise.race([reached,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error("Old report did not arrive")),10000)})]);
   assert.equal(responseHeld.status(),200);
   await end.fill("2027-02-01");await view.click();
   await page.getByText("No settled usage in this range.").waitFor();
 }finally{clearTimeout(timer);release();await page.unroute("**/report?*",heldHandler)}
 assert.ok(await page.getByText("No settled usage in this range.").isVisible());
 assert.equal(await page.getByText("$9007199254.740993",{exact:true}).count(),0);
 const huge="9".repeat(42),exactAmount=n=>"$"+(n/1000000n)+"."+(n%1000000n).toString().padStart(6,"0");
 const exactAllowance=async route=>{const response=await route.fetch({timeout:8000});const data=await response.json();const row=data.allowances.find(r=>r.kind==="month");row.included_limit=huge;row.included_used="1";row.included_held="2";const body=JSON.stringify(data);await route.fulfill({status:200,contentType:"application/json; charset=utf-8",body})};
 await page.route("**/report?*",exactAllowance);try{await view.click();await waitStatus("Usage report loaded.");assert.equal(await month.getByRole("cell").nth(5).innerText(),exactAmount(BigInt(huge)-3n))}finally{await page.unroute("**/report?*",exactAllowance)}
 const malformed=[
   data=>({...data,private:"unexpected"}),
   data=>({...data,realized:[{provider:"Unexpected",count:"1",included:"0",prepaid:"0",risk:"0",reported:"0"}]}),
   data=>({...data,wallet:{...data.wallet,balance:1}}),
   data=>({...data,realizedTotal:{...data.realizedTotal,reported:"1"}}),
   data=>({...data,allowances:[data.allowances[0],data.allowances[0]]}),
   data=>{data.allowances.find(r=>r.kind==="month").included_used="50\n";return data},
   data=>{const week=data.allowances.find(r=>r.kind==="week");week.starts="2027-02-01 00:00:00.000001+00";week.ends="2027-02-08 00:00:00.000001+00";return data},
   data=>JSON.stringify(data).replace('"asOf":','"asOf":"2027-02-02","asOf":'),
   ()=>" ".repeat(100001),
   ()=>Buffer.from([0xc0,0xaf])
 ];
 for(const mutate of malformed){
   const handler=async route=>{
     const response=await route.fetch({timeout:8000});
     assert.equal(response.status(),200);
     const changed=mutate(await response.json());
     const body=Buffer.isBuffer(changed)?changed:Buffer.from(typeof changed==="string"?changed:JSON.stringify(changed));
     await route.fulfill({status:200,contentType:"application/json; charset=utf-8",body});
   };
   await page.route("**/report?*",handler);
   try{
     await view.click();
     await page.getByText("Usage report unavailable. Check the range or current access and try again.").waitFor();
     assert.equal(await realized.count(),0);
   }finally{await page.unroute("**/report?*",handler)}
 }
 await context.clearCookies();await view.click();
 await page.getByText("Usage report unavailable. Check the range or current access and try again.").waitFor();
 assert.equal(await realized.count(),0);assert.deepEqual(errors,[]);assert.deepEqual(external,[]);
 console.log("PASS: accessible actual ledger table, explicit range read, exact remaining/reset, 200% keyboard, actual offline and reconnect, lifecycle, empty/error, stale reply and access loss");
}finally{await browser.close()}
