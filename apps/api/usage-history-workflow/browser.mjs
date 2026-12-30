import assert from "node:assert/strict";
const url=new URL(process.env.FIXTURE_URL??"");
const cookie=(process.env.FIXTURE_COOKIE??"").replace(/^fixture_session=/,"");
if(url.protocol!=="http:"||url.hostname!=="127.0.0.1"||!url.port||url.pathname!=="/"||url.search||url.hash||url.username||url.password||!/^[a-f0-9]{64}$/.test(cookie)||!process.env.PLAYWRIGHT_MODULE||!process.env.CHROMIUM_PATH)throw Error("Private disposable fixture and sandbox-capable browser required.");
const expectedAmount=process.env.EXPECTED_USAGE_AMOUNT??"$9007199254.740993";
const expectedDue=process.env.EXPECTED_HISTORY_DUE??"2027-02-01T00:00:00.000000Z";
const expectedStatus=process.env.EXPECTED_HISTORY_STATUS??"Queued";
const pw=await import(process.env.PLAYWRIGHT_MODULE);
const browser=await pw.chromium.launch({chromiumSandbox:true,executablePath:process.env.CHROMIUM_PATH,headless:true,args:["--disable-background-networking","--disable-component-update","--disable-dev-shm-usage","--disable-gpu","--renderer-process-limit=2"]});
try{
  const context=await browser.newContext({viewport:{width:390,height:844},reducedMotion:"reduce"});
  await context.addCookies([{url:url.origin,name:"fixture_session",value:cookie,httpOnly:true,sameSite:"Strict"}]);
  const external=[],errors=[],requests=[];
  const page=await context.newPage();page.setDefaultTimeout(15000);
  await context.route("**/*",route=>{if(new URL(route.request().url()).origin===url.origin)return route.continue();external.push("Unexpected external request");return route.abort()});
  page.on("pageerror",()=>errors.push("Unexpected page error"));
  page.on("request",r=>{const path=new URL(r.url());if(path.origin===url.origin&&path.pathname.startsWith("/fixture/")){requests.push({path:path.pathname,query:path.search,method:r.method()})}});
  const usageView=page.getByRole("button",{name:"Usage report",exact:true}),historyView=page.getByRole("button",{name:"Occurrence history",exact:true});
  const view=page.getByRole("button",{name:"View usage",exact:true}),viewHistory=page.getByRole("button",{name:"View history",exact:true});
  const realized=page.getByRole("table",{name:"Realized usage (USD)"}),reserved=page.getByRole("table",{name:"Unresolved reservations (USD)"}),historyTable=page.getByRole("table",{name:"Recent occurrences (UTC)"});
  const status=page.getByRole("status");
  const waitStatus=async text=>page.waitForFunction(text=>document.getElementById("status")?.textContent===text,text);
  const noUsage=async()=>{assert.equal(await realized.count(),0);assert.equal(await reserved.count(),0);assert.equal(await page.locator("#funding").textContent(),"")};
  const noHistory=async()=>{assert.equal(await historyTable.count(),0);assert.equal(await page.locator("#history-rows").textContent(),"")};
  await page.goto(url.href);assert.equal(requests.length,0);await noUsage();await noHistory();
  await usageView.focus();assert.equal(await usageView.evaluate(e=>e===document.activeElement),true);
  await historyView.focus();await page.keyboard.press("Enter");assert.equal(await historyView.getAttribute("aria-pressed"),"true");assert.equal(requests.length,0);await noHistory();
  await viewHistory.focus();await page.keyboard.press("Enter");await waitStatus("Occurrence history loaded.");
  assert.ok(await historyTable.getByRole("row",{name:expectedDue+" "+expectedStatus,exact:true}).isVisible());await noUsage();
  assert.deepEqual(requests,[{path:"/fixture/history",query:"",method:"GET"}]);
  assert.equal(await page.locator("#history-rows").getByText(/^[a-f0-9]{8}-[a-f0-9-]{27}$/).count(),0);
  await usageView.click();await noHistory();assert.equal(requests.length,1);
  await view.click();await waitStatus("Usage report loaded.");await noHistory();
  assert.ok(await realized.getByText(expectedAmount,{exact:true}).first().isVisible());assert.ok(await reserved.isVisible());
  assert.ok(await reserved.getByRole("row").filter({hasText:"held"}).filter({hasText:"$0.000020"}).first().isVisible());
  assert.ok(await reserved.getByRole("row").filter({hasText:"unknown"}).filter({hasText:"$0.000030"}).first().isVisible());
  assert.deepEqual(requests.at(-1),{path:"/fixture/usage",query:"?start=2027-01-25&end=2027-02-03",method:"GET"});
  for(const colorScheme of ["light","dark"])for(const width of [320,390,1440]){
    await page.emulateMedia({colorScheme});await page.setViewportSize({width,height:844});
    await page.locator("html").evaluate(e=>e.style.fontSize="32px");
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),colorScheme+" "+width+" document overflow");
    const region=page.getByRole("region",{name:"Realized usage (USD)",exact:true});await region.focus();assert.ok(await region.evaluate(e=>e===document.activeElement));
  }
  await page.locator("html").evaluate(e=>e.style.removeProperty("font-size"));await page.setViewportSize({width:390,height:844});
  const start=page.getByLabel("Start date (UTC, inclusive)"),end=page.getByLabel("End date (UTC, exclusive)");
  await start.fill("2027-01-26");await waitStatus("Date range changed. View usage again.");await noUsage();
  const beforeInvalid=requests.length;await end.fill("2027-12-01");await view.click();
  await waitStatus("Usage report unavailable. Check current access or connection and view again.");await noUsage();assert.equal(requests.length,beforeInvalid);
  await start.fill("2027-01-25");await end.fill("2027-02-03");
  let reached,release,finish;
  const ready=new Promise(r=>{reached=r}),wait=new Promise(r=>{release=r}),finished=new Promise(r=>{finish=r});
  const held=async route=>{
    try{const upstream=await route.fetch({timeout:14000});assert.equal(upstream.status(),200);await upstream.body();reached();await wait;try{await route.fulfill({response:upstream})}catch{}}
    catch(e){reached(e)}finally{finish()}
  };
  await page.route("**/fixture/usage?*",held);
  let timer;
  try{
    await view.click();const result=await Promise.race([ready,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error("Held real usage response missing")),15000)})]);if(result instanceof Error)throw result;
    await historyView.click();await noUsage();await viewHistory.click();await waitStatus("Occurrence history loaded.");
    release();await finished;await noUsage();assert.equal(await status.textContent(),"Occurrence history loaded.");
    assert.ok(await historyTable.getByRole("row",{name:expectedDue+" "+expectedStatus,exact:true}).isVisible());
  }finally{clearTimeout(timer);release();await page.unroute("**/fixture/usage?*",held)}
  const invalidHistory=[
    d=>JSON.stringify({...d,private:"unexpected"}),
    ()=>'{"rows":[],"more":false,"more":false}',
    ()=>JSON.stringify({rows:[{due:"2027-02-30T00:00:00.000000Z",status:"queued"}],more:false}),
    ()=>JSON.stringify({rows:[],more:true}),
    ()=>JSON.stringify({rows:[{due:expectedDue,status:"queued"},{due:expectedDue,status:"settled"}],more:false}),
    ()=>JSON.stringify({rows:[{due:"2027-02-01T00:00:00.000000Z",status:"queued"},{due:"2027-02-01T00:00:00.000001Z",status:"settled"}],more:false}),
    ()=>JSON.stringify({rows:Array.from({length:21},()=>({due:expectedDue,status:"queued"})),more:false}),
    ()=>({body:JSON.stringify({rows:[],more:false}),headers:{"content-encoding":"identity"}}),
    ()=>Buffer.from([0xc0,0xaf]),
  ];
  for(const mutate of invalidHistory){
    const handler=async route=>{
      const original=await route.fetch({timeout:14000});assert.equal(original.status(),200);
      const changed=mutate(await original.json());
      const body=changed&&typeof changed==="object"&&!Buffer.isBuffer(changed)?changed.body:changed;
      const headers=changed&&typeof changed==="object"&&!Buffer.isBuffer(changed)?changed.headers:{};
      await route.fulfill({status:200,contentType:"application/json; charset=utf-8",headers,body});
    };
    await page.route("**/fixture/history",handler);
    try{await viewHistory.click();await waitStatus("Occurrence history unavailable. Check current access or connection and view again.");await noHistory()}finally{await page.unroute("**/fixture/history",handler)}
  }
  assert.ok(requests.every(r=>r.method==="GET"&&(r.path==="/fixture/history"&&r.query===""||r.path==="/fixture/usage"&&/^\?start=\d{4}-\d{2}-\d{2}&end=\d{4}-\d{2}-\d{2}$/.test(r.query))));
  await context.clearCookies();await viewHistory.click();await waitStatus("Occurrence history unavailable. Check current access or connection and view again.");await noHistory();await noUsage();
  assert.deepEqual(external,[]);assert.deepEqual(errors,[]);
  console.log("PASS: actual facade browser read-only evidence, explicit views, exact usage and history, keyboard/200% responsive, stale response, malformed data and access loss.");
}finally{await browser.close()}
