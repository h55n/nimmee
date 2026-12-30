import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";

const playwright = await import(process.env.PLAYWRIGHT_MODULE ?? "playwright");
const port = 4175;
const base = "http://127.0.0.1:" + port;
const server = spawn(process.execPath, [fileURLToPath(new URL("../server.mjs", import.meta.url))], {
  env: { ...process.env, PORT: String(port) }, stdio: ["ignore", "pipe", "pipe"],
});
let browser;
const screenshotDir = process.env.SCREENSHOT_DIR;
try {
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Preview server failed to start")), 5000);
    server.stdout.on("data", chunk => { if (String(chunk).includes(base)) { clearTimeout(timer); resolve(); } });
    server.once("exit", code => { clearTimeout(timer); reject(new Error("Server exited: " + code)); });
  });
  browser = await playwright.chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? undefined, headless: true,
    args: ["--disable-dev-shm-usage", "--disable-gpu", "--renderer-process-limit=2"] });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: "light", reducedMotion: "reduce" });
  const errors = [], external = [];
  const page = await context.newPage();
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
  page.on("request", req => { if (!req.url().startsWith(base + "/")) external.push(req.url()); });
  await context.route("**/*", route => route.request().url().startsWith(base + "/") ? route.continue() : route.abort());
  await page.goto(base, { waitUntil: "networkidle" });
  assert.match(await page.title(), /Nimmee/);
  assert.equal(await page.getByRole("heading", { name: "Your work. Your workspace." }).count(), 1);
  for (const name of ["Managed cloud", "Existing server", "On this computer"]) {
    await page.getByRole("button", { name: new RegExp(name) }).click();
    assert.equal(await page.getByRole("heading", { name, exact: true }).count(), 1);
    await page.getByRole("button", { name: "Back to setup" }).click();
    assert.ok(await page.getByRole("button", { name: new RegExp(name) }).evaluate(el => document.activeElement === el));
  }
  if (screenshotDir) await page.screenshot({ path: screenshotDir + "/setup-light.png" });
  await page.getByRole("button", { name: /On this computer/ }).click();
  await page.getByRole("button", { name: "Open workspace preview" }).click();
  await page.getByRole("heading", { name: "Studio planning" }).waitFor();
  const approve = page.getByRole("button", { name: "Approve once" });
  await approve.waitFor();
  assert.ok(await page.getByRole("heading", { name: "Usage & activity" }).isVisible());
  assert.equal(await page.getByRole("progressbar").count(), 2);
  if (screenshotDir) await page.screenshot({ path: screenshotDir + "/workspace-light.png" });
  const draft = page.getByRole("textbox", { name: "Preview message" });
  await draft.fill("Retained draft");
  for (const status of ["offline", "loading", "error", "restricted", "empty"]) {
    await page.getByLabel("Connection state").selectOption(status);
    assert.ok(await page.getByRole("button", { name: "Send preview message" }).isDisabled());
    assert.equal(await draft.inputValue(), "Retained draft");
    if (status === "offline") {
      assert.ok(await approve.isDisabled());
      await draft.press("Enter");
      assert.equal(await draft.inputValue(), "Retained draft");
    }
  }
  await page.getByLabel("Connection state").selectOption("ready");
  assert.ok(await approve.isEnabled());
  await page.getByLabel("Appearance").selectOption("dark");
  assert.equal(await page.locator("html").getAttribute("data-theme"), "dark");
  if (screenshotDir) await page.screenshot({ path: screenshotDir + "/workspace-dark.png" });
  await page.getByLabel("Appearance").selectOption("system");
  await page.emulateMedia({ colorScheme: "dark" });
  assert.equal(await page.locator("html").evaluate(el => getComputedStyle(el).colorScheme), "dark");
  await page.getByLabel("Appearance").selectOption("light");
  await draft.fill("<img src=x onerror=alert(1)> Plain preview text");
  await draft.press("Shift+Enter");
  await draft.press("Enter");
  assert.equal(await draft.inputValue(), "");
  assert.ok(await page.getByText("<img src=x onerror=alert(1)> Plain preview text", { exact: true }).isVisible());
  assert.equal(await page.locator("img[src=x]").count(), 0);
  await approve.click();
  assert.ok(await page.getByText("Approved in preview", { exact: true }).isVisible());
  assert.equal(await approve.count(), 0);
  await draft.fill("Draft retained on responsive change");
  for (const width of [320, 390, 768, 1024, 1280, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await sleep(100);
    assert.equal(await draft.inputValue(), "Draft retained on responsive change");
    assert.ok(await page.getByRole("button", { name: "Send preview message" }).isVisible());
    const layout = await page.evaluate(() => ({ width: innerWidth, scrollWidth: document.documentElement.scrollWidth }));
    assert.ok(layout.scrollWidth <= layout.width, JSON.stringify(layout));
    if (width < 1280) {
      const toggle = page.getByRole("button", { name: "Usage and activity" });
      await toggle.click(); assert.ok(await page.getByRole("dialog").isVisible());
      await page.keyboard.press("Escape"); assert.equal(await page.getByRole("dialog").count(), 0);
      assert.ok(await toggle.evaluate(el => document.activeElement === el));
      await page.getByRole("button", { name: "Conversations" }).click();
      await page.getByRole("button", { name: /Atlas Personal assistant/ }).click();
      assert.equal(await draft.inputValue(), "");
      await page.getByRole("button", { name: "Conversations" }).click();
      await page.getByRole("button", { name: /Studio planning/ }).click();
      assert.equal(await draft.inputValue(), "Draft retained on responsive change");
    }
    if (width === 390 && screenshotDir) await page.screenshot({ path: screenshotDir + "/workspace-390.png" });
    console.log("Responsive fixture:", width, "px PASS");
  }
  await page.setViewportSize({ width: 390, height: 700 });
  await page.getByRole("button", { name: "Usage and activity" }).click();
  await page.getByLabel("Connection state").selectOption("offline");
  assert.ok(await page.getByRole("dialog").isVisible());
  await page.getByLabel("Connection state").selectOption("ready");
  await page.keyboard.press("Escape");
  assert.ok(await draft.isVisible());

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole("button", { name: "Return to setup" }).waitFor();
  await draft.fill("Local-only old history");
  await draft.press("Enter");
  await draft.fill("Local-only old draft");
  await page.getByRole("button", { name: "Return to setup" }).click();
  await page.getByRole("dialog", { name: "Discard preview and return to setup?", exact: true }).getByRole("button", { name: "Discard and return", exact: true }).click();
  await page.getByRole("button", { name: /Managed cloud/ }).click();
  await page.getByRole("button", { name: "Open workspace preview" }).click();
  assert.equal(await draft.inputValue(), "");
  assert.equal(await page.getByText("Local-only old history", { exact: true }).count(), 0);
  assert.equal(await page.getByText("Approved in preview", { exact: true }).count(), 0);
  assert.ok(await page.getByRole("button", { name: "Approve once" }).isEnabled());
  await draft.fill("Cloud-only old history");
  await draft.press("Enter");
  await draft.fill("Cloud-only old draft");
  await page.getByRole("button", { name: "Deny", exact: true }).click();
  await page.getByRole("button", { name: "Return to setup" }).click();
  await page.getByRole("dialog", { name: "Discard preview and return to setup?", exact: true }).getByRole("button", { name: "Discard and return", exact: true }).click();
  await page.getByRole("button", { name: /Existing server/ }).click();
  await page.getByRole("button", { name: "Open workspace preview" }).click();
  assert.equal(await draft.inputValue(), "");
  assert.equal(await page.getByText("Cloud-only old history", { exact: true }).count(), 0);
  assert.equal(await page.getByText("Denied in preview", { exact: true }).count(), 0);
  assert.ok(await page.getByRole("button", { name: "Approve once" }).isEnabled());

  const longer = await page.evaluate(() => {
    const timings = [];
    for (let i = 0; i < 240; i++) {
      const field = document.getElementById("composer");
      field.value = "Synthetic history entry " + i;
      field.dispatchEvent(new Event("input", { bubbles: true }));
      const before = performance.now();
      field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
      if (i >= 220) timings.push(performance.now() - before);
    }
    timings.sort((x, y) => x - y);
    return { messageRows: document.querySelectorAll(".message").length, measuredEvents: timings.length,
      p95SynchronousMs: timings[Math.ceil(timings.length * .95) - 1] };
  });
  assert.equal(longer.messageRows, 243);
  assert.ok(Number.isFinite(longer.p95SynchronousMs));
  await draft.fill("Keep this exact selection");
  await page.evaluate(() => {
    const field = document.getElementById("composer");
    field.focus({ preventScroll: true });
    field.setSelectionRange(2, 7);
    field.dataset.beforeResize = "yes";
    document.querySelector(".transcript").scrollTop = 120;
  });
  await page.setViewportSize({ width: 1190, height: 900 });
  await page.waitForFunction(() => document.getElementById("composer")?.dataset.beforeResize !== "yes");
  const retained = await page.evaluate(() => {
    const field = document.getElementById("composer");
    return { focused: document.activeElement === field, text: field.value, start: field.selectionStart,
      end: field.selectionEnd, scroll: document.querySelector(".transcript").scrollTop };
  });
  assert.deepEqual(retained, { focused: true, text: "Keep this exact selection", start: 2, end: 7, scroll: 120 });
  process.stdout.write("Longer synthetic history: " + JSON.stringify(longer) + "\n");

  const timed = await context.newPage();
  timed.on("pageerror", error => errors.push(error.message));
  const anchor = new Date("2026-12-27T12:00:05.000Z");
  const expiryOffset = Date.parse("2027-01-01T12:00:00.000Z") - Date.parse("2026-12-27T12:00:00.000Z");
  await timed.clock.install({ time: new Date(anchor.getTime() - 1000) });
  await timed.clock.pauseAt(anchor);
  await timed.goto(base);
  await timed.getByRole("button", { name: /On this computer/ }).evaluate(node => node.click());
  await timed.getByRole("button", { name: "Open workspace preview" }).evaluate(node => node.click());
  const pendingApprove = timed.getByRole("button", { name: "Approve once" });
  const pendingDeny = timed.getByRole("button", { name: "Deny", exact: true });
  await timed.clock.fastForward(expiryOffset - 1);
  assert.ok(await pendingApprove.isEnabled());
  assert.ok(await pendingDeny.isEnabled());
  await timed.clock.runFor(1);
  assert.ok(await pendingApprove.isDisabled());
  assert.ok(await pendingDeny.isDisabled());
  assert.ok(await timed.getByText("This preview request expired. No decision can be submitted.", { exact: true }).isVisible());
  assert.equal(await timed.getByText("Approved in preview", { exact: true }).count(), 0);
  await timed.clock.resume();
  if (screenshotDir) await timed.screenshot({ path: screenshotDir + "/expired-decision.png" });
  await timed.close();

  const notFound = await fetch(base + "/SECURITY.md");
  assert.equal(notFound.status, 404);
  const post = await fetch(base + "/", { method: "POST" });
  assert.equal(post.status, 405);
  const headers = await fetch(base);
  assert.match(headers.headers.get("content-security-policy"), /connect-src 'none'/);
  assert.deepEqual(external, []);
  assert.deepEqual(errors, []);
  console.log("Actual Chromium: paths, themes, responsive widths, keyboard, offline/denied states, literal text, approval, usage, fixture-mode isolation, expiry, long-history focus and request isolation PASS");
} finally {
  await browser?.close();
  server.kill("SIGTERM");
}
