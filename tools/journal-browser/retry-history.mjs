import assert from 'node:assert/strict';
import { startPreview } from '../../packages/ui/routine-retry-history/preview.mjs';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? 'playwright-core');
const preview = await startPreview();
let browser;
try {
  browser = await chromium.launch({ chromiumSandbox: true, executablePath: process.env.CHROMIUM_PATH });
  const page = await browser.newPage({ serviceWorkers: 'block', viewport: { width: 390, height: 844 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', route => {
    if (route.request().url().startsWith(preview.url)) return route.continue();
    errors.push('Unexpected external request');
    return route.abort();
  });
  await page.goto(preview.url);
  const button = name => page.getByRole('button', { name, exact: true });
  const entries = page.locator('.entry');
  const enter = async name => {
    await button(name).focus();
    await page.keyboard.press('Enter');
  };
  const refresh = async () => {
    await enter('Refresh history');
    await entries.nth(2).waitFor();
    assert.deepEqual(await page.locator('.chip').allTextContents(), ['Reconciling', 'Waiting', 'Leased']);
  };
  assert.equal(await entries.count(), 0);
  await refresh();
  assert.equal(await page.evaluate(() => document.activeElement.id), 'refresh');
  await page.locator('summary').click();
  await button('Hold next read').click();
  await button('Load more').click();
  await button('Switch routine').click();
  assert.equal(await entries.count(), 0);
  await refresh();
  const current = await entries.allTextContents();
  await enter('Release held reads');
  assert.deepEqual(await entries.allTextContents(), current);
  await button('Hold next read').click();
  await button('Refresh history').click();
  await button('Disconnect').click();
  await button('Release held reads').click();
  await button('Reconnect').click();
  assert.equal(await entries.count(), 0);
  const status = page.locator('#status');
  assert.match(await status.textContent(), /Nothing is loaded/);
  for (const [control, message] of [['Corrupt next read', /Prior entries were cleared/], ['Fail next read', /History unavailable/]]) {
    await refresh();
    await button(control).click();
    await button('Load more').click();
    await entries.first().waitFor({ state: 'detached' });
    assert.match(await status.textContent(), message);
  }
  await page.locator('summary').click();
  await page.locator('html').evaluate(element => element.style.fontSize = '32px');
  for (const width of [320, 390, 1440]) {
    await page.setViewportSize({ width, height: 844 });
    await refresh();
    await enter('Load more');
    await entries.nth(4).waitFor();
    assert.deepEqual(await page.locator('.chip').allTextContents(), ['Reconciling', 'Waiting', 'Leased', 'Settled', 'Unavailable']);
    assert.equal(await page.evaluate(() => document.activeElement.id), 'panel-title');
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    assert.ok(await button('Load more').isHidden());
  }
  assert.ok(await page.evaluate(() => !localStorage.length && !sessionStorage.length));
  assert.deepEqual(errors, []);
} finally {
  try { await browser?.close(); } finally { await preview.close(); }
}
