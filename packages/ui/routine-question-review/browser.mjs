import assert from 'node:assert/strict';
import {startPreview} from './preview.mjs';
const {chromium} = await import(process.env.PLAYWRIGHT_MODULE ?? 'playwright');
const preview = await startPreview();
let browser;
try {
  browser = await chromium.launch({headless:true,chromiumSandbox:true,executablePath:process.env.CHROMIUM_PATH,args:['--disable-dev-shm-usage','--disable-gpu']});
  const page = await browser.newPage({viewport:{width:390,height:844}});
  const errors = [], foreign = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.route('**/*', r => r.request().url().startsWith(preview.url) ? r.continue() : (foreign.push(r.request().url()),r.abort()));
  await page.goto(preview.url);
  const btn = name => page.getByRole('button',{name,exact:true});
  const title = page.getByRole('heading',{name:'Question review',exact:true});
  const context = page.locator('dl[aria-label="Selected question context"]');
  const focused = target => target.evaluate(node=>node===document.activeElement);
  const count = () => page.locator('#count').textContent();
  const select = () => page.getByRole('radio',{name:'Weekly notes',exact:true}).check();
  const review = btn('Review answer'), confirm = btn('Confirm synthetic answer');
  await review.click();
  assert.ok(await page.getByText('Choose one option or enter a valid answer before reviewing.',{exact:true}).isVisible());
  assert.equal(await count(),'0 synthetic answers attempted');
  assert.ok(await context.getByText('fixture-workspace-a',{exact:true}).isVisible());
  assert.ok(await context.getByText('fixture-task-1',{exact:true}).isVisible());
  await select();await review.focus();await page.keyboard.press('Enter');
  assert.ok(await focused(title));assert.ok(await confirm.isVisible());
  assert.equal(await page.locator('.answer').textContent(),'Weekly notes');
  if (process.env.QUESTION_SCREENSHOT_PATH) await page.screenshot({path:process.env.QUESTION_SCREENSHOT_PATH,fullPage:true});
  await page.keyboard.press('Escape');
  assert.ok(await focused(title));assert.equal(await count(),'0 synthetic answers attempted');
  assert.ok(!(await confirm.isVisible()));
  assert.ok(await page.getByRole('radio',{name:'Weekly notes'}).isChecked());
  await review.focus();await page.keyboard.press('Enter');
  await confirm.focus();await page.keyboard.press('Escape');
  assert.ok(await focused(title));assert.equal(await count(),'0 synthetic answers attempted');
  assert.ok(await page.getByRole('radio',{name:'Weekly notes'}).isChecked());
  await page.locator('summary').click();

  for (const [label,expected] of [['Switch workspace','fixture-workspace-b'],['Switch task','fixture-task-2'],['Advance revision','2']]) {
    await select();await review.click();await btn(label).click();
    assert.ok(await context.getByText(expected,{exact:true}).isVisible());
    assert.ok(!(await confirm.isVisible()));
    assert.ok(!(await page.getByRole('radio',{name:'Weekly notes'}).isChecked()));
    assert.equal(await count(),'0 synthetic answers attempted');
  }
  await select();await review.click();await btn('Disconnect').click();
  assert.ok(await page.getByText('Offline. Reconnect and read the current question. Nothing was queued.',{exact:true}).isVisible());
  assert.ok(!(await context.isVisible()));
  await btn('Reconnect').click();assert.ok(!(await review.isVisible()));assert.equal(await count(),'0 synthetic answers attempted');
  await btn('Read current question').click();assert.ok(await review.isVisible());

  await btn('Switch answer type').click();
  const field = page.getByRole('textbox',{name:'Answer (up to 500 characters)'});
  await field.fill('  <b>fictional label</b>  ');await review.click();
  assert.equal(await page.locator('.answer').textContent(),'<b>fictional label</b>');
  assert.equal(await page.locator('.answer b').count(),0);
  await btn('Hold response').click();await confirm.focus();await page.keyboard.press('Enter');
  assert.ok(await focused(title));assert.ok(await page.getByText('Waiting for the synthetic answer result.',{exact:true}).isVisible());
  const away = btn('Hold response');await away.focus();await btn('Release response').dispatchEvent('click');
  await page.getByText('Synthetic answer recorded. Task execution was not resumed.',{exact:true}).waitFor();assert.ok(await focused(away));
  assert.equal(await count(),'1 synthetic answers attempted');

  await btn('Advance revision').click();await field.fill('first held answer');await review.click();
  await btn('Hold response').click();await confirm.click();
  await btn('Switch task').click();await field.fill('new task draft');await field.focus();
  await btn('Release response').dispatchEvent('click');
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>resolve())));
  assert.ok(await focused(field));assert.equal(await field.inputValue(),'new task draft');
  assert.equal(await count(),'2 synthetic answers attempted');
  assert.ok(!(await page.getByText('Synthetic answer recorded. Task execution was not resumed.',{exact:true}).isVisible()));
  await btn('Switch task').click();assert.ok(!(await review.isVisible()));
  await btn('Advance revision').click();await field.fill('different revision');await review.click();
  await btn('Return mismatched receipt').click();await confirm.click();
  await page.getByText('Answer result unconfirmed. No retry or resume was queued.',{exact:true}).waitFor();
  assert.equal(await count(),'3 synthetic answers attempted');
  await btn('Read current question').click();assert.ok(!(await review.isVisible()));
  assert.equal(await count(),'3 synthetic answers attempted');

  await btn('Switch answer type').click();
  await page.locator('summary').click();
  await page.locator('html').evaluate(e=>e.style.fontSize='32px');
  for (const width of [320,390,1440]) {
    await page.setViewportSize({width,height:844});
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await select();await review.focus();await page.keyboard.press('Enter');
    assert.ok(await focused(title));assert.ok(await confirm.isVisible());
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await confirm.focus();await page.keyboard.press('Escape');
    assert.ok(await focused(title));assert.equal(await count(),'3 synthetic answers attempted');
  }
  await page.reload();
  await select();await review.click();
  const oldConfirm=await confirm.elementHandle();
  await page.locator('summary').click();
  await btn('Switch task').click();
  await select();await review.click();
  await oldConfirm.evaluate(button=>button.click());
  assert.equal(await count(),'0 synthetic answers attempted');
  assert.ok(await confirm.isVisible());
  await confirm.click();
  assert.equal(await count(),'1 synthetic answers attempted');
  assert.deepEqual(errors,[]);assert.deepEqual(foreign,[]);
  console.log('Sandboxed Chromium: scoped choice and literal text, explicit confirmation, offline/stale/held receipts, keyboard focus, no outbound, 320/390/1440 at 200%');
} finally {
  await browser?.close();
  await preview.close();
}
