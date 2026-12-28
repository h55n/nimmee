import assert from "node:assert/strict";
import { join } from "node:path";
import { startPreview } from "./preview.mjs";

const playwright = await import(process.env.PLAYWRIGHT_MODULE ?? "playwright");
const preview = await startPreview();
let browser;
try {
  browser = await playwright.chromium.launch({
    executablePath: process.env.CHROMIUM_PATH ?? undefined,
    headless: true,
    chromiumSandbox: true,
    args: ["--disable-dev-shm-usage", "--disable-gpu", "--renderer-process-limit=2"],
  });
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: "reduce" });
  const page = await context.newPage();
  page.setDefaultTimeout(3500);
  const errors = [];
  const external = [];
  page.on("pageerror", error => errors.push(error.message));
  await context.route("**/*", route => {
    if (route.request().url().startsWith(preview.url)) return route.continue();
    external.push("A request targeted a non-preview origin");
    return route.abort();
  });
  await page.goto(preview.url);
  const transcript = page.getByRole("region", { name: "Conversation messages" });
  await transcript.getByText("Review the café layout tomorrow.", { exact: true }).waitFor();
  const open = page.getByRole("button", { name: "Find in thread", exact: true });
  await open.focus();
  await page.keyboard.press("Control+f");
  const finder = page.getByRole("search", { name: "Find in this thread" });
  await finder.waitFor();
  const input = finder.getByRole("searchbox", { name: "Find in this thread" });
  assert.ok(await input.evaluate(node => node === document.activeElement));
  const status = finder.getByRole("status");
  await input.fill("CAFÉ");
  assert.equal(await status.textContent(), "Match 1 of 2 in loaded history.");
  assert.equal(await transcript.locator("mark").count(), 2);
  assert.equal(await transcript.locator("mark[aria-current]").textContent(), "café");
  await input.press("Enter");
  assert.equal(await status.textContent(), "Match 2 of 2 in loaded history.");
  await input.press("Shift+Enter");
  assert.equal(await status.textContent(), "Match 1 of 2 in loaded history.");
  await finder.getByRole("button", { name: "Search older messages" }).click();
  await finder.getByText("Match 2 of 3.", { exact: true }).waitFor();
  assert.equal(await transcript.locator("mark").count(), 3);
  if (process.env.SCREENSHOT_DIR) {
    await page.screenshot({ path: join(process.env.SCREENSHOT_DIR, "mobile-390.png") });
  }
  await input.fill("<literal>");
  assert.equal(await transcript.locator("literal").count(), 0);
  assert.equal(await transcript.locator("mark").textContent(), "<literal>");
  await page.getByRole("button", { name: "Review notes", exact: true }).click();
  await transcript.getByText("The review has one assigned owner.", { exact: true }).waitFor();
  assert.equal(await input.inputValue(), "");
  assert.equal(await transcript.locator("[data-message-id=design1]").count(), 0);
  await input.fill("review");
  await page.getByRole("button", { name: "Design notes", exact: true }).click();
  await transcript.getByText("Review the café layout tomorrow.", { exact: true }).waitFor();
  assert.equal(await input.inputValue(), "<literal>");
  await page.getByRole("button", { name: "Disconnect", exact: true }).click();
  assert.equal(await status.textContent(), "Reconnect to search this thread.");
  assert.equal(await transcript.locator("article").count(), 0);
  await page.getByRole("button", { name: "Reconnect", exact: true }).click();
  await finder.getByText("Match 1 of 1 in loaded history.", { exact: true }).waitFor();
  assert.equal(await input.inputValue(), "<literal>");
  await input.focus();
  await input.press("Escape");
  assert.ok(!(await finder.isVisible()));
  assert.ok(await open.evaluate(node => node === document.activeElement));
  await open.click();
  await input.fill("café");
  for (const width of [320, 390, 768, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    assert.ok(await finder.isVisible());
    assert.ok(await input.isVisible());
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  }
  await page.emulateMedia({ colorScheme: "dark" });
  assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--canvas").trim()), "#141b1c");
  if (process.env.SCREENSHOT_DIR) {
    await page.screenshot({ path: join(process.env.SCREENSHOT_DIR, "desktop-dark-1440.png") });
  }
  await page.getByRole("button", { name: "Separate workspace", exact: true }).click();
  await transcript.getByText("No data from another workspace appears here.", { exact: true }).waitFor();
  assert.equal(await input.inputValue(), "");
  assert.equal(await transcript.locator("mark").count(), 0);
  const compositionFailures = [];
  async function compositionCase(name, test) {
    try { await test(); } catch (error) {
      compositionFailures.push(new Error(name, { cause: error }));
    }
  }
  const rooms = {
    design: ["Design notes", "design1"],
    review: ["Review notes", "review1"],
    second: ["Separate workspace", "other1"],
  };
  async function chooseRoom(room) {
    await page.getByRole("button", { name: rooms[room][0], exact: true }).click();
    await transcript.locator(`[data-message-id=${rooms[room][1]}]`).waitFor();
  }
  async function queryIs(value, selected, message) {
    assert.equal(await input.inputValue(), value, message);
    const mark = transcript.locator("mark[aria-current]");
    assert.equal(await mark.count(), selected === null ? 0 : 1, message);
    if (selected !== null) assert.equal(await mark.textContent(), selected, message);
  }
  async function beginComposition(value) {
    await input.focus();
    const field = await input.elementHandle();
    assert.ok(field);
    await field.evaluate((node, text) => {
      node.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true, data: "" }));
      node.value = text;
      node.dispatchEvent(new InputEvent("input", { bubbles: true, data: text,
        inputType: "insertCompositionText", isComposing: true }));
    }, value);
    return field;
  }
  async function hostSwitch(room) {
    await page.evaluate(key => document.getElementById(key).click(), room);
    await transcript.locator(`[data-message-id=${rooms[room][1]}]`).waitFor();
  }
  async function lateInput(field, value, inputType) {
    await field.evaluate((node, args) => {
      node.value = args.value;
      node.dispatchEvent(new InputEvent("input", { bubbles: true, data: args.value,
        inputType: args.inputType, isComposing: false }));
    }, { value, inputType });
  }
  async function endComposition(field, value) {
    await field.evaluate((node, text) => {
      node.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: text }));
    }, value);
  }
  async function freshTyping(value) {
    await input.focus();
    await page.keyboard.press("Control+a");
    await page.keyboard.type(value);
  }
  async function prime() {
    await chooseRoom("review");
    await input.fill("owner");
    await queryIs("owner", "owner", "Review prime");
    await chooseRoom("design");
    await input.fill("<literal>");
    await queryIs("<literal>", "<literal>", "Design prime");
  }
  await compositionCase("late non-composing input before obsolete compositionend", async () => {
    await prime();
    const old = await beginComposition("review");
    try {
      await hostSwitch("review");
      await lateInput(old, "review", "insertCompositionText");
      await endComposition(old, "review");
      await queryIs("owner", "owner", "Retained Review query");
      assert.equal(await status.textContent(), "Match 1 of 1.");
      assert.ok(await input.evaluate(node => node === document.activeElement));
      await chooseRoom("design");
      await queryIs("<literal>", "<literal>", "Original Design query retained");
    } finally { await old.dispose(); }
  });
  await compositionCase("obsolete compositionend before late final input", async () => {
    await prime();
    await chooseRoom("review");
    const old = await beginComposition("café");
    try {
      await hostSwitch("design");
      await endComposition(old, "café");
      await lateInput(old, "café", "insertFromComposition");
      await queryIs("<literal>", "<literal>", "Retained Design query");
    } finally { await old.dispose(); }
  });
  await compositionCase("new workspace typing survives obsolete field without end event", async () => {
    await prime();
    const old = await beginComposition("workspace");
    try {
      await hostSwitch("second");
      await queryIs("", null, "New authority starts blank");
      assert.ok(await input.evaluate(node => node === document.activeElement));
      await freshTyping("data");
      await queryIs("data", "data", "Fresh genuine typing");
      await endComposition(old, "workspace");
      await lateInput(old, "workspace", "insertFromComposition");
      await queryIs("data", "data", "Obsolete event cannot replace fresh typing");
    } finally { await old.dispose(); }
  });
  await compositionCase("same-scope composition and ordinary next input", async () => {
    await chooseRoom("review");
    await input.fill("owner");
    const current = await beginComposition("review");
    try {
      assert.equal(await transcript.locator("mark[aria-current]").textContent(), "owner");
      await endComposition(current, "review");
      await queryIs("review", "review", "Current composition commits");
      assert.ok(await current.evaluate(node => node.isConnected && node === document.activeElement));
      await freshTyping("owner");
      await queryIs("owner", "owner", "Ordinary input remains available");
    } finally { await current.dispose(); }
  });
  await compositionCase("disconnect cancels old composition without changing remembered query", async () => {
    await chooseRoom("review");
    await input.fill("owner");
    const old = await beginComposition("review");
    try {
      await page.evaluate(() => document.getElementById("network").click());
      assert.equal(await status.textContent(), "Reconnect to search this thread.");
      await endComposition(old, "review");
      await lateInput(old, "review", "insertFromComposition");
      await page.getByRole("button", { name: "Reconnect", exact: true }).click();
      await transcript.locator("[data-message-id=review1]").waitFor();
      await queryIs("owner", "owner", "Reconnect retains accepted query");
    } finally { await old.dispose(); }
  });
  if (compositionFailures.length) throw new AggregateError(compositionFailures,
    "Actual Chromium synthetic DOM composition-order cases failed.");
  const headers = await fetch(preview.url);
  assert.match(headers.headers.get("content-security-policy") ?? "", /connect-src 'none'/);
  assert.equal((await fetch(new URL("/README.md", preview.url))).status, 404);
  assert.equal((await fetch(preview.url, { method: "POST" })).status, 404);
  assert.deepEqual(external, []);
  assert.deepEqual(errors, []);
  process.stdout.write("Actual Chromium: keyboard, highlighting, history scope, pagination, reconnect, focus, 4 widths, dark theme and loopback isolation passed.\n");
} finally {
  try { await browser?.close(); } finally { await preview.close(); }
}
