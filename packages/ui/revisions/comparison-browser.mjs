import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { stripTypeScriptTypes } from "node:module";
import { join } from "node:path";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? "playwright-core");
const html = `<!doctype html><html lang="en" data-theme="system"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Local revision comparison fixture</title><link rel="stylesheet" href="/theme.css"><link rel="stylesheet" href="/comparison-view.css">
<script type="module" src="/fixture.js"></script></head><body><main id="fixture"></main></body></html>`;
const fixture = `
import { mountRevisionComparison } from "/comparison-view.ts";
const first = { id: "first", ordinal: "1", createdAt: "2026-12-29T01:00:00.000Z", authorLabel: "Fixture editor", summary: "", kind: "text" };
const second = { ...first, id: "second", ordinal: "2" };
const artifact = { artifactId: "local-demo", title: "Synthetic <em>revision</em>", revisions: [first, second] };
const pair = { artifactId: artifact.artifactId, leftRevisionId: first.id, rightRevisionId: second.id };
const common = Array.from({ length: 110 }, (_, index) => "Synthetic sample line " + (index + 1)).join("\\n");
const marker = "<img src='https://example.invalid/never' onerror='globalThis.fixtureExecuted=true'>";
const exact = { artifact, left: { artifactId: artifact.artifactId, revisionId: first.id, text: "Old heading\\n" + common + "\\n" + marker + "\\nالنسخة\\n" },
  right: { artifactId: artifact.artifactId, revisionId: second.id, text: "New heading\\n" + common + "\\n" + marker + "\\nالنسخة\\n" } };
const partial = { artifact, left: { ...exact.left, text: "Common prefix\\n" + "left\\n".repeat(600) + "Common suffix" },
  right: { ...exact.right, text: "Common prefix\\n" + "right\\n".repeat(600) + "Common suffix" } };
globalThis.fixture = { exact, partial, pair, marker, view: mountRevisionComparison(document.getElementById("fixture")) };
`;
const modules = new Map([["/", { mime: "text/html; charset=utf-8", body: html }], ["/fixture.js", { mime: "text/javascript; charset=utf-8", body: fixture }]]);
modules.set("/theme.css", { mime: "text/css; charset=utf-8", body: await readFile(new URL("../theme.css", import.meta.url), "utf8") });
for (const name of ["comparison-view.ts", "presentation.ts", "comparison-view.css"]) {
  const buffer = await readFile(new URL(name, import.meta.url), "utf8");
  const css = name.endsWith(".css");
  modules.set("/" + name, { mime: css ? "text/css; charset=utf-8" : "text/javascript; charset=utf-8", body: css ? buffer : stripTypeScriptTypes(buffer) });
}

