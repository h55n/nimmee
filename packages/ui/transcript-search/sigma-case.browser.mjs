import assert from 'node:assert/strict';
import {startPreview} from './preview.mjs';
if(!process.env.PLAYWRIGHT_MODULE||!process.env.CHROMIUM_PATH)throw new Error('Use an independently installed Playwright module and sandbox-capable Chromium executable.');
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE),preview=await startPreview();let browser;
try{
  browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH,headless:true,chromiumSandbox:true,args:['--disable-background-networking','--disable-component-update','--disable-dev-shm-usage','--disable-gpu','--renderer-process-limit=2']});
  const context=await browser.newContext({viewport:{width:390,height:844},reducedMotion:'reduce'}),page=await context.newPage(),external=[],errors=[];
  page.setDefaultTimeout(3500);page.on('pageerror',()=>errors.push('Page error'));
  await context.route('**/*',route=>{if(new URL(route.request().url()).origin===new URL(preview.url).origin)return route.continue();external.push('Non-preview request');return route.abort();});
  await page.goto(preview.url);
  const transcript=page.getByRole('region',{name:'Conversation messages'}),recent=transcript.locator('[data-message-id=design-greek]'),old=transcript.locator('[data-message-id=design-greek-old]');
  await recent.waitFor();await page.getByRole('button',{name:'Find in thread',exact:true}).click();
  const finder=page.getByRole('search',{name:'Find in this thread'}),input=finder.getByRole('searchbox',{name:'Find in this thread'}),status=finder.getByRole('status');
  const selected=transcript.locator('mark[aria-current]');
  async function state(){return {query:await input.inputValue(),status:await status.textContent(),marks:await transcript.locator('mark').allTextContents(),selected:await selected.count()===1?await selected.textContent():null,selectedMessage:await selected.count()===1?await selected.evaluate(el=>el.closest('article')?.dataset.messageId??null):null};}
  const variants=[];for(const query of ['ΟΣ','ος','οσ']){await input.fill(query);variants.push(await state());}
  assert.equal(await recent.textContent(),'🔎 ΟΣ / ος / οσ.');
  await input.fill('ΟΣ');const before=await state();
  await finder.getByRole('button',{name:'Search older messages'}).click();await old.waitFor();
  assert.equal(await old.textContent(),'📜 ος.');const paginated=await state();
  await input.focus();await page.keyboard.press('Shift+Enter');const previous=await state();
  await page.keyboard.press('Enter');const next=await state();
  await page.keyboard.press('Enter');const following=await state();
  const singles=[];for(const query of ['Σ','σ','ς']){await input.fill(query);singles.push(await state());}
  assert.equal(await recent.textContent(),'🔎 ΟΣ / ος / οσ.');assert.equal(await old.textContent(),'📜 ος.');
  await input.fill('ΟΣ');await page.getByRole('button',{name:'Review notes',exact:true}).click();await transcript.locator('[data-message-id=review1]').waitFor();
  const review={query:await input.inputValue(),marks:await transcript.locator('mark').count(),recent:await recent.count(),old:await old.count()};
  await page.getByRole('button',{name:'Design notes',exact:true}).click();await recent.waitFor();const restored=await state();
  await page.getByRole('button',{name:'Separate workspace',exact:true}).click();await transcript.locator('[data-message-id=other1]').waitFor();
  const separate={query:await input.inputValue(),marks:await transcript.locator('mark').count(),recent:await recent.count(),old:await old.count()};
  assert.deepEqual(external,[]);assert.deepEqual(errors,[]);
  const actual={variants,before,paginated,previous,next,following,singles,review,restored,separate};
  process.stdout.write(JSON.stringify({actualGreekSigmaSearch:actual})+'\n');
  const loaded=query=>({query,status:'Match 1 of 3 in loaded history.',marks:['ΟΣ','ος','οσ'],selected:'ΟΣ',selectedMessage:'design-greek'});
  const full=(index,selected)=>({query:'ΟΣ',status:'Match '+index+' of 4.',marks:['ος','ΟΣ','ος','οσ'],selected,selectedMessage:index===1?'design-greek-old':'design-greek'});
  const single=query=>({query,status:'Match 1 of 4.',marks:['ς','Σ','ς','σ'],selected:'ς',selectedMessage:'design-greek-old'});
  const empty={query:'',marks:0,recent:0,old:0};
  assert.deepEqual(actual,{variants:['ΟΣ','ος','οσ'].map(loaded),before:loaded('ΟΣ'),paginated:full(2,'ΟΣ'),previous:full(1,'ος'),next:full(2,'ΟΣ'),following:full(3,'ος'),singles:['Σ','σ','ς'].map(single),review:empty,restored:loaded('ΟΣ'),separate:empty});
}finally{try{await browser?.close();}finally{await preview.close();}}
