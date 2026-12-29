import assert from 'node:assert/strict';
import {startPreview} from './preview.mjs';
if(!process.env.PLAYWRIGHT_MODULE||!process.env.CHROMIUM_PATH)throw new Error('Use independently installed Playwright and sandbox-capable Chromium.');
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE);const preview=await startPreview();let browser;
const external=[],errors=[];
try{
  browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH,headless:true,chromiumSandbox:true,args:['--disable-background-networking','--disable-component-update','--disable-dev-shm-usage','--disable-gpu','--renderer-process-limit=2']});
  const context=await browser.newContext({viewport:{width:390,height:844},reducedMotion:'reduce'});
  const page=await context.newPage();page.setDefaultTimeout(5000);page.on('pageerror',()=>errors.push('Page error'));
  await context.route('**/*',route=>{if(new URL(route.request().url()).origin===new URL(preview.url).origin)return route.continue();external.push('Non-fixture request');return route.abort();});
  await page.goto(preview.url);await page.getByRole('button',{name:'Commands',exact:true}).waitFor();
  await page.evaluate(async()=>{
    const {createCommandPalette}=await import('/model.ts');const {mountCommandPalette}=await import('/view.ts');
    const region=document.createElement('section');region.id='sigma-test-surface';region.setAttribute('aria-label','Synthetic translated palette test');
    const count=document.createElement('output');count.id='sigma-test-dispatch-count';count.textContent='0';region.append(count);document.body.append(region);
    const scope={viewer:'translation-viewer',workspace:'translation-workspace',revision:'translation-revision',context:'translation-context'};
    const commands=[
      {id:'label',label:'ΟΣ',description:'Greek label',available:true,reason:''},
      {id:'description',label:'Greek note',description:'ΤΕΛΟΣ',available:true,reason:''},
      {id:'disabled',label:'Σήμα',description:'Unavailable choice',available:false,reason:'No selection'},
      {id:'accent',label:'Find café <literal>',description:'Search [.*]',available:true,reason:''},
    ];
    let calls=0;const model=createCommandPalette({current:()=>({scope,commands,shortcuts:true}),async dispatch(){count.textContent=String(++calls);throw new Error('Unexpected synthetic activation.');}});
    model.refresh();mountCommandPalette(region,model);
  });
  const region=page.locator('#sigma-test-surface'),trigger=region.getByRole('button',{name:'Commands',exact:true}),dialog=region.getByRole('dialog',{name:'Commands'}),field=dialog.getByRole('combobox',{name:'Filter commands'});
  const labels=()=>dialog.getByRole('option').locator('strong').allTextContents();
  const active=()=>field.evaluate(el=>document.getElementById(el.getAttribute('aria-activedescendant'))?.querySelector('strong')?.textContent??null);
  await trigger.focus();await page.keyboard.press('Enter');await dialog.waitFor();assert.equal(await field.evaluate(el=>document.activeElement===el),true);
  for(const query of ['Σ','σ','ς']){
    await field.fill(query);assert.deepEqual(await labels(),['ΟΣ','Greek note','Σήμα']);assert.equal(await active(),'ΟΣ');
    assert.equal(await dialog.getByRole('option',{name:/Σήμα/}).getAttribute('aria-disabled'),'true');
    await field.press('ArrowDown');assert.equal(await active(),'Greek note');await field.press('ArrowDown');assert.equal(await active(),'ΟΣ');
  }
  await field.fill('τελοσ');assert.deepEqual(await labels(),['Greek note']);assert.equal(await active(),'Greek note');
  await field.fill('Σ Greek');assert.deepEqual(await labels(),['ΟΣ','Greek note']);
  await field.fill('CAFE\u0301 [.*]');assert.deepEqual(await labels(),['Find café <literal>']);assert.equal(await dialog.locator('literal').count(),0);
  await field.press('Escape');await dialog.waitFor({state:'hidden'});assert.equal(await trigger.evaluate(el=>document.activeElement===el),true);
  assert.equal(await page.locator('#sigma-test-dispatch-count').textContent(),'0');assert.equal(await page.locator('#destination').textContent(),'No command opened.');
  assert.deepEqual(external,[]);assert.deepEqual(errors,[]);process.stdout.write('Actual sandboxed Chromium: sigma-equivalent literal label/description filters, disabled-row keyboard skip, NFC accents, literal metacharacters and zero dispatch passed.\n');
}finally{try{await browser?.close();}finally{await preview.close();}}
