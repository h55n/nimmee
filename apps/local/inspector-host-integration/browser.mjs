import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { startFixture } from "./server.ts";
import { privateCanary } from "./fixture.ts";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? "playwright-core");
const server = await startFixture();
let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, chromiumSandbox: true,
    args: ["--disable-dev-shm-usage", "--disable-gpu"] });
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: "block",
    extraHTTPHeaders: { "x-nimmee-fixture-session": server.session } });
  const page = await context.newPage();
  const unexpected = [];
  page.on("pageerror", error => unexpected.push(error.message));
  await page.route("**/*", route => {
    const req = route.request(), url = new URL(req.url());
    if (url.origin !== server.url || (req.method() !== "GET" && (req.method() !== "POST" || url.pathname !== "/fixture/select"))) {
      unexpected.push("Unexpected request");
      return route.abort();
    }
    return route.continue();
  });
  const rows = server.fixture.rows();
  const heading = page.getByRole("heading", { name: "Private inspector" });
  const choose = name => page.getByRole("navigation").getByRole("button", { name, exact: true });
  const status = page.locator("#inspector > [role=status]");
  const request = page.getByRole("region", { name: "Recorded request" });
  const history = page.getByRole("region", { name: "Recorded history" });
  const routine = page.getByRole("region", { name: "Missed-run what-if preview" });
  const ready = text => page.getByRole("status").filter({ hasText: text }).waitFor();
  const renderPlan = async () => {
    const selected = page.waitForResponse(response => response.url().endsWith("/fixture/select") &&
      response.request().headers()["x-inspector-choice"] === "plan");
    await choose("Delegation plan").click();
    await ready("Selected plan snapshot.");
    const headers = (await selected).request().headers();
    return { sequence: headers["x-inspector-sequence"], id: headers["x-inspector-page"] };
  };
  const readSelected = ({ sequence, id }) => fetch(server.url + "/fixture/read", { headers: {
    "x-nimmee-fixture-session": server.session, "x-inspector-page": id, "x-inspector-sequence": sequence,
  } });
  const expectClosed = async (trigger, selection) => {
    const clear = page.waitForResponse(response => response.url().endsWith("/fixture/select") &&
      response.request().headers()["x-inspector-choice"] === "clear");
    const [response] = await Promise.all([clear, (async () => {
      await trigger();
      assert.equal(await request.count(), 0, "Close removes the selected record");
      assert.ok(await heading.evaluate(el => el === document.activeElement), "Close restores focus to the host heading");
    })()]);
    assert.equal(response.status(), 200);
    assert.equal((await readSelected(selection)).status, 403);
  };
  const renderHuman = async owner => {
    await choose(owner ? "Human task as owner" : "Human task as assignee").click(); await ready("Selected task ready.");
  };
  const renderRoutine = async () => {
    await choose("Saved routine").click(); await ready("Refresh to inspect the hypothetical preview.");
    await routine.getByRole("button", { name: "Refresh preview" }).click();
    await ready("Hypothetical preview ready.");
  };
  await page.goto(server.url + "/");
  const output = process.env.INSPECTOR_SCREENSHOT_DIR;
  if (output) await mkdir(output, { recursive: true });
  for (const [name, render] of [["plan", renderPlan], ["routine", renderRoutine], ["owner", () => renderHuman(true)]]) {
    await render();
    for (const width of [320, 390, 1440]) for (const scale of [100, 200]) {
      await page.setViewportSize({ width, height: 844 });
      await page.evaluate(s => { document.documentElement.style.fontSize = s + "%"; }, scale);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), name + "/" + width + "/" + scale);
      const box = await choose("Delegation plan").boundingBox();
      assert.ok(box && box.height >= 44, name + "/" + width + "/" + scale);
      if (output && width === 390 && scale === 100) {
        await page.screenshot({ path: join(output, "synthetic-inspector-" + name + ".png"), fullPage: true });
      }
    }
    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() => { document.documentElement.style.fontSize = ""; });
  }
  const escapeSequence = await renderPlan();
  assert.match(await request.innerText(), /<b>fixture markup<\/b>/u);
  assert.equal(await request.locator("b").count(), 0);
  await choose("Human task as assignee").focus();
  await page.keyboard.press("Tab");
  assert.ok(await request.evaluate(el => el === document.activeElement));
  await page.keyboard.press("Tab");
  const closePlan = page.getByRole("button", { name: "Close plan" });
  assert.ok(await closePlan.evaluate(el => el === document.activeElement));
  await expectClosed(() => page.keyboard.press("Escape"), escapeSequence);
  const clickSequence = await renderPlan();
  await expectClosed(() => closePlan.click(), clickSequence);
  const enterSequence = await renderPlan();
  await closePlan.focus();
  await expectClosed(() => page.keyboard.press("Enter"), enterSequence);

  const beforeRoutine = server.fixture.reads().routineFences;
  await choose("Saved routine").click();
  await ready("Refresh to inspect the hypothetical preview.");
  assert.equal(server.fixture.reads().routineFences, beforeRoutine);
  assert.equal(await routine.locator("time").count(), 0);
  await routine.getByRole("button", { name: "Refresh preview" }).focus();
  await page.keyboard.press("Enter");
  await ready("Hypothetical preview ready.");
  assert.equal(server.fixture.reads().routineFences, beforeRoutine + 3);

  await renderHuman(true);
  assert.deepEqual(await history.locator("li strong").allTextContents(), ["Offered", "Accepted"]);
  await renderHuman(false);
  assert.equal(await history.locator("li").count(), 0);
  assert.match(await history.innerText(), /No history was supplied/u);
  assert.doesNotMatch(await page.locator("#inspector").innerText(), new RegExp(privateCanary));

  let entered, release;
  const waitForRead = new Promise(resolve => { entered = resolve; });
  const hold = new Promise(resolve => { release = resolve; });
  const planReads = server.fixture.reads().planReads;
  server.beforeRead(() => { server.beforeRead(undefined); entered(); return hold; });
  await choose("Delegation plan").click();
  try {
    await waitForRead;
    assert.equal(await history.count(), 0);
    await renderHuman(false);
  } finally { release(); }
  assert.equal(server.fixture.reads().planReads, planReads);
  assert.equal(await request.count(), 0);

  server.fixture.deny(true);
  await choose("Delegation plan").click();
  await status.getByText("Selected record unavailable.", { exact: false }).waitFor();
  assert.equal(await request.count(), 0);
  server.fixture.deny(false);
  const priorPage = await renderPlan();
  await page.reload();
  assert.equal(await request.count(), 0);
  assert.equal((await readSelected(priorPage)).status, 403);
  const reload = await renderPlan();
  assert.notEqual(reload.id, priorPage.id);
  assert.equal(reload.sequence, "1");
  assert.deepEqual(await page.evaluate(() => {
    window.dispatchEvent(new Event("offline"));
    return { count: document.querySelectorAll(".ndp").length, text: document.querySelector("#inspector > [role=status]").textContent };
  }), { count: 0, text: "Selection retired. Reconnect to choose again." });
  await page.getByRole("button", { name: "Reconnect", exact: true }).click();
  await status.getByText("Connection restored.", { exact: false }).waitFor();
  assert.equal(await request.count(), 0);
  await renderPlan();
  const second = await context.newPage();
  await second.goto(server.url + "/");
  await request.waitFor({ state: "detached", timeout: 4000 });
  await second.close();
  await page.reload();
  await renderPlan();
  await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
  assert.equal(await request.count(), 0);
  await page.reload();
  await renderPlan();
  await page.route("**/fixture/select", route => route.abort(), { times: 1 });
  await page.getByRole("button", { name: "Revoke access" }).click();
  await status.filter({ hasText: "Document retired." }).waitFor();
  await page.getByRole("button", { name: "Reconnect", exact: true }).click();
  await choose("Delegation plan").click();
  assert.equal(await request.count(), 0);
  assert.match(await status.innerText(), /Document retired/);
  await page.reload();
  await renderPlan();
  let resumeRevoke, started;
  const delayed = new Promise(resolve => { resumeRevoke = resolve; });
  const seen = new Promise(resolve => { started = resolve; });
  let overtook = false, released = false;
  await page.route("**/fixture/select", async route => {
    const action = route.request().headers()["x-inspector-choice"];
    if (action === "revoke") { started(); await delayed; }
    if (action === "reconnect" && !released) overtook = true;
    await route.continue();
  });
  await page.getByRole("button", { name: "Revoke access" }).click();
  assert.equal(await request.count(), 0);
  await page.getByRole("button", { name: "Reconnect", exact: true }).click();
  await seen;
  await choose("Delegation plan").click();
  assert.equal(await request.count(), 0);
  released = true;
  resumeRevoke();
  assert.equal(overtook, false);
  await status.filter({ hasText: "Connection restored." }).waitFor();
  await choose("Delegation plan").click();
  await status.filter({ hasText: "Selected record unavailable." }).waitFor();
  assert.equal(await request.count(), 0);
  assert.deepEqual(server.fixture.rows(), rows);
  assert.deepEqual(unexpected, []);
  await context.close();
  console.log("PASS actual sandboxed inspector: three reads, owner history, keyboard, stale selection, denied/reconnect, and 320/390/1440 widths at 100/200%");
} finally {
  await browser?.close();
  await server.close();
}
