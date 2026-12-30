import assert from 'node:assert/strict';
import { startMcpReviewFixture } from './server.ts';

if (!process.env.PLAYWRIGHT_MODULE || !process.env.CHROMIUM_PATH) throw new Error('Use separately installed Playwright and sandbox-capable Chromium.');
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE);
const fixture = await startMcpReviewFixture();
const { url, session } = fixture;
let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, headless: true, chromiumSandbox: true, args: ['--disable-background-networking', '--disable-component-update'] });
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce', extraHTTPHeaders: { 'x-nimmee-fixture-session': session } });
  let external = 0;
  await context.route('**/*', route => {
    if (new URL(route.request().url()).origin === url) return route.continue();
    external++;
    return route.abort();
  });
  const page = await context.newPage();
  page.setDefaultTimeout(5_000);
  const errors = [];
  page.on('pageerror', () => errors.push('Page error'));
  const panel = page.getByRole('region', { name: 'Configuration to review' });
  const select = page.getByLabel('Input example');
  const input = page.getByLabel('Synthetic configuration');
  const review = page.getByRole('button', { name: 'Review configuration' });
  const load = page.getByRole('button', { name: 'Load example' });
  const open = page.getByRole('button', { name: 'Open review panel' });
  const result = page.getByRole('region', { name: 'Review result' });
  const endpoint = `${url}/fixture/review`;
  const reviewed = 'Parsed. Further approval would be required to use this configuration.';
  const denied = 'Review unavailable. Enter synthetic text to try again.';
  const status = text => page.waitForFunction(expected => document.getElementById('status')?.textContent === expected, text);
  const focus = locator => locator.evaluate(node => document.activeElement === node);
  const guides = () => result.getByRole('listitem').allTextContents();
  const cleared = async () => {
    assert.equal(await input.inputValue(), '');
    assert.equal(await result.isVisible(), false);
    assert.equal(await page.locator('#counts').textContent(), '');
    assert.equal(await page.locator('#diagnostics').textContent(), '');
  };
  async function example(name, counts, guidance) {
    await select.selectOption(name);
    await cleared();
    await load.press('Enter');
    assert.ok(await focus(input));
    await review.press('Enter');
    await status(reviewed);
    assert.equal(await input.inputValue(), '');
    assert.equal(await page.locator('#counts').textContent(), counts);
    assert.deepEqual(await guides(), guidance);
    assert.ok(await focus(result.getByRole('heading')));
  }
  await page.goto(url);
  assert.ok(await panel.isVisible());
  assert.ok(await focus(select));
  assert.equal(await page.getByRole('button', { name: /install|connect|save|approve/i }).count(), 0);
  await example('url', 'StdIO: 0 · Streamable HTTP: 1 · SSE: 0', ['The destination and its access policy would need a separate review.']);
  await example('stdio', 'StdIO: 1 · Streamable HTTP: 0 · SSE: 0', ['An executable and its permissions would need a separate review.', 'A package and its version, provenance and dependencies would need a separate review.']);
  await example('json', 'StdIO: 0 · Streamable HTTP: 0 · SSE: 1', ['The destination and its access policy would need a separate review.']);
  assert.equal(await page.getByText('synthetic-events', { exact: false }).count(), 0);
  for (const [raw, text, guidance] of [
    ['bash -c "echo synthetic"', 'Rejected. This example could not be accepted by the parser.', 'Remove shell syntax, wrappers or inline evaluation. Use explicit arguments.'],
    ['{"url":"https://example.invalid/synthetic","headers":{"Authorization":"synthetic-browser-literal"}}', 'Rejected. This example could not be accepted by the parser.', 'Do not paste credentials. Use a synthetic reference to review this shape.'],
    ['{"url":"https://example.invalid/one","url":"https://example.invalid/two"}', 'Rejected. This example could not be accepted by the parser.', 'Remove duplicate or reserved JSON keys.'],
    [JSON.stringify({ command: 'node', args: ['q'.repeat(4_097)] }), 'Rejected. This example could not be accepted by the parser.', 'Reduce the size of the example or the number of entries.'],
    ['{"command":"node","args":["demo.mjs"],"env":{"DEMO_KEY":"${env:SYNTHETIC_REF}"}}', 'Blocked. This example needs changes before it can be reviewed for use.', 'References were not resolved. A separate authorized process would be needed.'],
  ]) {
    await input.fill(raw);
    assert.equal(await result.isVisible(), false);
    await review.press('Enter');
    await status(text);
    assert.equal(await input.inputValue(), '');
    assert.ok((await guides()).includes(guidance));
  }
  for (const width of [320, 390, 1440]) {
    await page.setViewportSize({ width, height: 844 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  }
  await page.setViewportSize({ width: 320, height: 844 });
  await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.evaluate(() => { document.documentElement.style.fontSize = ''; });
  if (process.env.SCREENSHOT_PATH) await page.screenshot({ path: process.env.SCREENSHOT_PATH, fullPage: true });

  await page.route(endpoint, route => route.fulfill({ contentType: 'application/json; charset=utf-8', json: {
    status: 'review-required', diagnostics: ['destination-review'], counts: { stdio: 0, 'streamable-http': 1, sse: 0 },
    unexpected: '<b data-canary>synthetic-malformed-response</b>',
  } }));
  await input.fill('https://example.invalid/malformed-response');
  await review.press('Enter');
  await status(denied);
  await cleared();
  assert.equal(await page.locator('[data-canary]').count(), 0);
  await page.unroute(endpoint);

  for (const action of ['selection', 'close']) {
    const started = Promise.withResolvers();
    const release = Promise.withResolvers();
    const handled = Promise.withResolvers();
    await page.route(endpoint, async route => {
      try {
        const response = await route.fetch();
        started.resolve();
        await release.promise;
        await route.fulfill({ response }).catch(() => {});
      } finally { handled.resolve(); }
    });
    await input.fill('https://example.invalid/stale-example');
    await review.press('Enter');
    await started.promise;
    if (action === 'selection') await select.selectOption('stdio');
    else {
      const close = page.getByRole('button', { name: 'Close panel' });
      await close.press('Escape');
      assert.equal(await panel.isVisible(), false);
      assert.ok(await focus(open));
    }
    await cleared();
    release.resolve();
    await handled.promise;
    await page.unroute(endpoint);
    if (action === 'close') await open.press('Enter');
    await status('Enter synthetic text or load the selected example.');
    await cleared();
  }
  await example('url', 'StdIO: 0 · Streamable HTTP: 1 · SSE: 0', ['The destination and its access policy would need a separate review.']);
  fixture.revoke();
  await input.fill('https://example.invalid/denied');
  await review.press('Enter');
  await status(denied);
  await cleared();
  assert.deepEqual(await context.cookies(), []);
  assert.deepEqual(await page.evaluate(async () => [localStorage.length, sessionStorage.length, (await caches.keys()).length, (await indexedDB.databases()).length]), [0, 0, 0, 0]);
  assert.equal(external, 0);
  assert.deepEqual(errors, []);
  console.log('Synthetic MCP browser review passed: actual HTTP, keyboard, narrow widths, malformed and stale responses, denial, no external requests or browser storage.');
} finally {
  await browser?.close();
  await fixture.close();
}
