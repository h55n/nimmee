import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {fileURLToPath} from "node:url";
import {join} from "node:path";
import {loadIndexedCatalog} from "../../../packages/connectors/catalog/index.ts";
const catalog=loadIndexedCatalog(),pageSize=20;
function expectedRows(query=""){
  const rows=[];let after;
  for(let iteration=0;iteration<10;iteration++){
    const page=catalog.search(query,100,after);rows.push(...page.matches);
    if(page.nextCursor===null)return rows;after=page.nextCursor;
  }
  throw Error("Unexpected catalog bound");
}
const expected=expectedRows();assert.ok(expected.length>=269&&expected.length<=999);
const port=Number(process.env.CATALOG_BROWSER_PORT??4193);assert.ok(Number.isInteger(port)&&port>=1024&&port<=65535);
const base="http://127.0.0.1:"+port,route=base+"/connectors/catalog";
const pw=await import(process.env.PLAYWRIGHT_MODULE??"playwright");
const server=spawn(process.execPath,[fileURLToPath(new URL("../server.mjs",import.meta.url))],{env:{...process.env,PORT:String(port)},stdio:["ignore","pipe","pipe"]});
let browser;
try{
  await new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error("Preview server start deadline")),5000);
    server.stdout.on("data",chunk=>{if(String(chunk).includes(base)){clearTimeout(timer);resolve();}});
    server.once("error",error=>{clearTimeout(timer);reject(error);});server.once("exit",code=>{clearTimeout(timer);reject(Error("Preview server exited: "+code));});
  });
  browser=await pw.chromium.launch({executablePath:process.env.CHROMIUM_PATH??undefined,headless:true,chromiumSandbox:true,args:["--disable-dev-shm-usage","--disable-gpu","--renderer-process-limit=2"]});
  for(const javaScriptEnabled of [false,true]){
    const fallbackContext=await browser.newContext({javaScriptEnabled,viewport:{width:320,height:700},colorScheme:"light",reducedMotion:"reduce"});
    const fallback=await fallbackContext.newPage(),fallbackExternal=[],fallbackErrors=[];let blockedModule=false;
    fallback.on("pageerror",error=>fallbackErrors.push(error.message));
    try{
      await fallbackContext.route("**/*",request=>{
        const url=request.request().url();
        if(javaScriptEnabled&&url===base+"/connector-catalog.mjs"){blockedModule=true;return request.abort();}
        if(url.startsWith(base+"/"))return request.continue();
        fallbackExternal.push("Non-fixture request");return request.abort();
      });
      const lateId=expected.at(-1).testId;
      await fallback.goto(route+"#"+lateId);
      const rows=fallback.locator("#catalog-entries > li:visible");
      const visible=await rows.evaluateAll(nodes=>nodes.map(row=>({displayName:row.querySelector(".catalog-name")?.textContent,manifestId:row.querySelector(".catalog-manifest")?.textContent,testId:row.querySelector(".catalog-test-id")?.textContent})));
      process.stdout.write(JSON.stringify({javaScriptEnabled,blockedModule,visibleIndexedRows:visible.length})+"\n");
      assert.deepEqual(visible,expected);
      assert.equal(await fallback.locator(":target").getAttribute("id"),lateId);
      assert.equal(await rows.last().getByRole("link").getAttribute("href"),"#"+lateId);
      assert.equal(await rows.first().getByRole("link").getAttribute("href"),"#"+expected[0].testId);
      assert.ok(await rows.last().getByRole("link").evaluate(node=>{
        const style=getComputedStyle(node),plain=getComputedStyle(document.querySelector("#catalog-entries li:first-child a"));
        return style.backgroundColor!==plain.backgroundColor&&style.borderColor!==plain.borderColor&&style.textDecorationLine.includes("underline");
      }));
      assert.equal(blockedModule,javaScriptEnabled);
      assert.ok(await fallback.getByText(/indexed connectors. Use your browser/).isVisible());
      assert.equal(await fallback.getByRole("searchbox").count(),0);
      assert.equal(await fallback.getByRole("button").count(),0);
      assert.equal(await fallback.getByRole("navigation").count(),0);
      assert.ok(await rows.last().getByText(expected.at(-1).testId,{exact:true}).isVisible());
      assert.ok(await fallback.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      await fallback.evaluate(()=>{document.documentElement.style.fontSize="200%";});
      assert.ok(await fallback.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      assert.deepEqual(fallbackExternal,[]);assert.deepEqual(fallbackErrors,[]);
    }finally{await fallbackContext.close();}
  }
  const context=await browser.newContext({viewport:{width:390,height:844},colorScheme:"light",reducedMotion:"reduce"});
  const page=await context.newPage(),external=[],errors=[];page.setDefaultTimeout(4000);
  page.on("pageerror",error=>errors.push(error.message));
  await context.route("**/*",request=>{
    if(request.request().url().startsWith(base+"/"))return request.continue();
    external.push("Non-fixture request");return request.abort();
  });
  await page.goto(base);
  const link=page.getByRole("link",{name:"Browse public connector index",exact:true});
  const direct=await fetch(route),body=await direct.text();
  process.stdout.write(JSON.stringify({indexedSourceRows:expected.length,setupLinkCount:await link.count(),catalogHttpStatus:direct.status})+"\n");
  assert.equal(direct.status,200,"Existing web server must serve the fixed public connector index page");assert.equal(await link.count(),1);
  const head=await fetch(route,{method:"HEAD"}),home=await fetch(base);
  assert.equal(head.status,200);assert.equal(await head.text(),"");assert.equal(head.headers.get("content-length"),String(Buffer.byteLength(body,"utf8")));
  assert.equal(direct.headers.get("content-security-policy"),home.headers.get("content-security-policy"));
  assert.match(direct.headers.get("content-security-policy")??"",/connect-src 'none'/);
  assert.match(direct.headers.get("content-type")??"",/^text\/html/);
  assert.equal((await fetch(route,{method:"POST"})).status,405);
  assert.equal((await fetch(base+"/docs/catalog.md")).status,404);assert.equal((await fetch(base+"/catalog-page.mjs")).status,404);
  await link.focus();await page.keyboard.press("Enter");await page.waitForURL(route);
  await page.getByRole("heading",{name:"Connector catalog",exact:true}).waitFor();
  assert.ok(await page.getByText("Public index only",{exact:true}).isVisible());
  assert.ok(await page.getByText(/A listing does not mean an account is connected/).isVisible());
  const search=page.getByRole("searchbox",{name:"Search connectors",exact:true}),status=page.locator("#catalog-status");
  const next=page.getByRole("button",{name:"Next page",exact:true}),previous=page.getByRole("button",{name:"Previous page",exact:true});
  const listHeading=page.getByRole("heading",{name:"Indexed connectors",exact:true}),detail=page.locator("#catalog-detail");
  const detailHeading=page.getByRole("heading",{name:"Connector details",exact:true});
  const visible=()=>page.locator("#catalog-entries > li:not([hidden])");
  async function records(){
    return visible().evaluateAll(rows=>rows.map(row=>({displayName:row.querySelector(".catalog-name")?.textContent,manifestId:row.querySelector(".catalog-manifest")?.textContent,testId:row.querySelector(".catalog-test-id")?.textContent})));
  }
  const pageCount=Math.ceil(expected.length/pageSize),found=[];
  assert.equal(await page.locator("#catalog-entries > li").count(),expected.length);assert.ok(await previous.isDisabled());
  for(let index=0;index<pageCount;index++){
    const current=await records();assert.deepEqual(current,expected.slice(index*pageSize,(index+1)*pageSize));found.push(...current);
    assert.equal(await status.textContent(),expected.length+" of "+expected.length+" indexed connectors. Page "+(index+1)+" of "+pageCount+".");
    if(index+1<pageCount){await next.focus();await page.keyboard.press("Enter");assert.ok(await listHeading.evaluate(node=>document.activeElement===node));}
  }
  assert.deepEqual(found,expected);assert.equal(new Set(found.map(row=>row.testId)).size,expected.length);assert.ok(await next.isDisabled());
  await previous.focus();await page.keyboard.press("Enter");assert.deepEqual(await records(),expected.slice((pageCount-2)*pageSize,(pageCount-1)*pageSize));
  for(const query of ["  GOOGLE drive  ","airtable","I-002-010","[.*]"]){
    await search.fill(query);const matches=expectedRows(query);
    assert.deepEqual(await records(),matches.slice(0,pageSize));assert.ok(await previous.isDisabled());
    assert.equal(await status.textContent(),matches.length+" of "+expected.length+" indexed connectors. Page 1 of "+Math.max(1,Math.ceil(matches.length/pageSize))+".");
    assert.ok(await search.evaluate(node=>document.activeElement===node));
  }
  assert.equal((await records()).length,0);assert.ok(await page.getByText("No indexed connectors match this search.",{exact:true}).isVisible());assert.ok(await next.isDisabled());
  await search.fill("airtable");const target=expected.find(row=>row.manifestId==="airtable");assert.ok(target);
  const selected=visible().filter({hasText:target.testId}).getByRole("link");
  await selected.focus();await page.keyboard.press("Enter");assert.ok(await detail.isVisible());assert.ok(await detailHeading.evaluate(node=>document.activeElement===node));
  assert.equal(await selected.getAttribute("aria-current"),"location");
  assert.equal(await page.locator("#catalog-detail-name").textContent(),target.displayName);
  assert.equal(await page.locator("#catalog-detail-manifest").textContent(),target.manifestId);
  assert.equal(await page.locator("#catalog-detail-test").textContent(),target.testId);
  assert.equal(new URL(page.url()).hash,"#"+target.testId);
  assert.equal(await selected.getAttribute("href"),"#"+target.testId);
  assert.ok(await selected.evaluate(node=>{
    const style=getComputedStyle(node),rgb=value=>value.match(/[\d.]+/g).slice(0,3).map(v=>Number(v)/255);
    const lum=value=>rgb(value).map(x=>x<=.04045?x/12.92:((x+.055)/1.055)**2.4).reduce((sum,x,i)=>sum+x*[.2126,.7152,.0722][i],0);
    const a=lum(style.color),b=lum(style.backgroundColor);
    return (Math.max(a,b)+.05)/(Math.min(a,b)+.05)>=4.5&&style.textDecorationLine.includes("underline");
  }));
  await page.keyboard.press("Escape");assert.ok(!(await detail.isVisible()));assert.ok(await selected.evaluate(node=>document.activeElement===node));
  assert.equal(new URL(page.url()).hash,"");
  assert.equal(await search.inputValue(),"airtable");
  await page.keyboard.press("Enter");assert.ok(await detail.isVisible());await search.fill("Google Drive");assert.ok(!(await detail.isVisible()));
  assert.equal(await page.locator("#catalog-detail-name").textContent(),"");assert.equal(await page.locator("#catalog-detail-manifest").textContent(),"");assert.equal(await page.locator("#catalog-detail-test").textContent(),"");
  assert.equal(new URL(page.url()).hash,"");
  const firstId=expected[0].testId,lastId=expected.at(-1).testId;
  await page.goto(route+"#"+lastId);
  await page.waitForFunction(id=>document.getElementById("catalog-detail-test").textContent===id&&document.activeElement?.id==="catalog-detail-heading",lastId);
  assert.deepEqual(await records(),expected.slice((pageCount-1)*pageSize));
  assert.equal(await search.inputValue(),"");
  assert.ok(await detailHeading.evaluate(node=>document.activeElement===node));
  await page.reload();
  await page.waitForFunction(id=>document.getElementById("catalog-detail-test").textContent===id&&document.activeElement?.id==="catalog-detail-heading",lastId);
  assert.ok(await detailHeading.evaluate(node=>document.activeElement===node));
  await page.evaluate(id=>{location.hash=id;},firstId);
  await page.waitForFunction(id=>document.getElementById("catalog-detail-test").textContent===id&&document.activeElement?.id==="catalog-detail-heading",firstId);
  assert.deepEqual(await records(),expected.slice(0,pageSize));
  await page.goBack();
  await page.waitForFunction(id=>document.getElementById("catalog-detail-test").textContent===id&&document.activeElement?.id==="catalog-detail-heading",lastId);
  await page.goForward();
  await page.waitForFunction(id=>document.getElementById("catalog-detail-test").textContent===id&&document.activeElement?.id==="catalog-detail-heading",firstId);
  assert.ok(await detailHeading.evaluate(node=>document.activeElement===node));
  await page.locator("#catalog-close-detail").press("Enter");
  assert.equal(new URL(page.url()).hash,"");
  assert.ok(await visible().first().getByRole("link").evaluate(node=>node===document.activeElement));
  await page.mouse.move(0,0);
  assert.ok(await visible().first().getByRole("link").evaluate(node=>{
    const style=getComputedStyle(node),ordinary=getComputedStyle(node.closest("li").nextElementSibling.querySelector("a"));
    return style.backgroundColor===ordinary.backgroundColor&&style.borderColor===ordinary.borderColor;
  }),"Closed direct target must lose selection styling");
  assert.equal(await page.locator("#catalog-entries a[aria-current]").count(),0);
  await page.evaluate(id=>{
    const normal=window.requestAnimationFrame;
    window.requestAnimationFrame=function(callback){
      window.requestAnimationFrame=normal;
      window.releaseCatalogFocus=()=>callback(performance.now());
      return 0;
    };
    location.hash=id;
  },lastId);
  await page.waitForFunction(id=>document.getElementById("catalog-detail-test").textContent===id&&typeof window.releaseCatalogFocus==="function",lastId,{polling:50});
  await search.click();
  await page.evaluate(()=>window.releaseCatalogFocus());
  assert.ok(await search.evaluate(node=>node===document.activeElement));
  assert.equal(await page.locator("#catalog-detail-test").textContent(),lastId);
  await search.fill("airtable");
  await page.waitForFunction(()=>document.getElementById("catalog-search").value==="airtable"&&
    location.hash===""&&document.getElementById("catalog-detail").hidden&&
    !document.querySelector("#catalog-entries a[aria-current]")&&
    document.getElementById("catalog-detail-test").textContent==="");
  assert.deepEqual(await records(),expectedRows("airtable").slice(0,pageSize));
  assert.ok(await search.evaluate(node=>node===document.activeElement));
  assert.equal(await page.evaluate(()=>location.hash),"");
  assert.ok(!(await detail.isVisible()));
  for(const hash of ["#I-002-000","#i-002-001","#I-002-001-extra","#%49-002-001","#does-not-exist"]){
    await page.goto(route+hash);
    await page.waitForFunction(()=>document.getElementById("catalog-detail").hidden);
    assert.equal(await page.locator("#catalog-detail-test").textContent(),"");
    assert.equal(await page.locator("#catalog-entries a[aria-current]").count(),0);
  }
  await page.goto(route+"#"+firstId);
  await page.waitForFunction(id=>document.getElementById("catalog-detail-test").textContent===id&&document.activeElement?.id==="catalog-detail-heading",firstId);
  await next.press("Enter");
  assert.equal(new URL(page.url()).hash,"");
  assert.ok(!(await detail.isVisible()));
  assert.ok(await listHeading.evaluate(node=>node===document.activeElement));
  assert.deepEqual(await records(),expected.slice(pageSize,pageSize*2));
  await page.goto(route+"#"+lastId);
  await page.waitForFunction(id=>document.getElementById("catalog-detail-test").textContent===id&&document.activeElement?.id==="catalog-detail-heading",lastId);
  await page.locator(".skip-link").focus();await page.keyboard.press("Enter");
  await page.waitForFunction(()=>location.hash==="#main"&&document.getElementById("catalog-detail").hidden);
  assert.ok(await page.locator("#main").evaluate(node=>node===document.activeElement));
  const layouts=[];
  for(const width of [320,390,1440]){
    await page.setViewportSize({width,height:844});await search.fill("");await search.focus();await page.keyboard.press("Tab");
    const first=visible().first().getByRole("link");assert.ok(await first.evaluate(node=>document.activeElement===node));
    await page.keyboard.press("Enter");assert.ok(await detail.isVisible());assert.ok(await detailHeading.evaluate(node=>document.activeElement===node));
    const layout=await page.evaluate(()=>({width:innerWidth,scrollWidth:document.documentElement.scrollWidth}));layouts.push(layout);
    assert.ok(layout.scrollWidth<=layout.width,JSON.stringify(layout));
    if(width===390&&process.env.SCREENSHOT_DIR)await page.screenshot({path:join(process.env.SCREENSHOT_DIR,"catalog-mobile-390.png")});
    await page.keyboard.press("Escape");assert.ok(await first.evaluate(node=>document.activeElement===node));
  }
  await page.setViewportSize({width:320,height:700});
  await page.evaluate(()=>{document.documentElement.style.fontSize="200%";});
  const scaled=await page.evaluate(()=>({width:innerWidth,scrollWidth:document.documentElement.scrollWidth,font:getComputedStyle(document.documentElement).fontSize}));
  assert.equal(scaled.font,"32px");assert.ok(scaled.scrollWidth<=scaled.width,JSON.stringify(scaled));
  await search.focus();await page.keyboard.press("Tab");await page.keyboard.press("Enter");assert.ok(await detailHeading.evaluate(node=>document.activeElement===node));
  const scaledDetail=await page.evaluate(()=>({width:innerWidth,scrollWidth:document.documentElement.scrollWidth}));assert.ok(scaledDetail.scrollWidth<=scaledDetail.width,JSON.stringify(scaledDetail));
  await page.keyboard.press("Escape");await page.evaluate(()=>{document.documentElement.style.fontSize="";});
  await page.emulateMedia({colorScheme:"dark"});assert.equal(await page.evaluate(()=>getComputedStyle(document.documentElement).getPropertyValue("--canvas").trim().toLowerCase()),"#141b1c");
  assert.deepEqual(await page.evaluate(()=>({local:Object.keys(localStorage),session:Object.keys(sessionStorage)})),{local:[],session:[]});
  await page.getByRole("link",{name:"Return to setup",exact:true}).focus();await page.keyboard.press("Enter");await page.waitForURL(base+"/");
  assert.ok(await page.getByRole("heading",{name:"Your work. Your workspace."}).isVisible());
  assert.deepEqual(external,[]);assert.deepEqual(errors,[]);
  process.stdout.write(JSON.stringify({actualIndexedRows:found.length,pageCount,layouts,scaled,scaledDetail})+"\n");
  process.stdout.write("Actual Chromium: canonical indexed data, every page, literal search parity, exact inspect, focus restore, phone and desktop reflow, no external requests or account action.\n");
}finally{try{await browser?.close();}finally{if(server.exitCode===null&&server.signalCode===null)server.kill("SIGTERM");}}
