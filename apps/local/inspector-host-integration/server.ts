import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { stripTypeScriptTypes } from "node:module";
import { choices, makeFixture } from "./fixture.ts";

const own = "/apps/local/inspector-host-integration/";
const ui = "/packages/ui/";
const security = {
  "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=()",
};
const assetList = [
  ["/", "./preview.html"],
  [own + "preview.css", "./preview.css"],
  [own + "client.ts", "./client.ts"],
  [own + "panel.ts", "./panel.ts"],
  [ui + "theme.css", "../../../packages/ui/theme.css"],
  [ui + "delegation-plan/view.css", "../../../packages/ui/delegation-plan/view.css"],
  [ui + "delegation-plan/view.ts", "../../../packages/ui/delegation-plan/view.ts"],
  [ui + "delegation-plan/presentation.ts", "../../../packages/ui/delegation-plan/presentation.ts"],
  [ui + "routine-missed-preview/preview.css", "../../../packages/ui/routine-missed-preview/preview.css"],
  [ui + "routine-missed-preview/view.ts", "../../../packages/ui/routine-missed-preview/view.ts"],
  [ui + "routine-missed-preview/model.ts", "../../../packages/ui/routine-missed-preview/model.ts"],
  [ui + "human-task-inspection/view.css", "../../../packages/ui/human-task-inspection/view.css"],
  [ui + "human-task-inspection/view.ts", "../../../packages/ui/human-task-inspection/view.ts"],
] as const;

async function loadAssets() {
  return new Map(await Promise.all(assetList.map(async ([key, file]) => {
    const value = await readFile(new URL(file, import.meta.url), "utf8");
    const type = file.endsWith(".ts") ? "text/javascript" : file.endsWith(".css") ? "text/css" : "text/html";
    return [key, { value: file.endsWith(".ts") ? stripTypeScriptTypes(value) : value, type }] as const;
  })));
}

function header(req: IncomingMessage, key: string) {
  const values = req.headersDistinct[key];
  if (values === undefined) return undefined;
  if (values.length !== 1) throw new Error("Unavailable");
  return values[0];
}
function respond(res: ServerResponse, status: number, value: string, type = "application/json") {
  res.writeHead(status, { ...security, "Content-Type": type + "; charset=utf-8", "Content-Length": Buffer.byteLength(value) }).end(value);
}
function deny(res: ServerResponse, status = 403) { respond(res, status, '{"code":"unavailable"}'); }
function sequence(value: string | undefined): number {
  if (!value || !/^[1-9][0-9]{0,14}(?![\s\S])/u.test(value)) throw new Error("Unavailable");
  return Number(value);
}

export async function startFixture() {
  const assets = await loadAssets();
  const fixture = makeFixture();
  const session = randomUUID();
  let hostname = "", origin = "", pageId = "", closed = false, revision = 0;
  let watcher: ServerResponse | undefined;
  let active: ReturnType<ReturnType<typeof makeFixture>["choose"]> = null;
  let beforeRead: (() => Promise<void>) | undefined;
  const server = createServer({ maxHeaderSize: 4096 }, (req, res) => {
    void (async () => {
      try {
        if (closed || req.rawHeaders.length > 48 || header(req, "host") !== hostname ||
            header(req, "transfer-encoding") !== undefined || ![undefined, "0"].includes(header(req, "content-length"))) return deny(res);
        const source = header(req, "origin");
        if (source !== undefined && source !== origin) return deny(res);
        if (req.method === "POST" && source !== origin) return deny(res);
        const path = req.url ?? "";
        const asset = assets.get(path);
        if (req.method === "GET" && asset && path !== "/") return respond(res, 200, asset.value, asset.type);
        if (header(req, "x-nimmee-fixture-session") !== session) return deny(res);
        if (req.method === "GET" && asset && path === "/") {
          watcher?.end();
          watcher = undefined;
          pageId = randomUUID();
          revision = 0;
          active = null;
          fixture.clear();
          return respond(res, 200, asset.value
            .replace('name="fixture-session" content=""', 'name="fixture-session" content="' + session + '"')
            .replace('name="fixture-page" content=""', 'name="fixture-page" content="' + pageId + '"'), asset.type);
        }
        const admittedPage = header(req, "x-inspector-page");
        if (!pageId || admittedPage !== pageId) return deny(res);
        if (req.method === "GET" && path === "/fixture/retirement") {
          if (watcher) return deny(res);
          watcher = res;
          res.once("close", () => { if (watcher === res) watcher = undefined; });
          res.writeHead(200, { ...security, "Content-Type": "application/octet-stream" });
          res.flushHeaders();
          return;
        }
        if (req.method === "POST" && path === "/fixture/select") {
          const next = sequence(header(req, "x-inspector-sequence"));
          const action = header(req, "x-inspector-choice");
          const choice = choices.find(k => k === action);
          if (!choice && action !== "refresh-task" && action !== "refresh-plan" && action !== "clear" && action !== "loss" && action !== "reconnect" && action !== "revoke") return deny(res);
          if (next <= revision) return deny(res);
          const previous = active, adjacent = next === revision + 1;
          revision = next;
          active = null;
          if (action === "refresh-task" || action === "refresh-plan") {
            active = adjacent ? previous?.refreshSelected(action === "refresh-task" ? "human" : "plan") ?? null : null;
            if (!active) { fixture.clear(); return deny(res); }
            return respond(res, 200, "null");
          }
          if (choice) {
            active = fixture.choose(choice);
            if (!active) return deny(res);
            return respond(res, 200, JSON.stringify(active.selection));
          }
          if (action === "loss") fixture.lose();
          else if (action === "reconnect") fixture.reconnect();
          else if (action === "revoke") fixture.revoke();
          else fixture.clear();
          return respond(res, 200, "null");
        }
        if (req.method === "GET" && path === "/fixture/read") {
          const seq = sequence(header(req, "x-inspector-sequence"));
          const selected = active;
          if (seq !== revision || !selected) return deny(res);
          if (beforeRead) await beforeRead();
          if (closed || admittedPage !== pageId || seq !== revision || selected !== active || res.destroyed) return deny(res);
          const snapshot = selected.read();
          if (closed || admittedPage !== pageId || seq !== revision || selected !== active) return deny(res);
          if (!snapshot) {
            active = null;
            selected.retireSelected();
            return deny(res);
          }
          if (res.destroyed) return deny(res);
          return respond(res, 200, JSON.stringify(snapshot));
        }
        return deny(res, 404);
      } catch { if (!res.destroyed && !res.headersSent) deny(res); }
    })();
  });
  server.headersTimeout = 5000;
  server.requestTimeout = 5000;
  server.keepAliveTimeout = 500;
  try {
    await new Promise<void>((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Fixture unavailable");
    hostname = "127.0.0.1:" + address.port;
    origin = "http://" + hostname;
    return {
      url: origin,
      session,
      fixture,
      beforeRead(hook: typeof beforeRead) { beforeRead = hook; },
      async close() {
        if (closed) return;
        closed = true;
        watcher?.end();
        active = null;
        fixture.revoke();
        try {
          await new Promise<void>((resolve, reject) => {
            server.close(error => error ? reject(error) : resolve());
            server.closeAllConnections();
          });
        } finally { fixture.close(); }
      },
    };
  } catch (error) { server.close(); fixture.close(); throw error; }
}
