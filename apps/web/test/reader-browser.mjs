import assert from "node:assert/strict";
import {mkdtempSync,readFileSync,writeFileSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {brokerFixture,record,request} from "../../local/transcript-export/fixture.ts";
import {exportTranscript} from "../../local/transcript-export/export.ts";

const {chromium} = await import(process.env.PLAYWRIGHT_MODULE ?? "playwright");
const base = "http://127.0.0.1:" + Number(process.env.PORT ?? 4175);
const sample = Array.from({length:51}, (_, i) => record(i + 1, {
  author: i===44 ? "ΝΙΚΟΣ ﬃ" : record(i+1).author,
  text: i === 44 ? "Check the launch notes for Friday. <img src=outside> e\u0301 É ﬃ ㄱㅏ ΟΣ/ος/οσ 👩‍💻 " + "z ".repeat(65) :
    i % 2 ? "The next review is scheduled for Friday." : "Which items need a second review?",
  attachments: i === 44 ? [{name:"notes.txt",size:128,mediaType:"text/plain"}] : []
}));
const data = Buffer.from((await exportTranscript(request,brokerFixture(sample).broker)).bytes);
const browser = await chromium.launch({chromiumSandbox:true,executablePath:process.env.CHROMIUM_PATH,headless:true,
  args:["--disable-background-networking","--disable-component-update","--disable-dev-shm-usage","--disable-gpu","--renderer-process-limit=2"]});
try {
  for (const width of [390,1440,320]) {
    const page = await browser.newPage({viewport:{width,height:900}, colorScheme:width===390?"dark":"light"});
    page.setDefaultTimeout(5000);
    const errors=[], requests=[], outside=[];
    page.on("pageerror", e=>errors.push(e.message));
    await page.route("**/*", route=>{if(new URL(route.request().url()).origin===base)return route.continue();outside.push(route.request().method());return route.abort();});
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
    assert.deepEqual(await rows.locator(".message mark").allTextContents(),["launch notes"]);
    assert.equal(await rows.locator(".message").textContent(),sample[44].text);
    for (const [needle,expected] of [["é",["e\u0301","É"]],["fi",["ﬃ"]],["가",["ㄱㅏ"]],["οσ",["ΟΣ","ος","οσ"]],["💻",["👩‍💻"]],["<img",["<img"]]]) {
      await query.fill(needle);
      assert.equal(await rows.count(),1);
      assert.deepEqual(await rows.locator(".message mark").allTextContents(),expected);
      assert.equal(await rows.locator(".message").textContent(),sample[44].text);
      assert.equal(await rows.locator("img").count(),0);
      assert.ok(await query.evaluate(el=>document.activeElement===el));
    }
    await query.fill("z");
    assert.equal(await rows.locator(".message mark").count(),64);
    assert.match(await page.locator("#results").textContent(),/Some matches are not highlighted/);
    assert.equal(await rows.locator(".message").textContent(),sample[44].text);
    assert.ok(await rows.locator(".message mark").first().evaluate(el=>{
      const rgb=value=>value.match(/[\d.]+/g).slice(0,3).map(v=>Number(v)/255);
      const lum=value=>rgb(value).map(x=>x<=.04045?x/12.92:((x+.055)/1.055)**2.4).reduce((sum,x,i)=>sum+x*[.2126,.7152,.0722][i],0);
      const style=getComputedStyle(el),a=lum(style.color),b=lum(style.backgroundColor);
      return (Math.max(a,b)+.05)/(Math.min(a,b)+.05)>=4.5 && style.textDecorationLine.includes("underline");
    }));
    await query.fill("launch notes");
    assert.doesNotMatch(await page.locator("#results").textContent(),/Some matches are not highlighted/);
    const authorFilter=page.locator("#authorFilter");
    await authorFilter.fill("νικοσ");
    assert.deepEqual(await rows.locator("bdi mark").allTextContents(),["ΝΙΚΟΣ"]);
    assert.equal(await rows.locator(".byline bdi").textContent(),sample[44].author);
    await query.fill("");
    assert.equal(await rows.locator(".message mark").count(),0);
    assert.equal(await rows.count(),1);
    await authorFilter.fill("");
    await query.fill("νικοσ");
    assert.deepEqual(await rows.locator(".byline bdi mark").allTextContents(),["ΝΙΚΟΣ"]);
    await query.fill("launch notes");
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
    assert.deepEqual(await rows.locator(".message mark").allTextContents(),["launch notes"]);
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
    if (width === 1440 || width === 320) {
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
    assert.deepEqual(outside,[]);
    assert.deepEqual(errors,[]);
    await page.close();
    console.log("Reader passed at",width);
  }
  await exerciseExcerpt(browser);
} finally {
  await browser.close();
}

async function excerptLayout(page, scale, review) {
  await page.evaluate(scale=>{document.documentElement.style.fontSize=scale===2?"200%":"";},scale);
  const metrics=await page.evaluate(review=>{
    const color = value => value.match(/[\d.]+/g)?.slice(0,3).map(x=>Number(x)/255);
    function luminance(value) {
      const [r,g,b]=color(value).map(c=>c<=.04045?c/12.92:((c+.055)/1.055)**2.4);
      return .2126*r+.7152*g+.0722*b;
    }
    function bg(element) {
      for(let e=element;e;e=e.parentElement){
        const c=getComputedStyle(e).backgroundColor;
        if(c!=="rgba(0, 0, 0, 0)"&&c!=="transparent")return c;
      }
      return "rgb(255,255,255)";
    }
    function ratio(f,b){
      const ns=[luminance(f),luminance(b)].sort((a,b)=>b-a);return (ns[0]+.05)/(ns[1]+.05);
    }
    const visible=e=>!e.closest("[hidden]")&&e.getBoundingClientRect().height>0;
    const root=review?document.getElementById("excerpt-review"):document.getElementById("browse");
    const controls=[...root.querySelectorAll("button, .excerpt-choice, .review-confirm")].filter(visible);
    const tested=review?[root.querySelector(".excerpt-preview"),root.querySelector(".review-notice"),root.querySelector(".review-counts"),root.querySelector("#review-back")]:[root.querySelector("#selection-status"),root.querySelector(".excerpt-choice"),root.querySelector("#review-selection")];
    const rem=parseFloat(getComputedStyle(document.documentElement).fontSize),style=getComputedStyle(document.body);
    return {
      font:rem, left:parseFloat(style.paddingLeft),right:parseFloat(style.paddingRight),
      fit:document.documentElement.scrollWidth<=innerWidth && [...root.querySelectorAll("pre,button,.excerpt-choice,.review-confirm")].filter(visible).every(e=>e.scrollWidth<=e.clientWidth+1),
      targets:controls.every(e=>e.getBoundingClientRect().height>=44),
      contrasts:tested.filter(e=>e&&visible(e)&&!e.disabled).map(e=>ratio(getComputedStyle(e).color,bg(e)))
    };
  },review);
  assert.equal(metrics.font,scale===2?32:16);
  assert.equal(metrics.left,Math.max(47,metrics.font));
  assert.equal(metrics.right,Math.max(19,metrics.font));
  assert.ok(metrics.fit&&metrics.targets,JSON.stringify(metrics));
  assert.ok(metrics.contrasts.every(value=>value>=4.5),JSON.stringify(metrics));
}
async function exerciseExcerpt(browser) {
  const directory=mkdtempSync(join(tmpdir(),"nimmee-reader-excerpt-browser-"));
  const sourceFile=join(directory,"synthetic-source.json");
  const otherFile=join(directory,"synthetic-other.json");
  const boundFile=join(directory,"synthetic-bound.json");
  const textOne="SELECTED ONE <script>literal</script>\r\nLine\\A\u202e\u2028\t 😀  \n";
  const textTwentyOne="SELECTED TWENTY ONE";
  const textFortyFive="SELECTED FORTY FIVE: launch notes <img src=outside>";
  const records=Array.from({length:51},(_,i)=>record(i+1,{
    id:"synthetic-private-id-"+(i+1),
    author:i===0?"Reader & Studio":i%2?"Assistant":"Reader",
    text:i===0?textOne:i===20?textTwentyOne:i===44?textFortyFive:"UNSELECTED BODY "+(i+1),
    attachments:i===44?[{name:"OMIT-ATTACHMENT-NAME.txt",mediaType:"text/plain",size:5}]:[]
  }));
  const source=Buffer.from((await exportTranscript(request,brokerFixture(records).broker)).bytes);
  const replacement=Buffer.from((await exportTranscript(request,brokerFixture([record(1,{text:"Other synthetic transcript"})]).broker)).bytes);
  const bound=Buffer.from((await exportTranscript(request,brokerFixture(Array.from({length:101},(_,i)=>record(i+1))).broker)).bytes);
  writeFileSync(sourceFile,source);
  writeFileSync(otherFile,replacement);
  writeFileSync(boundFile,bound);
  try{
    for (const width of [320,390,1440]) for (const colorScheme of ["light","dark"]) {
      const context=await browser.newContext({viewport:{width,height:900},colorScheme,acceptDownloads:true,reducedMotion:"reduce"});
      const page=await context.newPage();
      try{
        const devtools=await context.newCDPSession(page);
        await devtools.send("Emulation.setSafeAreaInsetsOverride",{insets:{left:47,right:19,top:7,bottom:13}});
        const errors=[],network=[],outside=[],downloads=[];
        page.on("pageerror",error=>errors.push(error.message));
        page.on("download",download=>downloads.push(download));
        await page.route("**/*",route=>{
          if(new URL(route.request().url()).origin===base)return route.continue();
          outside.push("Outside reader origin");return route.abort();
        });
        await page.goto(base);
        await page.getByRole("link",{name:"Read a saved transcript"}).click();
        await page.waitForLoadState("load");
        page.on("request",r=>{if(/^https?:/.test(r.url()))network.push(r.method());});
        const pick=async path=>{
          const pending=page.waitForEvent("filechooser");
          await page.locator("#choose").press("Enter");
          await (await pending).setFiles(path);
        };
        await page.evaluate(()=>{
          const create=URL.createObjectURL;
          const release=URL.revokeObjectURL;
          window.readerCreatedUrls=0;
          window.readerRevokedUrls=0;
          URL.createObjectURL=function(blob){window.readerCreatedUrls++;return create.call(URL,blob);};
          URL.revokeObjectURL=function(url){window.readerRevokedUrls++;return release.call(URL,url);};
        });
        await pick(sourceFile);
        await page.locator("#reader").waitFor();
        const rows=page.locator("#messages li"), query=page.locator("#query");
        const selection=page.locator("#selection-status");
        await page.locator("#select-mode").press("Enter");
        const first=page.getByRole("checkbox",{name:/Select message 1 Reader & Studio Member/});
        assert.equal(await first.count(),1);
        assert.ok(await first.evaluate(el=>el===document.activeElement));
        await page.keyboard.press("Space");
        assert.ok(await first.isChecked());
        assert.match(await selection.innerText(),/^1 message selected/);
        await page.evaluate(()=>{
          window.oldExcerptRow=document.querySelector("#messages li");
          window.oldExcerptButton=document.getElementById("review-selection");
        });
        await page.locator("#next").press("Enter");
        assert.equal(await page.locator("#page").innerText(),"2 / 3");
        await page.getByRole("checkbox",{name:/Select message 21 /}).check();
        assert.match(await selection.innerText(),/^2 messages selected · 1 outside this page · 0 outside filters/);
        await query.fill("launch notes");
        assert.equal(await rows.count(),1);
        assert.match(await selection.innerText(),/^2 messages selected · 2 outside this page · 2 outside filters/);
        await page.getByRole("button",{name:"Show in conversation"}).press("Enter");
        assert.equal(await rows.count(),11);
        assert.equal(await page.locator("#position").innerText(),"Match 1 of 1");
        await page.getByRole("checkbox",{name:/Select message 45 /}).check();
        assert.match(await selection.innerText(),/^3 messages selected · 2 outside this page · 2 outside filters/);
        for(const scale of [1,2])await excerptLayout(page,scale,false);
        await excerptLayout(page,1,false);
        assert.ok(await page.evaluate(()=>document.querySelectorAll("#messages img, #messages script").length===0));
        if(process.env.READER_EXCERPT_EVIDENCE&&width===390&&colorScheme==="light"){
          await page.evaluate(()=>window.scrollTo(0,0));
          await page.screenshot({path:join(process.env.READER_EXCERPT_EVIDENCE,"excerpt-browse-light-390.png"),fullPage:true});
        }
        await page.locator("#review-selection").focus();
        const scroll=await page.evaluate(()=>{window.scrollTo(0,Math.min(410,document.documentElement.scrollHeight-innerHeight));return window.scrollY;});
        await page.keyboard.press("Enter");
        const review=page.locator("#excerpt-review"),preview=page.locator("#review-text");
        await review.waitFor();
        assert.ok(await page.locator("#review-heading").evaluate(el=>el===document.activeElement));
        assert.ok(!(await page.locator("#browse").isVisible()));
        const exact=await preview.textContent();
        assert.match(exact,/Nimmee local transcript excerpt/);
        assert.match(exact,/Selected messages: 3/);
        assert.ok(exact.indexOf("SELECTED ONE")<exact.indexOf("SELECTED TWENTY ONE")&&exact.indexOf("SELECTED TWENTY ONE")<exact.indexOf("SELECTED FORTY FIVE"));
        assert.ok(exact.includes("Line\\\\A\\u{202E}\\u{2028}\\t 😀  \n  | \n"));
        assert.doesNotMatch(exact,/UNSELECTED BODY|synthetic-private-id-|OMIT-ATTACHMENT-NAME/);
        assert.equal(await review.locator("img,script").count(),0);
        const download=page.locator("#download-excerpt"),ack=page.locator("#ack-hidden");
        assert.ok(await download.isDisabled());
        assert.match(await ack.evaluate(el=>el.labels[0].innerText),/including 2 outside this page or current filters/);
        await ack.focus();
        await page.keyboard.press("Space");
        assert.ok(await download.isEnabled());
        for(const scale of [1,2])await excerptLayout(page,scale,true);
        await excerptLayout(page,1,true);
        if(process.env.READER_EXCERPT_EVIDENCE&&((width===390&&colorScheme==="light")||(width===1440&&colorScheme==="dark"))){
          await page.evaluate(()=>window.scrollTo(0,0));
          await page.screenshot({path:join(process.env.READER_EXCERPT_EVIDENCE,"excerpt-review-"+colorScheme+"-"+width+".png"),fullPage:true});
        }
        await page.evaluate(()=>{window.oldExcerptDownload=document.getElementById("download-excerpt");});
        const captured=page.waitForEvent("download");
        await download.press("Enter");
        const result=await captured;
        assert.equal(result.suggestedFilename(),"nimmee-transcript-excerpt.txt");
        assert.equal(await result.failure(),null);
        assert.deepEqual(readFileSync(await result.path()),Buffer.from(exact,"utf8"));
        assert.deepEqual(readFileSync(sourceFile),source);
        assert.equal(await page.locator("#download-status").innerText(),"Download requested. Check your browser's downloads.");
        assert.ok(await download.isDisabled());
        await page.locator("#review-back").press("Enter");
        assert.ok(await page.locator("#browse").isVisible());
        assert.equal(await query.inputValue(),"launch notes");
        assert.equal(await page.locator("#position").innerText(),"Match 1 of 1");
        assert.equal(await page.locator("#page").innerText(),"3 / 3");
        assert.ok(await page.locator("#review-selection").evaluate(el=>el===document.activeElement));
        assert.ok(Math.abs(await page.evaluate(()=>window.scrollY)-scroll)<=1);
        await page.evaluate(()=>{
          const old=window.oldExcerptRow;
          document.getElementById("messages").append(old);
          old.querySelector("input[data-excerpt-choice]").click();
          old.remove();
          const stale=window.oldExcerptButton;
          document.getElementById("selection-controls").append(stale);
          stale.click();
          stale.remove();
        });
        assert.match(await selection.innerText(),/^3 messages selected/);
        assert.ok(!(await review.isVisible()));
        await page.locator("#review-selection").press("Enter");
        assert.ok(await page.locator("#download-excerpt").isDisabled());
        await page.evaluate(()=>{
          const old=window.oldExcerptDownload;
          old.disabled=false;
          document.getElementById("excerpt-review").append(old);
          old.click();
          old.remove();
        });
        assert.equal(await page.evaluate(()=>window.readerCreatedUrls),1);
        assert.equal(downloads.length,1);
        assert.ok(!(await page.locator("#ack-hidden").isChecked()));
        await page.locator("#ack-hidden").check();
        await page.evaluate(()=>{
          window.savedCreate=URL.createObjectURL;
          URL.createObjectURL=()=>{throw Error("Synthetic unsupported download")};
        });
        await page.locator("#download-excerpt").press("Enter");
        assert.match(await page.locator("#download-status").innerText(),/^Could not request a local download/);
        assert.ok(await page.locator("#download-excerpt").isDisabled());
        await page.evaluate(()=>{URL.createObjectURL=window.savedCreate;});
        await pick(otherFile);
        await page.getByText("Other synthetic transcript",{exact:true}).waitFor();
        assert.ok(!(await review.isVisible()));
        assert.equal(await page.locator("#review-text").count(),0);
        assert.ok(!(await selection.isVisible()));
        assert.ok(!(await page.locator("#messages").innerText()).includes("SELECTED ONE"));
        await page.evaluate(()=>{window.dispatchEvent(new PageTransitionEvent("pageshow",{persisted:true}));});
        assert.equal(await rows.count(),0);
        assert.ok(!(await page.locator("#reader").isVisible()));
        assert.equal(await query.inputValue(),"");
        await page.evaluate(()=>{
          window.originalRead=File.prototype.arrayBuffer;
          File.prototype.arrayBuffer=function(){
            const chosen=this;
            return new Promise(resolve=>{window.releaseReader=()=>window.originalRead.call(chosen).then(resolve);});
          };
        });
        await pick(sourceFile);
        await page.getByText("Reading on this device…",{exact:true}).waitFor();
        await page.locator("#close").click();
        await page.evaluate(async()=>{await window.releaseReader();File.prototype.arrayBuffer=window.originalRead;});
        assert.ok(!(await page.locator("#reader").isVisible()));
        assert.equal(await rows.count(),0);
        if(width===1440&&colorScheme==="light"){
          await pick(boundFile);
          await page.locator("#reader").waitFor();
          await page.locator("#select-mode").press("Enter");
          for(let n=0;n<5;n++){
            await page.locator("#messages input[data-excerpt-choice]").evaluateAll(choices=>choices.forEach(choice=>choice.click()));
            await page.locator("#next").press("Enter");
          }
          await page.locator("#messages input[data-excerpt-choice]").first().click();
          assert.match(await selection.innerText(),/^100 messages selected/);
          assert.ok(await page.locator("#selection-error").isVisible());
          assert.ok(!(await page.locator("#messages input[data-excerpt-choice]").first().isChecked()));
          await page.locator("#review-selection").press("Enter");
          await page.locator("#close").click();
          assert.equal(await page.locator("#review-text").count(),0);
          assert.ok(!(await page.locator("#reader").isVisible()));
        }
        assert.deepEqual(readFileSync(sourceFile),source);
        assert.equal(await page.evaluate(()=>window.readerCreatedUrls),1);
        assert.equal(await page.evaluate(()=>window.readerRevokedUrls),1);
        assert.equal(downloads.length,1);
        assert.deepEqual(network,[]);
        assert.deepEqual(outside,[]);
        assert.deepEqual(errors,[]);
        console.log("Actual reviewed excerpt picker/download/layout passed at "+width+" "+colorScheme+" 100% and 200%");
      }finally{await context.close();}
    }
  }finally{rmSync(directory,{recursive:true,force:true});}
}
