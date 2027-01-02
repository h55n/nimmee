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
  await context.route("**/*", route => {
    const req = route.request(), url = new URL(req.url());
    if (url.origin !== server.url || (req.method() !== "GET" && (req.method() !== "POST" || url.pathname !== "/fixture/select"))) {
      unexpected.push("Unexpected request");
      return route.abort();
    }
    return route.continue();
  });
  let rows = server.fixture.rows();
  const choose = name => page.getByRole("navigation").getByRole("button", { name, exact: true });
  const status = page.locator("#inspector > [role=status]");
  const reconnect = page.getByRole("button", { name: "Reconnect", exact: true });
  const reloadView = page.getByRole("button", { name: "Reload inspector", exact: true });
  const focused = locator => locator.evaluate(el => el === document.activeElement);
  const request = page.getByRole("region", { name: "Recorded request" });
  const history = page.getByRole("region", { name: "Recorded history" });
  const task = page.getByRole("region", { name: "Human task inspection" });
  const refreshPlan = page.getByRole("button", { name: "Refresh plan", exact: true });
  const refreshTask = page.getByRole("button", { name: "Refresh task", exact: true });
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
      assert.ok(await focused(choose("Delegation plan")), "Close returns focus to the opener");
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
      if (name === "owner" || name === "plan") {
        const refreshBox = await (name === "plan" ? refreshPlan : refreshTask).boundingBox();
        assert.ok(refreshBox && refreshBox.height >= 44, "Refresh button/" + width + "/" + scale);
      }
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
  assert.ok(await focused(refreshPlan), "Refresh plan is keyboard reachable");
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

  assert.deepEqual(server.fixture.rows(), rows);
  await renderHuman(true);
  server.fixture.mutateHuman();
  rows = server.fixture.rows();
  const holdRead = () => {
    let entered, release;
    const started = new Promise(resolve => { entered = resolve; });
    const hold = new Promise(resolve => { release = resolve; });
    server.beforeRead(() => { server.beforeRead(undefined); entered(); return hold; });
    return { started, release };
  };
  let held = holdRead();
  await refreshTask.focus();
  await page.keyboard.press("Enter");
  try {
    await held.started;
    assert.equal(await task.count(), 0, "Refresh retires the old inspection and history before the new read");
    assert.equal(await history.count(), 0);
    assert.ok(await focused(page.getByRole("heading", { name: "Private inspector" })));
  } finally { held.release(); }
  await status.filter({ hasText: "Task refreshed." }).waitFor();
  assert.ok(await focused(refreshTask), "Keyboard focus returns after a successful refresh");
  assert.deepEqual(await history.locator("li strong").allTextContents(), ["Offered", "Accepted", "Blocked"]);
  assert.match(await task.innerText(), /Recorded revision\s+3/u);
  const buttonBox = await refreshTask.boundingBox();
  assert.ok(buttonBox && buttonBox.height >= 44);
  if (output) await page.screenshot({ path: join(output, "synthetic-inspector-task-refreshed.png"), fullPage: true });

  held = holdRead();
  await refreshTask.focus();
  await page.keyboard.press("Enter");
  try {
    await held.started;
    await choose("Human task as owner").focus();
  } finally { held.release(); }
  await status.filter({ hasText: "Task refreshed." }).waitFor();
  assert.ok(await focused(choose("Human task as owner")), "Refresh does not steal moved focus");

  held = holdRead();
  await refreshTask.click();
  try {
    await held.started;
    await renderHuman(false);
  } finally { held.release(); }
  assert.equal(await history.locator("li").count(), 0, "Superseded owner refresh never reveals owner history to assignee view");
  assert.deepEqual(server.fixture.rows(), rows);

  await renderPlan();
  server.fixture.mutatePlan();
  rows = server.fixture.rows();
  held = holdRead();
  await refreshPlan.focus();
  await page.keyboard.press("Enter");
  try {
    await held.started;
    assert.equal(await request.count(), 0, "Plan refresh retires recorded request before the new read");
    assert.equal(await page.locator(".ndp").count(), 0);
    assert.ok(await focused(page.getByRole("heading", { name: "Private inspector" })));
  } finally { held.release(); }
  await status.filter({ hasText: "Plan refreshed." }).waitFor();
  assert.ok(await focused(refreshPlan));
  assert.match(await page.locator(".ndp").innerText(), /Plan version\s+1/u);
  if (output) await page.screenshot({ path: join(output, "synthetic-inspector-plan-refreshed.png"), fullPage: true });

  held = holdRead();
  await refreshPlan.focus();
  await page.keyboard.press("Enter");
  try {
    await held.started;
    await choose("Delegation plan").focus();
  } finally { held.release(); }
  await status.filter({ hasText: "Plan refreshed." }).waitFor();
  assert.ok(await focused(choose("Delegation plan")), "Plan refresh does not steal moved focus");

  held = holdRead();
  await refreshPlan.click();
  try {
    await held.started;
    await renderHuman(false);
  } finally { held.release(); }
  assert.equal(await request.count(), 0, "Superseded plan refresh cannot restore recorded request");
  assert.equal(await history.locator("li").count(), 0);
  assert.deepEqual(server.fixture.rows(), rows);

  await renderPlan();
  held = holdRead();
  await refreshPlan.focus();
  await page.keyboard.press("Enter");
  try {
    await held.started;
    server.fixture.mutatePlan();
    rows = server.fixture.rows();
  } finally { held.release(); }
  await status.filter({ hasText: "Selected record unavailable." }).waitFor();
  assert.equal(await request.count(), 0);
  assert.equal(await refreshPlan.count(), 0);
  await renderPlan();
  assert.match(await page.locator(".ndp").innerText(), /Plan version\s+2/u);
  server.fixture.onPlanRead(() => { server.fixture.onPlanRead(undefined); server.fixture.deny(true); });
  await refreshPlan.focus();
  await page.keyboard.press("Enter");
  await status.filter({ hasText: "Selected record unavailable." }).waitFor();
  assert.equal(await request.count(), 0);
  assert.equal(await refreshPlan.count(), 0);
  server.fixture.deny(false);

  await renderHuman(false);
  server.fixture.reassignHuman();
  rows = server.fixture.rows();
  await refreshTask.focus();
  await page.keyboard.press("Enter");
  await status.filter({ hasText: "Selected record unavailable." }).waitFor();
  assert.equal(await history.count(), 0);
  assert.equal(await task.count(), 0);
  assert.equal(await refreshTask.count(), 0);
  await renderHuman(true);
  assert.deepEqual(await history.locator("li strong").allTextContents(), ["Offered", "Accepted", "Blocked", "Offered"]);

  let entered, release;
  const waitForRead = new Promise(resolve => { entered = resolve; });
  const hold = new Promise(resolve => { release = resolve; });
  const planReads = server.fixture.reads().planReads;
  server.beforeRead(() => { server.beforeRead(undefined); entered(); return hold; });
  await choose("Delegation plan").click();
  try {
    await waitForRead;
    assert.equal(await history.count(), 0);
    await renderRoutine();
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
  await request.focus();
  assert.deepEqual(await page.evaluate(() => {
    window.dispatchEvent(new Event("offline"));
    return { count: document.querySelectorAll(".ndp").length, text: document.querySelector("#inspector > [role=status]").textContent };
  }), { count: 0, text: "Connection lost. When online, choose Reconnect to check the connection." });
  assert.ok(await focused(reconnect), "Loss returns focus to the available recovery action");
  assert.equal(await choose("Delegation plan").isDisabled(), true);
  await page.evaluate(() => {
    Object.defineProperty(navigator, "onLine", { configurable: true, value: false });
    window.dispatchEvent(new Event("offline"));
  });
  const heading = page.getByRole("heading", { name: "Private inspector" });
  assert.ok(await focused(heading), "Focus on Reconnect recovers to the heading when it becomes unavailable");
  assert.equal(await reconnect.isDisabled(), true);
  const autoReconnects = [];
  const trackReconnect = req => {
    if (req.headers()["x-inspector-choice"] === "reconnect") autoReconnects.push(req.url());
  };
  page.on("request", trackReconnect);
  const reconnectBaseline = await page.evaluate(async () => {
    delete navigator.onLine;
    window.dispatchEvent(new Event("online"));
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    return document.querySelector("#inspector > [role=status]").textContent;
  });
  page.off("request", trackReconnect);
  assert.match(reconnectBaseline, /Connection lost/u, "Online alone does not reconnect");
  assert.deepEqual(autoReconnects, []);
  assert.ok(await focused(heading), "Coming online does not move focus or reconnect");
  for (let index = 0; index < 3; index++) await page.keyboard.press("Tab");
  assert.ok(await focused(reconnect), "Reconnect is keyboard reachable again");
  await page.keyboard.press("Enter");
  await status.filter({ hasText: "Connection restored." }).waitFor();
  assert.equal(await request.count(), 0);
  assert.equal(await choose("Delegation plan").isEnabled(), true);
  assert.ok(await focused(choose("Delegation plan")), "Reconnect directs retained focus to the next choice");
  await renderPlan();
  await request.focus();
  await page.evaluate(() => window.dispatchEvent(new Event("offline")));
  assert.ok(await focused(reconnect));
  let releaseReconnect, signalReconnect;
  const heldReconnect = new Promise(resolve => { releaseReconnect = resolve; });
  const enteredReconnect = new Promise(resolve => { signalReconnect = resolve; });
  const holdReconnect = async route => {
    if (route.request().headers()["x-inspector-choice"] !== "reconnect") return route.fallback();
    signalReconnect();
    await heldReconnect;
    return route.fallback();
  };
  await page.route("**/fixture/select", holdReconnect);
  await page.keyboard.press("Enter");
  await enteredReconnect;
  const disconnect = page.getByRole("button", { name: "Disconnect", exact: true });
  try { await page.keyboard.press("Shift+Tab"); assert.ok(await focused(disconnect)); }
  finally { releaseReconnect(); }
  await status.filter({ hasText: "Connection restored." }).waitFor();
  await page.unroute("**/fixture/select", holdReconnect);
  assert.ok(await focused(disconnect), "Async reconnect does not steal focus from another control");
  await renderPlan();
  await request.focus();
  const second = await context.newPage();
  await second.goto(server.url + "/");
  await request.waitFor({ state: "detached", timeout: 4000 });
  assert.ok(await focused(reloadView), "An externally retired document directs affected focus to Reload");
  assert.match(await status.innerText(), /no longer active.+Reload/u);
  assert.match(await reloadView.getAttribute("aria-describedby"), /inspector-status/u);
  assert.equal(await reconnect.isDisabled(), true);
  await second.close();
  await Promise.all([page.waitForNavigation(), page.keyboard.press("Enter")]);
  assert.equal(await request.count(), 0, "A new document does not reopen a record");
  await renderPlan();
  await request.focus();
  await page.evaluate(() => {
    window.dispatchEvent(new Event("pagehide"));
    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
  });
  assert.equal(await request.count(), 0);
  assert.ok(await focused(reloadView), "Restored retired page makes Reload reachable");
  await Promise.all([page.waitForNavigation(), page.keyboard.press("Enter")]);
  assert.equal(await request.count(), 0);
  await renderPlan();
  await page.route("**/fixture/select", route => route.abort(), { times: 1 });
  const revoke = page.getByRole("button", { name: "Revoke access" });
  await revoke.focus();
  await page.keyboard.press("Enter");
  await status.filter({ hasText: "Access withdrawal was not confirmed." }).waitFor();
  assert.ok(await focused(reloadView), "Failed withdrawal puts focus on the explicit Reload action");
  assert.equal(await reconnect.isDisabled(), true);
  assert.equal(await choose("Delegation plan").isDisabled(), true);
  assert.equal(await request.count(), 0);
  for (const width of [320, 390, 1440]) for (const scale of [100, 200]) {
    await page.setViewportSize({ width, height: 844 });
    await page.evaluate(s => { document.documentElement.style.fontSize = s + "%"; }, scale);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "Reload/" + width + "/" + scale);
    const box = await reloadView.boundingBox();
    assert.ok(box && box.height >= 44);
    if (output && width === 390 && scale === 100) {
      await page.screenshot({ path: join(output, "synthetic-inspector-reload.png"), fullPage: true });
    }
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await Promise.all([page.waitForNavigation(), page.keyboard.press("Enter")]);
  assert.equal(await request.count(), 0);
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
  assert.equal(await choose("Delegation plan").isDisabled(), true);
  assert.equal(await request.count(), 0);
  released = true;
  resumeRevoke();
  assert.equal(overtook, false);
  await status.filter({ hasText: "Connection restored. Access remains revoked." }).waitFor();
  await choose("Delegation plan").click();
  await status.filter({ hasText: "Selected record unavailable." }).waitFor();
  assert.equal(await request.count(), 0);
  assert.deepEqual(server.fixture.rows(), rows);
  assert.deepEqual(unexpected, []);
  await context.close();
  console.log("PASS actual sandboxed inspector: three reads, owner history, keyboard, stale selection, denied/reconnect, explicit keyboard reload, task and plan refresh/reassignment/version drift/supersession, and 320/390/1440 widths at 100/200%");
} finally {
  await browser?.close();
  await server.close();
}
