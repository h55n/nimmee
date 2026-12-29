import assert from "node:assert/strict";
import { join } from "node:path";
import { startPreview } from "./preview.mjs";
const playwright = await import(process.env.PLAYWRIGHT_MODULE ?? "playwright");
const preview = await startPreview();
let browser;
try {
  browser = await playwright.chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? undefined, headless: true,
    args: ["--disable-dev-shm-usage", "--disable-gpu", "--renderer-process-limit=2"] });
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: "reduce" });
  const page = await context.newPage();
  page.setDefaultTimeout(4000);
  const external = [], errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await context.route("**/*", route => {
    if (route.request().url().startsWith(preview.url)) return route.continue();
    external.push("Non-preview request"); return route.abort();
  });
  await page.goto(preview.url);
  const draft = page.getByRole("textbox", { name: "Draft note" });
  const dialog = page.getByRole("dialog", { name: "Commands" });
  const trigger = page.getByRole("button", { name: "Commands", exact: true });
  const field = dialog.getByRole("combobox", { name: "Filter commands" });
  const active = () => field.evaluate(el => document.getElementById(el.getAttribute("aria-activedescendant"))?.textContent);
  const staleRowOutcome = async (refresh) => {
    await page.reload();
    await trigger.click();
    const old = await dialog.getByRole("option", { name: /Open home/ }).elementHandle();
    assert.ok(old);
    await refresh();
    assert.ok(await dialog.getByRole("option", { name: /Open home/ }).isVisible());
    assert.equal(await page.locator("#destination").textContent(), "No command opened.");
    assert.equal(await old.evaluate(node => node.isConnected), false);
    await old.evaluate(node => node.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    await old.dispose();
    const outcome = {
      destination: await page.locator("#destination").textContent(),
      open: await dialog.isVisible(),
    };
    if (!outcome.open) await trigger.click();
    await dialog.getByRole("option", { name: /Open home/ }).click();
    await dialog.waitFor({ state: "hidden" });
    assert.equal(await page.locator("#destination").textContent(), "Opened: Open home");
    return outcome;
  };
  const scopeStale = await staleRowOutcome(async () => {
    await field.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    const switchWorkspace = page.getByRole("button", { name: "Switch workspace" });
    await switchWorkspace.click();
    await trigger.click();
    assert.ok(await dialog.getByRole("option", { name: /Open library/ }).isVisible());
    await field.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    await switchWorkspace.click();
    await trigger.click();
  });
  const rebuildStale = await staleRowOutcome(async () => {
    await field.fill("home");
    assert.equal(await dialog.getByRole("option").count(), 1);
  });
  assert.deepEqual({ scopeStale, rebuildStale }, {
    scopeStale: { destination: "No command opened.", open: true },
    rebuildStale: { destination: "No command opened.", open: true },
  }, "Detached command rows must not activate the current view");
  await page.reload();
  await draft.fill("Unsent fixture");
  await draft.focus();
  await page.keyboard.press("Control+k");
  await dialog.waitFor();
  assert.ok(await field.evaluate(el => el === document.activeElement));
  assert.match(await active(), /Open home/);
  assert.equal(await dialog.getByRole("option", { name: /Open computer/ }).getAttribute("aria-disabled"), "true");
  await field.press("ArrowDown");
  assert.match(await active(), /Find café/);
  await field.press("ArrowDown");
  assert.match(await active(), /Open home/);
  await field.fill("CAFE\u0301 <literal>");
  assert.equal(await dialog.getByRole("option").count(), 1);
  assert.equal(await dialog.locator("literal").count(), 0);
  assert.match(await active(), /Find café <literal>/);
  if (process.env.SCREENSHOT_DIR) await page.screenshot({ path: join(process.env.SCREENSHOT_DIR, "mobile-390.png") });
  await field.press("Enter");
  await dialog.waitFor({ state: "hidden" });
  assert.equal(await page.locator("#destination").textContent(), "Opened: Find café <literal>");
  assert.equal(await draft.inputValue(), "Unsent fixture");
  assert.ok(await draft.evaluate(el => el === document.activeElement));
  await trigger.click();
  await field.fill("Computer");
  assert.equal(await field.getAttribute("aria-activedescendant"), null);
  await field.press("Enter");
  assert.ok(await dialog.isVisible());
  await field.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  assert.ok(await trigger.evaluate(el => el === document.activeElement));
  await trigger.click();
  await field.evaluate(el => {
    el.dispatchEvent(new CompositionEvent("compositionstart", { bubbles:true }));
    el.value = "café"; el.dispatchEvent(new InputEvent("input", { bubbles:true, isComposing:true }));
    el.dispatchEvent(new KeyboardEvent("keydown", { key:"Enter", bubbles:true, isComposing:true }));
  });
  assert.equal(await dialog.getByRole("option").count(), 3);
  await field.evaluate(el => el.dispatchEvent(new CompositionEvent("compositionend", { bubbles:true })));
  assert.equal(await dialog.getByRole("option").count(), 1);
  await field.press("Escape");
  await page.getByRole("button", { name: "Switch workspace" }).click();
  await trigger.click();
  assert.equal(await dialog.getByRole("option").count(), 1);
  assert.match(await active(), /Open library/);
  assert.equal(await dialog.getByText("Find café <literal>", { exact: true }).count(), 0);
  await field.press("Escape");
  await page.getByRole("button", { name: "Disconnect" }).click();
  assert.ok(await trigger.isDisabled());
  await page.getByRole("button", { name: "Reconnect" }).click();
  await page.getByRole("button", { name: "Suspend shortcuts" }).click();
  await draft.focus();
  await page.keyboard.press("Control+k");
  assert.ok(!(await dialog.isVisible()));
  await page.getByRole("button", { name: "Resume shortcuts" }).click();
  await trigger.click();
  for (const width of [320, 390, 768, 1440]) {
    await page.setViewportSize({ width, height: 820 });
    assert.ok(await field.isVisible());
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    assert.ok(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth));
  }
  await page.emulateMedia({ colorScheme: "dark" });
  assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--canvas").trim()), "#141B1C");
  if (process.env.SCREENSHOT_DIR) await page.screenshot({ path: join(process.env.SCREENSHOT_DIR, "desktop-dark-1440.png") });
  const headers = await fetch(preview.url);
  assert.match(headers.headers.get("content-security-policy") ?? "", /connect-src 'none'/);
  assert.equal((await fetch(new URL("/README.md", preview.url))).status, 404);
  assert.equal((await fetch(preview.url, { method: "POST" })).status, 404);
  assert.deepEqual(external, []); assert.deepEqual(errors, []);
  process.stdout.write("Actual Chromium: scope, keyboard, IME, safe literal rows, disabled commands, focus, reconnect, suspended shortcuts, 4 widths and dark theme passed.\n");
} finally {
  try { await browser?.close(); } finally { await preview.close(); }
}
