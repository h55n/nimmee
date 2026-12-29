import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
const files = new Map([
  ["/transcripts/read", [new URL("./reader.html", import.meta.url), "text/html; charset=utf-8"]],
  ["/reader.mjs", [new URL("./reader.mjs", import.meta.url), "text/javascript; charset=utf-8"]],
  ["/reader-model.mjs", [new URL("./reader-model.mjs", import.meta.url), "text/javascript; charset=utf-8"]],
  ["/reader.css", [new URL("./reader.css", import.meta.url), "text/css; charset=utf-8"]],
  ["/", [new URL("./index.html", import.meta.url), "text/html; charset=utf-8"]],
  ["/index.html", [new URL("./index.html", import.meta.url), "text/html; charset=utf-8"]],
  ["/theme.js", [new URL("./theme.js", import.meta.url), "text/javascript; charset=utf-8"]],
  ["/message-blocks.mjs", [new URL("./message-blocks.mjs", import.meta.url), "text/javascript; charset=utf-8"]],
  ["/message-blocks.css", [new URL("./message-blocks.css", import.meta.url), "text/css; charset=utf-8"]],
  ["/app.mjs", [new URL("./app.mjs", import.meta.url), "text/javascript; charset=utf-8"]],
  ["/ui/shell-state.mjs", [new URL("../../packages/ui/shell-state.mjs", import.meta.url), "text/javascript; charset=utf-8"]],
  ["/ui/theme.css", [new URL("../../packages/ui/theme.css", import.meta.url), "text/css; charset=utf-8"]],
  ["/connector-catalog.mjs", [new URL("./connector-catalog.mjs", import.meta.url), "text/javascript; charset=utf-8"]],
  ["/connector-catalog.css", [new URL("./connector-catalog.css", import.meta.url), "text/css; charset=utf-8"]],
]);
import {renderPublicCatalogPage} from "./catalog-page.mjs";
const port = Number(process.env.PORT ?? 4175);
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error("PORT must be an integer between 1024 and 65535.");
const securityHeaders = {
  "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'none'; font-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
  "X-Content-Type-Options": "nosniff", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
};
const server = createServer(async (req, res) => {
  if (req.headers.host !== "127.0.0.1:" + port) { res.writeHead(403, securityHeaders).end(); return; }
  if (!["GET", "HEAD"].includes(req.method)) { res.writeHead(405, { ...securityHeaders, Allow: "GET, HEAD" }).end(); return; }
  const route=req.url?.split("?")[0];
  if(route==="/connectors/catalog"){
    try{
      const content=Buffer.from(renderPublicCatalogPage(),"utf8");
      res.writeHead(200,{...securityHeaders,"Content-Type":"text/html; charset=utf-8","Content-Length":content.length});
      res.end(req.method==="HEAD"?undefined:content);
    }catch{
      res.writeHead(503,{...securityHeaders,"Content-Type":"text/plain; charset=utf-8"});
      res.end(req.method==="HEAD"?undefined:"Public connector index unavailable.");
    }
    return;
  }
  const asset = files.get(route);
  if (!asset) { res.writeHead(404, securityHeaders).end("Not found"); return; }
  try {
    const content = await readFile(asset[0]);
    res.writeHead(200, { ...securityHeaders, "Content-Type": asset[1], "Content-Length": content.length });
    res.end(req.method === "HEAD" ? undefined : content);
  } catch { res.writeHead(500, securityHeaders).end("Preview asset could not load."); }
});
server.listen(port, "127.0.0.1", () => console.log("Nimmee fixture preview: http://127.0.0.1:" + port));
