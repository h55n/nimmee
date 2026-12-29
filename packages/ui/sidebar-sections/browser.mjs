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
  const nav=page.getByRole("navigation",{name:"Conversation sections"}),design=nav.getByRole("region",{name:"Design",exact:true}),ops=nav.getByRole("region",{name:"Operations"}),archive=nav.getByRole("region",{name:"Archive"});
  const names=section=>section.locator("li strong").allTextContents();
  const count=page.locator("#count");
  assert.deepEqual(await names(design),["Atlas <literal>","Planning room","Review room"]);
  assert.equal(await nav.locator("literal").count(),0);
  await design.getByRole("button",{name:"Collapse Design"}).click();
  assert.ok(await design.getByText("5 unread hidden",{exact:true}).isVisible());
  assert.equal(await design.getByRole("button",{name:"Expand Design"}).getAttribute("aria-expanded"),"false");
  assert.deepEqual(await names(design),[]);assert.equal(await count.textContent(),"Updates: 0");
  if(process.env.SCREENSHOT_DIR)await page.screenshot({path:join(process.env.SCREENSHOT_DIR,"mobile-390.png")});
  await design.getByRole("button",{name:"Expand Design"}).click();
  const down=design.getByRole("button",{name:"Move Atlas <literal> down",exact:true});
  await down.focus();await page.keyboard.press("Enter");
  await page.waitForFunction(()=>document.querySelector("#count")?.textContent==="Updates: 1");
  assert.deepEqual(await names(design),["Planning room","Atlas <literal>","Review room"]);
  assert.ok(await down.evaluate(el=>el===document.activeElement));
  let atlas=design.locator("li").filter({has:page.getByText("Atlas <literal>",{exact:true})});
  await atlas.focus();await page.keyboard.press("Alt+ArrowUp");
  await page.waitForFunction(()=>document.querySelector("#count")?.textContent==="Updates: 2");
  assert.deepEqual(await names(design),["Atlas <literal>","Planning room","Review room"]);
  const iris=ops.locator("li").filter({has:page.getByText("Iris",{exact:true})});
  async function visibleDrag(source,target){
    const viewport=page.viewportSize();assert.ok(viewport);
    const {width,height}=viewport;
    const point=async locator=>{
      const rect=await locator.boundingBox();assert.ok(rect);
      return {rect,x:rect.x+rect.width/2,y:rect.y+rect.height/2};
    };
    const visible=p=>p.x>=0&&p.x<width&&p.y>=0&&p.y<height;
    const hit=async(locator,p)=>locator.evaluate((el,{x,y})=>{
      const selected=document.elementFromPoint(x,y);return selected===el||el.contains(selected);
    },{x:p.x,y:p.y});
    const scroll=()=>page.evaluate(()=>window.scrollY);
    const clamp=(value,max)=>Math.max(2,Math.min(max-2,value));
    await source.scrollIntoViewIfNeeded();
    let a=await point(source),b=await point(target);
    const bothFit=Math.abs(a.y-b.y)<height-48;
    await page.evaluate(y=>window.scrollBy(0,y-innerHeight/2),bothFit?(a.y+b.y)/2:a.y);
    a=await point(source);b=await point(target);
    const initialScroll=await scroll(),requiresScroll=!visible(b);
    process.stdout.write(JSON.stringify({pointerGeometry:{viewport,source:a.rect,destination:b.rect,bothFit,initialScroll}})+"\n");
    assert.ok(visible(a)&&await hit(source,a),"Visible source must own the initial pointer hit");
    await source.evaluate(el=>{
      const proof={start:0,over:0,drop:0};globalThis.__nimmeeSidebarDragProof=proof;
      el.addEventListener("dragstart",event=>{if(event.isTrusted)proof.start++;},{capture:true,once:true});
    });
    await target.evaluate(el=>{
      const proof=globalThis.__nimmeeSidebarDragProof;
      el.addEventListener("dragover",event=>{if(event.isTrusted)proof.over++;},{capture:true});
      el.addEventListener("drop",event=>{if(event.isTrusted)proof.drop++;},{capture:true,once:true});
    });
    await page.mouse.move(a.x,a.y);await page.mouse.down();
    await page.mouse.move(clamp(a.x+8,width),clamp(a.y+6,height),{steps:3});
    await page.waitForFunction(()=>globalThis.__nimmeeSidebarDragProof.start===1);
    for(let phase=0;phase<12;phase++){
      b=await point(target);if(visible(b))break;
      assert.ok(b.x>=0&&b.x<width,"Destination must not overflow horizontally");
      const direction=b.y<0?-1:1,previous=await scroll();
      await page.mouse.move(clamp(b.x,width),direction<0?8:height-8,{steps:8});
      if(await scroll()===previous){
        await page.mouse.wheel(0,direction*Math.floor(height*0.45));
        await page.waitForFunction(({previous,direction})=>direction*(window.scrollY-previous)>0,{previous,direction});
      }
      const next=await scroll();assert.ok(direction*(next-previous)>0,"Held native drag must scroll toward the destination");
      process.stdout.write(JSON.stringify({heldScroll:{phase,previous,next}})+"\n");
    }
    await page.mouse.move(width/2,height/2,{steps:8});
    const settled=await target.evaluate(el=>new Promise((resolve,reject)=>{
      let previous="",stableSince=0,matches=0,frame=0;
      const timeout=setTimeout(()=>{
        cancelAnimationFrame(frame);reject(new Error("Held drag geometry did not settle within 3500ms"));
      },3500);
      function measure(now){
        if(!el.isConnected){clearTimeout(timeout);reject(new Error("Destination disappeared while dragging"));return;}
        const raw=el.getBoundingClientRect(),rect={x:raw.x,y:raw.y,width:raw.width,height:raw.height};
        const signature=JSON.stringify([window.scrollX,window.scrollY,innerWidth,innerHeight,rect.x,rect.y,rect.width,rect.height]);
        if(signature===previous)matches++;else{previous=signature;matches=0;stableSince=now;}
        if(matches>=3&&now-stableSince>=80){
          clearTimeout(timeout);
          const x=rect.x+rect.width/2,y=rect.y+rect.height/2,top=document.elementFromPoint(x,y);
          resolve({rect,x,y,scrollY:window.scrollY,hit:top===el||el.contains(top)});return;
        }
        frame=requestAnimationFrame(measure);
      }
      frame=requestAnimationFrame(measure);
    }));
    process.stdout.write(JSON.stringify({settledNativeDropGeometry:settled})+"\n");
    assert.ok(visible(settled)&&settled.hit,"Settled atomic destination point must own the hit");
    if(requiresScroll)assert.notEqual(await scroll(),initialScroll,"Off-screen destination required real held scrolling");
    await page.mouse.move(settled.x,settled.y,{steps:12});
    assert.ok(await hit(target,settled),"Actual moved pointer must still hit the intended destination");
    const terminal={x:clamp(settled.x+(settled.rect.width>4?1:0),width),y:clamp(settled.y+(settled.rect.height>4?1:0),height)};
    assert.ok(await hit(target,terminal),"Terminal point must hit the intended destination");
    await page.mouse.move(terminal.x,terminal.y);
    assert.ok(await hit(target,terminal),"Actual terminal pointer must still hit the intended destination");
    await page.mouse.up();
    const proof=await page.evaluate(()=>globalThis.__nimmeeSidebarDragProof);
    assert.equal(proof.start,1);assert.ok(proof.over>0,"Native trusted destination dragover required");assert.equal(proof.drop,1,"Native trusted destination drop required");
  }
  await visibleDrag(atlas.getByRole("img",{name:"Drag Atlas <literal>"}),iris.locator("strong"));
  await page.waitForFunction(()=>document.querySelector("#count")?.textContent==="Updates: 3");
  assert.deepEqual(await names(ops),["Atlas <literal>","Iris"]);
  assert.deepEqual(await names(design),["Planning room","Review room"]);
  atlas=ops.locator("li").filter({has:page.getByText("Atlas <literal>",{exact:true})});
  await atlas.getByLabel("Move Atlas <literal> to section").selectOption("archive");
  await atlas.getByRole("button",{name:"Move Atlas <literal> to selected section"}).click();
  await page.waitForFunction(()=>document.querySelector("#count")?.textContent==="Updates: 4");
  assert.deepEqual(await names(archive),["Atlas <literal>"]);
  await design.getByRole("button",{name:"Move Design section down"}).click();
  await page.waitForFunction(()=>document.querySelector("#count")?.textContent==="Updates: 5");
  assert.deepEqual(await nav.locator("h2").allTextContents(),["Operations","Design","Archive"]);
  await visibleDrag(design.getByRole("img",{name:"Drag Design section"}),ops.getByRole("heading",{name:"Operations"}));
  await page.waitForFunction(()=>document.querySelector("#count")?.textContent==="Updates: 6");
  assert.deepEqual(await nav.locator("h2").allTextContents(),["Design","Operations","Archive"]);
  await page.getByRole("button",{name:"Hold next update"}).click();
  await design.getByRole("button",{name:"Move Planning room down",exact:true}).click();
  assert.ok(await design.getByRole("button",{name:"Move Planning room down",exact:true}).isDisabled());
  assert.deepEqual(await names(design),["Planning room","Review room"]);
  await page.getByRole("button",{name:"Switch workspace"}).click();
  await page.getByRole("button",{name:"Complete held update"}).click();
  assert.deepEqual(await nav.locator("h2").allTextContents(),["Separate workspace"]);
  assert.equal(await count.textContent(),"Updates: 0");
  assert.equal(await nav.getByText("Planning room",{exact:true}).count(),0);
  await page.getByRole("button",{name:"Disconnect"}).click();assert.ok(await nav.getByText("No authorized sections.").isVisible());
  await page.getByRole("button",{name:"Reconnect"}).click();
  await page.getByRole("button",{name:"Switch workspace"}).click();
  for(const width of[320,390,768,1440]){
    await page.setViewportSize({width,height:820});
    assert.ok(await nav.getByRole("button",{name:"Collapse Design"}).isVisible());
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  }
  await page.emulateMedia({colorScheme:"dark"});assert.equal(await page.evaluate(()=>getComputedStyle(document.documentElement).getPropertyValue("--canvas").trim()),"#141B1C");
  if(process.env.SCREENSHOT_DIR)await page.screenshot({path:join(process.env.SCREENSHOT_DIR,"desktop-dark-1440.png")});
  const headers=await fetch(preview.url);assert.match(headers.headers.get("content-security-policy")??"",/connect-src 'none'/);
  assert.equal((await fetch(new URL("/SECURITY.md",preview.url))).status,404);
  assert.equal((await fetch(preview.url,{method:"POST"})).status,404);
  assert.deepEqual(external,[]);assert.deepEqual(errors,[]);
  process.stdout.write("Actual Chromium: collapse hidden unread, native keyboard reorder, focus, item and section pointer drag, non-drag cross-section, pending scope revoke, reconnect, 4 widths and dark passed.\n");
}finally{try{await browser?.close();}finally{await preview.close();}}