const server = createServer((request, response) => {
  const entry = request.method === "GET" && modules.get(request.url ?? "");
  if (!entry) { response.writeHead(404).end(); return; }
  response.writeHead(200, {
    "Content-Type": entry.mime,
    "Cache-Control": "no-store",
    "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'none'; base-uri 'none'; form-action 'none'",
    "X-Content-Type-Options": "nosniff",
  }).end(entry.body);
});
await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
const url = "http://127.0.0.1:" + server.address().port + "/";
let browser;
try {
  browser = await chromium.launch({ chromiumSandbox: true, executablePath: process.env.CHROMIUM_PATH });
  const context = await browser.newContext({ serviceWorkers: "block", viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  const errors = [];
  const requests = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.route("**/*", route => {
    const target = route.request().url();
    if (!target.startsWith(url) || route.request().method() !== "GET") {
      errors.push("Unexpected request " + target); return route.abort();
    }
    requests.push(target.slice(url.length));
    return route.continue();
  });

  await page.goto(url);
  await page.waitForFunction(() => globalThis.fixture);
  const tab = name => page.getByRole("tab", { name, exact: true });
  const preview = page.getByRole("region", { name: "Comparison lines" });
  const left = page.getByRole("region", { name: "Left source" });
  const right = page.getByRole("region", { name: "Right source" });
  const status = page.getByRole("status");
  const focus = () => page.evaluate(() => document.activeElement?.textContent);
  const exact = () => page.evaluate(() => fixture.view.select(fixture.pair).show(fixture.exact));
  const reported = [
    await exact() === true,
    (await page.getByRole("heading", { name: "Synthetic <em>revision</em>" }).count()) === 1,
    (await page.locator(".nrc img, .nrc em").count()) === 0,
    (await page.locator(".nrc code").allTextContents()).some(line => line.includes("onerror=")),
    (await page.locator("[data-kind=inserted]").innerText()).includes("Inserted, right 1, LF"),
    (await page.locator("[data-kind=deleted]").innerText()).includes("Deleted, left 1, LF"),
  ];
  assert(reported.every(Boolean), "Exact changes and literal text must remain visible without markup");
  assert.match(await page.locator(".nrc").innerText(), /112 unchanged, 1 deleted, 1 inserted/u);
  if (process.env.REVISION_SCREENSHOT_DIR) {
    await mkdir(process.env.REVISION_SCREENSHOT_DIR, { recursive: true });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: join(process.env.REVISION_SCREENSHOT_DIR, "preview-390.png"), fullPage: true });
    await page.setViewportSize({ width: 1440, height: 900 });
  }

  await tab("Preview").focus();
  await page.keyboard.press("Tab");
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("aria-label")), "Comparison lines");
  await preview.evaluate(element => { globalThis.fixtureScrollEnded = false; element.addEventListener("scrollend", () => { globalThis.fixtureScrollEnded = true; }, { once: true }); });
  await page.keyboard.press("PageDown");
  await page.waitForFunction(() => globalThis.fixtureScrollEnded && document.activeElement.scrollTop > 0);
  const previewScroll = await preview.evaluate(element => element.scrollTop);
  await tab("Preview").focus();
  await page.keyboard.press("ArrowRight");
  assert.equal(await focus(), "Source");
  assert.equal(await tab("Source").getAttribute("aria-selected"), "true");
  assert.equal(await preview.count(), 0);
  assert.equal(await left.evaluate(element => element.scrollTop), 0);
  assert.equal(await right.evaluate(element => element.scrollTop), 0);
  assert.equal((await left.locator("pre").textContent()).includes("Old heading"), true);
  assert.equal((await right.locator("pre").textContent()).includes("New heading"), true);
  await left.evaluate(element => { element.scrollTop = 140; });
  await right.evaluate(element => { element.scrollTop = 280; });
  const leftScroll = await left.evaluate(element => element.scrollTop);
  const rightScroll = await right.evaluate(element => element.scrollTop);
  assert(leftScroll > 0 && rightScroll > leftScroll);
  await tab("Source").focus();
  await page.keyboard.press("Home");
  assert.equal(await focus(), "Preview");
  assert.equal(await preview.evaluate(element => element.scrollTop), previewScroll);
  await page.keyboard.press("End");
  assert.equal(await focus(), "Source");
  assert.equal(await left.evaluate(element => element.scrollTop), leftScroll);
  assert.equal(await right.evaluate(element => element.scrollTop), rightScroll);
  assert.equal(await page.evaluate(() => Boolean(globalThis.fixtureExecuted)), false);

  const stale = await page.evaluate(() => {
    const old = fixture.view.select(fixture.pair);
    const current = fixture.view.select(fixture.pair);
    const late = old.show(fixture.exact);
    const newer = current.show(fixture.partial);
    const replay = current.show(fixture.exact);
    return { late, newer, replay };
  });
  assert.deepEqual(stale, { late: false, newer: true, replay: false });
  assert.match(await page.locator(".nrc").innerText(), /Total change counts are unavailable/u);
  assert.match(await page.locator("[data-kind=omitted]").innerText(), /600 left lines and 600 right lines not compared/u);
  assert.doesNotMatch(await page.locator(".nrc").innerText(), /0 deleted, 0 inserted/u);
  assert.equal(await preview.evaluate(element => element.scrollTop), 0);
  await preview.focus();
  await page.evaluate(() => fixture.view.clear());
  assert.equal(await focus(), "Revision comparison");
  assert.equal(await tab("Preview").count(), 0);
  assert.match(await status.innerText(), /Choose two visible revisions/u);
  for (const kind of ["cross-artifact", "reversed", "none", "disconnected", "unsafe", "malformed", "non-text", "accessor"]) {
    const failClosed = await page.evaluate(kind => {
      const current = fixture.view.select(fixture.pair);
      const value = structuredClone(fixture.exact);
      if (kind === "cross-artifact") value.right.artifactId = "other";
      if (kind === "reversed") [value.left, value.right] = [value.right, value.left];
      if (kind === "unsafe") value.left.text = "\u202e";
      if (kind === "malformed") value.artifact.revisions = [];
      if (kind === "non-text") value.artifact.revisions[1].kind = "other";
      if (kind === "accessor") Object.defineProperty(value, "right", { get() { globalThis.fixtureExecuted = true; } });
      if (kind === "none") current.unavailable();
      if (kind === "disconnected") fixture.view.clear();
      return current.show(value);
    }, kind);
    assert.equal(failClosed, false, kind);
    assert.equal(await tab("Preview").count(), 0, kind);
    assert.equal(await page.locator(".nrc code, .nrc pre").count(), 0, kind);
  }
  assert.equal(await page.evaluate(() => Boolean(globalThis.fixtureExecuted)), false);
  const reentered = await page.evaluate(() => {
    const old = fixture.view.select(fixture.pair);
    const record = new Proxy(fixture.exact, {
      getOwnPropertyDescriptor(target, key) {
        if (key === "artifact") fixture.view.clear();
        return Reflect.getOwnPropertyDescriptor(target, key);
      },
    });
    return old.show(record);
  });
  assert.equal(reentered, false);
  assert.match(await status.innerText(), /Choose two visible revisions/u);
  assert.equal(await page.locator(".nrc code, .nrc pre").count(), 0);
  assert.equal(await exact(), true);
  const invalidPairClears = await page.evaluate(() => {
    try { fixture.view.select({ ...fixture.pair, rightRevisionId: fixture.pair.leftRevisionId }); }
    catch (error) { return error instanceof TypeError; }
    return false;
  });
  assert.equal(invalidPairClears, true);
  assert.equal(await tab("Preview").count(), 0);
  assert.equal(await page.locator(".nrc code, .nrc pre").count(), 0);
  const reenteredPair = await page.evaluate(() => {
    let later;
    const pair = new Proxy(fixture.pair, {
      getOwnPropertyDescriptor(target, key) {
        if (key === "artifactId") later = fixture.view.select(fixture.pair);
        return Reflect.getOwnPropertyDescriptor(target, key);
      },
    });
    const earlier = fixture.view.select(pair);
    return [earlier.show(fixture.exact), later?.show(fixture.partial)];
  });
  assert.deepEqual(reenteredPair, [false, true]);
  assert.match(await page.locator(".nrc").innerText(), /Total change counts are unavailable/u);

  for (const width of [320, 390, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
    assert.equal(await exact(), true);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await tab("Source").click();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    const height = (await tab("Source").boundingBox()).height;
    assert.ok(height >= 44);
    if (process.env.REVISION_SCREENSHOT_DIR) {
      await mkdir(process.env.REVISION_SCREENSHOT_DIR, { recursive: true });
      await page.screenshot({ path: join(process.env.REVISION_SCREENSHOT_DIR, `source-${width}-200text.png`), fullPage: true });
    }
  }
  await page.emulateMedia({ colorScheme: "dark", forcedColors: "active" });
  await tab("Source").press("ArrowLeft");
  assert.equal(await focus(), "Preview");
  assert.notEqual(await tab("Preview").evaluate(node => getComputedStyle(node).outlineStyle), "none");
  assert.equal(await page.evaluate(() => localStorage.length + sessionStorage.length), 0);
  assert.deepEqual(errors, []);
  assert.deepEqual([...new Set(requests)].sort(), ["", "comparison-view.css", "comparison-view.ts", "fixture.js", "presentation.ts", "theme.css"]);
  console.log("Revision comparison: exact and partial, literal DOM, keyboard/focus, 3 independent scroll offsets, stale scope reset and 320/390/1440 CSS px at 200% text passed in sandboxed Chromium.");
} finally {
  try { await browser?.close(); } finally { await new Promise(resolve => server.close(resolve)); }
}
