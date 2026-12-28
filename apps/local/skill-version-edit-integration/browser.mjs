import assert from 'node:assert/strict';
import {statfsSync} from 'node:fs';
import {createFixture,owner,skill,agent,original,candidate} from './fixture.ts';
if(!process.env.PLAYWRIGHT_MODULE||!process.env.CHROMIUM_PATH)throw new Error('Use an independently installed Playwright module and sandbox-capable Chromium executable.');
const disk=statfsSync(process.cwd(),{bigint:true});if(disk.bavail*disk.bsize<3254779904n)throw new Error('Fixture disk reserve unavailable.');
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE);
const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH,headless:true,chromiumSandbox:true,args:['--disable-background-networking','--disable-component-update','--disable-dev-shm-usage','--disable-gpu','--renderer-process-limit=2']});
try{
  async function run(scenario){const f=createFixture();let host,context;
    try{host=await f.start();context=await browser.newContext({viewport:{width:390,height:844},reducedMotion:'reduce',extraHTTPHeaders:{'x-nimmee-fixture-session':host.session}});
      const external=[],errors=[],saves=[];await context.route('**/*',route=>{if(new URL(route.request().url()).origin===host.url)return route.continue();external.push('Non-fixture request');return route.abort();});
      const page=await context.newPage();page.setDefaultTimeout(5000);page.on('pageerror',()=>errors.push('Page error'));page.on('request',r=>{if(r.method()==='POST'&&new URL(r.url()).pathname==='/fixture/save')saves.push(1);});
      const at=id=>page.locator('#'+id),title=at('title'),markdown=at('markdown'),load=at('load'),preview=at('preview'),check=at('check'),discard=at('discard'),save=at('save'),inspect=at('inspect');
      const wait=expected=>page.waitForFunction(s=>document.getElementById('status')?.textContent===s,expected);
      async function prepare(text=candidate){await title.fill(text.title);await markdown.fill(text.markdown);await preview.click();await wait('Exact changes prepared. Independent review required.');assert.equal(await at('after-title').textContent(),text.title);assert.equal(await at('after-text').textContent(),text.markdown);assert.equal(await at('after-text').locator('*').count(),0);assert.ok(await save.isDisabled());}
      async function approved(){f.approve(host);await check.click();await wait('Independent review verified. Save explicitly.');assert.ok(await save.isEnabled());}
      async function loadNow(expected){await load.click();await wait('Current version loaded. Edit and review changes.');assert.equal(await title.inputValue(),expected.title);assert.equal(await markdown.inputValue(),expected.markdown);}
      async function concealed(){assert.equal(await title.inputValue(),'');assert.equal(await markdown.inputValue(),'');for(const id of ['revision','before-title','before-text','after-title','after-text','digest','saved-revision','saved-title','saved-markdown'])assert.equal(await at(id).textContent(),'');assert.ok(!(await at('review').isVisible())&&!(await at('result').isVisible()));assert.ok(await save.isDisabled());}
      await page.goto(host.url);await wait('Current version loaded. Edit and review changes.');assert.equal(await title.inputValue(),original.title);assert.equal(await markdown.inputValue(),original.markdown);
      await scenario({f,host,page,at,title,markdown,load,preview,check,discard,save,inspect,wait,prepare,approved,loadNow,concealed,saves});
      assert.deepEqual(external,[]);assert.deepEqual(errors,[]);assert.equal(await page.evaluate(()=>window.syntheticSkillRan),undefined);
    }finally{try{await context?.close();}finally{try{await host?.close();}finally{f.close();}}}
  }
  await run(async ({f,host,page,at,title,markdown,load,check,discard,save,inspect,wait,prepare,approved,loadNow,concealed,saves})=>{
    const base=f.evidence();await prepare();assert.equal(await at('before-text').textContent(),original.markdown);await check.click();await wait('Waiting for independent review.');assert.ok(await save.isDisabled());await discard.click();await wait('Review discarded. Draft retained.');assert.equal(await markdown.inputValue(),candidate.markdown);assert.deepEqual(f.evidence(),base);
    await prepare();f.setVisible(false);await check.click();await wait('Current version or review unavailable. Load again when access is available.');await concealed();f.setVisible(true);await loadNow(original);
    await prepare();f.setRead(false);await check.click();await wait('Current version or review unavailable. Load again when access is available.');await concealed();f.setRead(true);await loadNow(original);assert.deepEqual(f.evidence(),base);
    await prepare();await approved();const newer={title:'Competing fictional notes',markdown:'A separately accepted local version.'};f.competing(newer);const competing=f.evidence();await save.click();await wait('Current version changed. Draft not saved. Copy it before loading the current version.');
    assert.equal(await title.inputValue(),candidate.title);assert.equal(await markdown.inputValue(),candidate.markdown);assert.equal(await at('before-text').textContent(),'');assert.equal(await at('after-text').textContent(),'');assert.ok(!(await at('review').isVisible()));assert.deepEqual(f.evidence(),competing);
    await loadNow(newer);await prepare();assert.equal(await at('before-text').textContent(),newer.markdown);await approved();host.omitNextCommitBody();await save.click();await wait('Save outcome unknown. Inspect saved version; do not retry.');await concealed();assert.ok(await load.isDisabled());assert.ok(await inspect.isVisible());const committed=f.evidence();assert.deepEqual(committed.counts,[3,1,1,4]);
    f.setVisible(false);await inspect.click();await wait('Saved version unavailable. No retry permitted.');await concealed();assert.deepEqual(f.evidence(),committed);f.setVisible(true);
    await inspect.click();await wait('Saved reviewed version. Existing pins unchanged.');assert.equal(await at('saved-title').textContent(),candidate.title);assert.equal(await at('saved-markdown').textContent(),candidate.markdown);assert.equal(await at('saved-markdown').locator('*').count(),0);assert.match(await at('saved-revision').textContent(),/^Revision 3/);assert.equal(saves.length,2);assert.deepEqual(f.evidence(),committed);
    assert.deepEqual(f.store.readVersion(owner,skill,f.seeded.digest),{...original,declaredTools:[]});assert.deepEqual(f.store.readPin(owner,skill,agent),{revision:1,digest:f.seeded.digest,enabled:true});
    for(const width of [390,1440]){await page.setViewportSize({width,height:844});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));assert.ok(await at('result').isVisible());}
  });
  await run(async ({f,at,load,save,inspect,wait,prepare,approved,concealed,saves})=>{
    const base=f.evidence();await prepare();await approved();f.setVisible(false);await save.click();await wait('Save outcome unknown. Inspect saved version; do not retry.');await concealed();assert.ok(await load.isDisabled());assert.deepEqual(f.evidence(),base);
    f.setVisible(true);await inspect.click();await wait('Current version read. Prior save outcome not confirmed. No retry permitted.');assert.equal(await at('saved-markdown').textContent(),original.markdown);assert.equal(await at('result-heading').textContent(),'Current version observed');assert.equal(saves.length,1);assert.ok(await save.isDisabled());assert.deepEqual(f.evidence(),base);
  });
  process.stdout.write('Actual sandboxed Chromium: literal review, independent approval, revoked read concealment, stale competing revision, uncertain save read-only reconciliation, pin retention and terminal revoked Save passed.\n');
}finally{await browser.close();}
