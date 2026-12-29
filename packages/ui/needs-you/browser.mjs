import assert from 'node:assert/strict';
import { join } from 'node:path';
import { startPreview } from './preview.mjs';

if (!process.env.CHROMIUM_PATH || !process.env.PLAYWRIGHT_MODULE) throw Error('Use independently installed Playwright and sandbox-capable Chromium.');
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE);
const preview = await startPreview();
let browser;
try {
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH, chromiumSandbox: true, headless: true,
    args: ['--disable-background-networking', '--disable-component-update', '--disable-dev-shm-usage', '--disable-gpu', '--renderer-process-limit=2']
  });
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' });
  const page = await context.newPage();
  page.setDefaultTimeout(7000);
  const errors = [], external = [];
  page.on('pageerror', error => errors.push(error.message));
  await context.route('**/*', route => {
    if (new URL(route.request().url()).origin === new URL(preview.url).origin) return route.continue();
    external.push('Outside fixture origin');
    return route.abort();
  });
  await page.goto(preview.url);
  const panel = page.getByRole('complementary', { name: 'Needs you' });
  const count = panel.getByRole('status');
  const rows = panel.getByRole('button', { name: /Open review/ });
  await count.getByText('3 pending requests', { exact: true }).waitFor();
  assert.equal(await rows.count(), 3);
  assert.equal(await panel.getByRole('heading', { name: /Website launch/ }).count(), 1);
  assert.equal(await panel.getByText('Review secret request', { exact: true }).count(), 1);
  assert.equal(await panel.getByText('Location unknown', { exact: false }).count(), 1);
  assert.equal(await panel.locator('bdi').count(), 7);
  assert.ok(!(await panel.innerText()).includes('fake-item'));
  assert.ok(!(await panel.innerHTML()).includes('fake-item'));
  assert.equal(await panel.getByRole('button', { name: /Approve|Deny|Sign in now/ }).count(), 0);
  const names = await rows.evaluateAll(buttons => buttons.map(b => b.getAttribute('aria-labelledby').split(' ').map(id => b.ownerDocument.getElementById(id).textContent).join(' ')));
  assert.equal(new Set(names).size, 3);
  assert.ok(names.every(n => n.includes('Open review') && /helper|agent/.test(n) && /Requested/.test(n)));

  const layouts = [];
  for (const theme of ['light', 'dark']) {
    for (const scale of ['normal', 'large']) {
      for (const width of [320, 390, 1440]) {
        await page.setViewportSize({ width, height: 844 });
        await page.evaluate(({ theme, scale }) => {
          document.documentElement.dataset.theme = theme;
          document.documentElement.dataset.scale = scale;
        }, { theme, scale });
        const metrics = await panel.evaluate(p => {
          const doc = p.ownerDocument;
          function luminance(color) {
            const values = color.match(/[\d.]+/g).slice(0, 3).map(x => Number(x) / 255).map(x => x <= .04045 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4);
            return .2126 * values[0] + .7152 * values[1] + .0722 * values[2];
          }
          function ratio(a, b) {
            const pair = [luminance(a), luminance(b)].sort((x, y) => y - x);
            return (pair[0] + .05) / (pair[1] + .05);
          }
          const style = getComputedStyle(p), row = p.querySelector('.needs-you-row');
          const rowStyle = getComputedStyle(row), badge = getComputedStyle(p.querySelector('.needs-you-status'));
          const agent = getComputedStyle(row.querySelector('.needs-you-agent')), action = getComputedStyle(row.querySelector('.needs-you-review'));
          const dates = getComputedStyle(row.querySelector('.needs-you-dates'));
          const nested = [p, ...p.querySelectorAll('button, .needs-you-main, .needs-you-group, .needs-you-dates, .needs-you-scope, .needs-you-observed')];
          return {
            font: parseFloat(getComputedStyle(doc.documentElement).fontSize),
            viewportFits: doc.documentElement.scrollWidth <= doc.defaultView.innerWidth,
            allFit: nested.every(el => el.scrollWidth <= el.clientWidth + 1),
            left: parseFloat(style.paddingLeft), right: parseFloat(style.paddingRight),
            target: Math.min(...Array.from(p.querySelectorAll('button'), b => Math.min(b.getBoundingClientRect().width, b.getBoundingClientRect().height))),
            textRatios: [
              ratio(rowStyle.color, rowStyle.backgroundColor), ratio(agent.color, rowStyle.backgroundColor),
              ratio(action.color, rowStyle.backgroundColor), ratio(dates.color, rowStyle.backgroundColor),
              ratio(badge.color, badge.backgroundColor)
            ],
            borderRatio: ratio(rowStyle.borderTopColor, style.backgroundColor)
          };
        });
        assert.equal(metrics.font, scale === 'large' ? 32 : 16);
        assert.ok(metrics.viewportFits && metrics.allFit, JSON.stringify({ theme, scale, width, metrics }));
        assert.equal(metrics.left, 28);
        assert.equal(metrics.right, 19);
        assert.ok(metrics.target >= 44);
        assert.ok(metrics.textRatios.every(r => r >= 4.5), JSON.stringify(metrics));
        assert.ok(metrics.borderRatio >= 3, JSON.stringify(metrics));
        layouts.push({ theme, scale, width, font: metrics.font });
        if (process.env.SCREENSHOT_DIR && scale === 'normal' &&
          ((width === 390 && theme === 'light') || (width === 1440 && theme === 'dark'))) {
          await page.screenshot({ path: join(process.env.SCREENSHOT_DIR, theme + '-' + width + '.png'), fullPage: true });
        }
      }
    }
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => { document.documentElement.dataset.scale = 'normal'; document.documentElement.dataset.theme = 'light'; });
  await page.locator('#outside').focus();
  await page.keyboard.press('Tab');
  assert.ok(await rows.first().evaluate(b => b.ownerDocument.activeElement === b && b.matches(':focus-visible') && parseFloat(getComputedStyle(b).outlineWidth) >= 2));
  await page.keyboard.press('Enter');
  assert.equal(await page.evaluate(() => window.needsFixture.picks.length), 1);
  const pick = await page.evaluate(() => window.needsFixture.picks[0]);
  assert.deepEqual(pick, await page.evaluate(() => ({
    ...window.needsFixture.scope, snapshotRevision: 1, threadId: window.needsFixture.item.threadId,
    itemId: window.needsFixture.item.itemId, itemVersion: window.needsFixture.item.itemVersion
  })));
  await page.evaluate(() => {
    window.staleRow = document.activeElement;
    const f = window.needsFixture;
    f.receive({
      scope: f.scope, revision: 2, complete: true, observedAt: '2026-05-01T09:00:01.000Z',
      items: [{ ...f.item, itemVersion: 4 }]
    });
  });
  assert.equal(await count.innerText(), '1 pending request');
  assert.ok(await rows.first().evaluate(b => b === b.ownerDocument.activeElement));
  await page.evaluate(() => {
    const old = window.staleRow;
    old.click();
    document.querySelector('.needs-you-body').append(old);
    old.click();
    old.remove();
  });
  assert.equal(await page.evaluate(() => window.needsFixture.picks.length), 1);
  await page.keyboard.press('Enter');
  assert.equal(await page.evaluate(() => window.needsFixture.picks.at(-1).itemVersion), 4);
  await page.evaluate(() => {
    const f = window.needsFixture;
    f.receive({ scope: f.scope, revision: 3, complete: true, observedAt: '2026-05-01T09:00:02.000Z', items: [] });
  });
  assert.equal(await count.innerText(), '0 pending requests');
  assert.equal(await rows.count(), 0);
  assert.ok(await panel.getByRole('heading', { name: 'Needs you' }).evaluate(h => h === h.ownerDocument.activeElement));
  assert.ok(await panel.getByText('No requests need your attention in this workspace.').isVisible());

  await page.evaluate(() => {
    const f = window.needsFixture;
    f.receive({ scope: f.scope, revision: 4, complete: true, observedAt: '2026-05-01T09:00:03.000Z', items: [f.item] });
  });
  await rows.first().focus();
  const changed = await page.evaluate(() => {
    const f = window.needsFixture;
    window.beforeSwitch = document.activeElement;
    const newScope = f.begin({ ...f.viewer, workspaceId: 'fake-other-workspace', workspaceLabel: 'Separate workspace', authorizationRevision: 5 });
    f.receive({ scope: f.scope, revision: 44, complete: true, observedAt: '2026-05-01T09:00:03.000Z', items: [f.item] });
    window.beforeSwitch.click();
    return newScope;
  });
  assert.equal(await count.innerText(), 'Loading pending requests.');
  assert.ok(!(await panel.innerText()).includes('Studio workspace'));
  assert.equal(await rows.count(), 0);
  assert.ok(await panel.getByRole('heading', { name: 'Needs you' }).evaluate(h => h === h.ownerDocument.activeElement));
  assert.equal(await page.evaluate(() => window.needsFixture.picks.length), 2);
  await page.evaluate(scope => {
    const f = window.needsFixture;
    f.receive({
      scope, revision: 1, complete: true, observedAt: '2026-05-01T09:00:03.000Z',
      items: [{ ...f.item, threadLabel: 'Sales & Support', agentLabel: 'Separate agent' }]
    });
  }, changed);
  assert.equal(await count.innerText(), '1 pending request');
  assert.ok(await rows.first().evaluate(b => b !== b.ownerDocument.activeElement));
  assert.ok(await panel.getByRole('heading', { name: /Sales & Support/ }).isVisible());
  assert.ok((await panel.innerHTML()).includes('Sales &amp; Support'));
  await page.evaluate(scope => {
    const f = window.needsFixture;
    window.staleScopeRow = document.querySelector('.needs-you-row');
    f.unavailable(scope, 'offline');
    f.receive({ scope, revision: 2, complete: true, observedAt: '2026-05-01T09:00:04.000Z', items: [f.item] });
    window.staleScopeRow.click();
  }, changed);
  assert.equal(await count.innerText(), 'Disconnected. Pending count unavailable.');
  assert.equal(await rows.count(), 0);
  assert.ok(!(await panel.innerText()).includes('Separate workspace'));
  assert.equal(await page.evaluate(() => window.needsFixture.picks.length), 2);
  const refresh = panel.getByRole('button', { name: 'Refresh inbox' });
  await refresh.click();
  assert.equal(await page.evaluate(() => window.needsFixture.refreshes), 1);
  await page.evaluate(() => {
    const f = window.needsFixture;
    window.staleRefresh = document.querySelector('.needs-you-refresh');
    const scope = f.begin(f.viewer);
    window.staleRefresh.click();
    f.receive({
      scope, revision: 1, complete: true, observedAt: '2026-05-01T09:00:00.000Z',
      items: [{ ...f.item, rawPayload: 'FAKE-NEVER-DISPLAY' }]
    });
  });
  assert.equal(await count.innerText(), 'Could not check pending requests. Count unavailable.');
  assert.ok(await panel.getByRole('heading', { name: 'Needs you' }).evaluate(h => h === h.ownerDocument.activeElement));
  assert.ok(!(await panel.innerHTML()).includes('FAKE-NEVER-DISPLAY'));
  assert.equal(await page.evaluate(() => window.needsFixture.refreshes), 1);

  await page.evaluate(() => {
    const f = window.needsFixture;
    const scope = f.begin(f.viewer);
    f.receive({
      scope, revision: 1, complete: true, observedAt: '2026-05-01T09:00:00.000Z',
      items: [{ ...f.item, expiresAt: '2026-05-01T09:00:00.150Z' }]
    });
    const row = document.querySelector('.needs-you-row');
    const start = performance.now();
    while (performance.now() - start < 220) { Math.sqrt(2); }
    row.click();
  });
  assert.equal(await count.innerText(), 'Pending count unavailable. A fresh check is needed.');
  assert.equal(await rows.count(), 0);
  assert.equal(await page.evaluate(() => window.needsFixture.picks.length), 2);
  await page.evaluate(() => {
    const f = window.needsFixture;
    const scope = f.begin(f.viewer);
    f.receive({ scope, revision: 1, complete: true, observedAt: '2026-05-01T09:00:00.000Z', items: [f.item] });
    const row = document.querySelector('.needs-you-row');
    row.focus();
    const previous = Object.getOwnPropertyDescriptor(document, 'visibilityState');
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    try { row.click(); }
    finally {
      if (previous) Object.defineProperty(document, 'visibilityState', previous);
      else delete document.visibilityState;
    }
    f.receive({ scope, revision: 2, complete: true, observedAt: '2026-05-01T09:00:01.000Z', items: [f.item] });
  });
  assert.equal(await count.innerText(), 'Pending count unavailable. A fresh check is needed.');
  assert.equal(await rows.count(), 0);
  assert.equal(await page.evaluate(() => window.needsFixture.picks.length), 2);
  assert.ok(await panel.getByRole('heading', { name: 'Needs you' }).evaluate(h => h === h.ownerDocument.activeElement));
  await page.evaluate(() => {
    const f = window.needsFixture;
    const scope = f.begin(f.viewer);
    f.receive({ scope, revision: 1, complete: true, observedAt: '2026-05-01T09:00:00.000Z', items: [f.item] });
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
    f.receive({ scope, revision: 2, complete: true, observedAt: '2026-05-01T09:00:01.000Z', items: [f.item] });
  });
  assert.equal(await count.innerText(), 'Pending count unavailable. A fresh check is needed.');
  assert.equal(await rows.count(), 0);
  const outside = page.locator('#outside');
  await outside.focus();
  await page.evaluate(() => {
    const f = window.needsFixture;
    const scope = f.begin(f.viewer);
    f.receive({ scope, revision: 1, complete: true, observedAt: '2026-05-01T09:00:00.000Z', items: [f.item] });
  });
  assert.ok(await outside.evaluate(e => e.ownerDocument.activeElement === e));
  await page.evaluate(() => {
    const row = document.querySelector('.needs-you-row');
    window.needsFixture.dispose();
    row.click();
  });
  assert.equal(await panel.count(), 0);
  assert.equal(await page.evaluate(() => window.needsFixture.picks.length), 2);
  const headers = await fetch(preview.url);
  assert.match(headers.headers.get('content-security-policy') ?? '', /connect-src 'none'/);
  assert.equal((await fetch(new URL('/SECURITY.md', preview.url))).status, 404);
  assert.equal((await fetch(preview.url, { method: 'POST' })).status, 404);
  assert.deepEqual(external, []);
  assert.deepEqual(errors, []);
  process.stdout.write('Actual sandboxed Chromium: 12 layout/contrast checks, keyboard, exact scope and stale detached control, count, expiry before timer, simulated hidden activation and persisted pageshow invalidation, reconnect, no outside request.\n');
} finally {
  try { await browser?.close(); } finally { await preview.close(); }
}
