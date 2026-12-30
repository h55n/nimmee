import assert from "node:assert/strict";
const url=new URL(process.env.FIXTURE_URL??"");
if(url.protocol!=="http:"||url.hostname!=="127.0.0.1"||!url.port||url.pathname!=="/"||url.search||url.hash||url.username||url.password||!/^[a-f0-9]{64}$/.test(process.env.FIXTURE_COOKIE??""))throw Error("Private fixture only");
const pw=await import(process.env.PLAYWRIGHT_MODULE??"playwright");
const browser=await pw.chromium.launch({chromiumSandbox:true,executablePath:process.env.CHROMIUM_PATH??undefined,headless:true,args:["--disable-dev-shm-usage","--disable-gpu","--renderer-process-limit=2"]});
try{
 const context=await browser.newContext({viewport:{width:390,height:844},reducedMotion:"reduce"});
 await context.addCookies([{url:url.origin,name:"fixture_session",value:process.env.FIXTURE_COOKIE,httpOnly:true,sameSite:"Strict"}]);
 const page=await context.newPage(),errors=[],external=[];
 page.setDefaultTimeout(12000);page.on("pageerror",e=>errors.push(e.message));
 await context.route("**/*",route=>{if(new URL(route.request().url()).origin===url.origin)return route.continue(); external.push("Unexpected external request");return route.abort()});
 await page.goto(url.href);
 const status=page.getByRole("status"),realized=page.getByRole("table",{name:"Realized usage (USD)"}),reserved=page.getByRole("table",{name:"Unresolved reservations (USD)"});
 await page.getByText("Usage report loaded.",{exact:true}).waitFor();
 assert.ok(await realized.getByRole("row",{name:"Synthetic 1 $9007199254.740993 $0.000000 $0.000000 $9007199254.740993",exact:true}).isVisible());
 assert.ok(await realized.getByRole("row",{name:"Synthetic secondary 1 $0.000050 $0.000070 $0.000010 $0.000130",exact:true}).isVisible());
 assert.ok(await reserved.getByRole("row",{name:"Synthetic unknown 1 $0.000030 $0.000000 $0.000030",exact:true}).isVisible());
 const start=page.getByLabel("Start date (UTC, inclusive)"),end=page.getByLabel("End date (UTC, exclusive)"),view=page.getByRole("button",{name:"View usage"});
 await start.fill("2027-01-25");await end.fill("2027-02-01");
 assert.equal(await realized.count(),0);assert.ok(await page.getByText("Date range changed. View usage again.",{exact:true}).isVisible());
 await view.click();await page.getByText("No settled usage in this range.").waitFor();
 assert.ok(await page.getByText("No unresolved reservations created in this range.").isVisible());
 await end.fill("2027-12-01");await view.click();
 await page.getByText("Usage report unavailable. Check the range or current access and try again.").waitFor();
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
 const malformed=[
   data=>({...data,private:"unexpected"}),
   data=>({...data,realized:[{provider:"Unexpected",count:"1",included:"0",prepaid:"0",risk:"0",reported:"0"}]}),
   data=>({...data,wallet:{...data.wallet,balance:1}}),
   data=>({...data,realizedTotal:{...data.realizedTotal,reported:"1"}}),
   data=>({...data,allowances:[data.allowances[0],data.allowances[0]]}),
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
 console.log("PASS: accessible actual ledger table, range invalidation, empty/error, stale reply and access loss");
}finally{await browser.close()}
