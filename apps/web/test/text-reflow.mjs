import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
if(!process.env.PLAYWRIGHT_MODULE||!process.env.CHROMIUM_PATH)throw new Error('Use independently installed Playwright and sandbox-capable Chromium.');
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE);
const port=Number(process.env.TEXT_REFLOW_PORT??4187);if(!Number.isSafeInteger(port)||port<1024||port>65535)throw new Error('Invalid test port.');
const base='http://127.0.0.1:'+port;
const server=spawn(process.execPath,[fileURLToPath(new URL('../server.mjs',import.meta.url))],{env:{...process.env,PORT:String(port)},stdio:['ignore','pipe','pipe']});
let browser;const external=[],errors=[],results=[];
const cases=[{name:'desktop-default',width:1440,height:900,scale:100},{name:'mobile-320-default',width:320,height:568,scale:100},{name:'mobile-390-default',width:390,height:700,scale:100},{name:'mobile-320-200',width:320,height:568,scale:200},{name:'mobile-390-200',width:390,height:700,scale:200}];
const draftText='Keep this sample draft.';
try{
  await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(new Error('Preview server did not start.')),5000);server.stdout.on('data',chunk=>{if(String(chunk).includes(base)){clearTimeout(timer);resolve();}});server.once('error',error=>{clearTimeout(timer);reject(error);});server.once('exit',code=>{clearTimeout(timer);reject(new Error('Preview server exited: '+code));});});
  browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH,headless:true,chromiumSandbox:true,args:['--disable-background-networking','--disable-component-update','--disable-dev-shm-usage','--disable-gpu','--renderer-process-limit=2']});
  const context=await browser.newContext({viewport:{width:1440,height:900},colorScheme:'light',reducedMotion:'reduce'});
  await context.route('**/*',route=>{if(new URL(route.request().url()).origin===base)return route.continue();external.push('Non-fixture request');return route.abort();});
  for(const testCase of cases){
    const page=await context.newPage();try{
      page.setDefaultTimeout(5000);page.on('pageerror',()=>errors.push('Page error'));
      await page.setViewportSize({width:testCase.width,height:testCase.height});await page.goto(base);
      const setup=page.getByRole('button',{name:/On this computer/});await setup.focus();await page.keyboard.press('Enter');
      const open=page.getByRole('button',{name:'Open workspace preview'});await open.focus();await page.keyboard.press('Enter');
      const heading=page.getByRole('heading',{name:'Studio planning'});await heading.waitFor();
      const dims=await page.evaluate(async scale=>{document.documentElement.style.fontSize=scale+'%';await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));return {rootPx:parseFloat(getComputedStyle(document.documentElement).fontSize),bodyPx:parseFloat(getComputedStyle(document.body).fontSize),width:innerWidth,height:innerHeight,deviceScale:devicePixelRatio};},testCase.scale);
      assert.equal(dims.rootPx,testCase.scale===200?32:16,'Harness failed to apply requested root text scale');assert.equal(dims.bodyPx,dims.rootPx,'Body did not inherit text scale');assert.equal(dims.width,testCase.width);assert.equal(dims.height,testCase.height);
      async function observe(){return page.evaluate(()=>{
        function metrics(el){
          if(!el)return null;const r=el.getBoundingClientRect(),css=getComputedStyle(el);let left=0,top=0,right=innerWidth,bottom=innerHeight;
          for(let p=el.parentElement;p;p=p.parentElement){const s=getComputedStyle(p),b=p.getBoundingClientRect();if(['hidden','clip','auto','scroll'].includes(s.overflowX)){left=Math.max(left,b.left+p.clientLeft);right=Math.min(right,b.left+p.clientLeft+p.clientWidth);}if(['hidden','clip','auto','scroll'].includes(s.overflowY)){top=Math.max(top,b.top+p.clientTop);bottom=Math.min(bottom,b.top+p.clientTop+p.clientHeight);}}
          const x=r.left+r.width/2,y=r.top+r.height/2,hit=x>=0&&x<innerWidth&&y>=0&&y<innerHeight?document.elementFromPoint(x,y):null;
          const paddingTop=parseFloat(css.paddingTop)||0,paddingBottom=parseFloat(css.paddingBottom)||0,paintedContentHeight=Math.max(0,Math.min(r.top+el.clientTop+el.clientHeight-paddingBottom,bottom)-Math.max(r.top+el.clientTop+paddingTop,top));
          return {id:el.id||null,label:el.getAttribute('aria-label')||null,tag:el.tagName,rect:{x:r.x,y:r.y,width:r.width,height:r.height},clientWidth:el.clientWidth,clientHeight:el.clientHeight,scrollWidth:el.scrollWidth,scrollHeight:el.scrollHeight,scrollTop:el.scrollTop,overflowX:css.overflowX,overflowY:css.overflowY,visibleWidth:Math.max(0,Math.min(r.right,right)-Math.max(r.left,left)),visibleHeight:Math.max(0,Math.min(r.bottom,bottom)-Math.max(r.top,top)),centerHit:!!hit&&el.contains(hit),paddingTop,paddingBottom,paintedContentHeight};
        }
        const transcript=document.querySelector('.transcript'),line=document.querySelector('.message p');const t=metrics(transcript);
        return {pageX:scrollX,pageY:scrollY,pageWidth:document.documentElement.scrollWidth,pageHeight:document.documentElement.scrollHeight,viewport:{width:innerWidth,height:innerHeight},workspace:metrics(document.querySelector('.workspace')),header:metrics(document.querySelector('.conversation-head')),transcript:t,composer:metrics(document.querySelector('#composer')),send:metrics(document.querySelector('#send-message')),active:metrics(document.activeElement),lineHeight:line?parseFloat(getComputedStyle(line).lineHeight):null,readableTranscriptHeight:t?Math.max(0,t.clientHeight-t.paddingTop-t.paddingBottom):0,paintedTranscriptHeight:t?t.paintedContentHeight:0};
      });}
      const initial=await observe();
      const field=page.getByRole('textbox',{name:'Preview message'});await field.focus();await page.keyboard.type(draftText);const typed=await field.inputValue();
      await heading.focus();const traversed=[];let atTranscript=null,atEnd=null,atHome=null,atComposer=null,atSend=null;
      for(let i=0;i<12;i++){
        await page.keyboard.press('Tab');const value=await observe();traversed.push(value.active);
        if(value.active?.label==='Conversation history'&&!atTranscript){atTranscript=value;await page.keyboard.press('End');atEnd=await observe();await page.keyboard.press('Home');atHome=await observe();}
        if(value.active?.id==='composer'&&!atComposer)atComposer=value;
        if(value.active?.id==='send-message'){atSend=value;break;}
      }
      const final=await observe();const retained=await field.inputValue();
      results.push({case:testCase,dims,initial,typed,retained,traversed,atTranscript,atEnd,atHome,atComposer,atSend,final});
    }finally{await page.close();}
  }
  assert.deepEqual(external,[]);assert.deepEqual(errors,[]);
  const findings=results.map(r=>{
    const t=r.atTranscript,readable=!!t&&Number.isFinite(t.lineHeight)&&t.readableTranscriptHeight>=t.lineHeight&&t.paintedTranscriptHeight>=t.lineHeight;
    const keyboardComposer=!!r.atComposer?.active?.centerHit,keyboardSend=!!r.atSend?.active?.centerHit;
    const noHorizontal=r.initial.pageWidth<=r.case.width+1&&r.final.pageWidth<=r.case.width+1;
    return {case:r.case.name,readable,keyboardComposer,keyboardSend,noHorizontal,draftRetained:r.typed===draftText&&r.retained===draftText,desktopDocumentFits:r.case.name!=='desktop-default'||r.initial.pageHeight<=r.case.height+1};
  });
  process.stdout.write(JSON.stringify({findings,observations:results},null,2)+'\n');
  for(const f of findings){assert.ok(f.readable&&f.keyboardComposer&&f.keyboardSend&&f.noHorizontal&&f.draftRetained&&f.desktopDocumentFits,JSON.stringify(f));}
}finally{try{await browser?.close();}finally{server.kill('SIGTERM');}}
