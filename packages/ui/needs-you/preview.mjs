import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';

const files = new Map();
for (const [route, name, type] of [
  ['/', 'preview.html', 'text/html; charset=utf-8'],
  ['/theme.css', '../theme.css', 'text/css; charset=utf-8'],
  ['/inbox.css', 'inbox.css', 'text/css; charset=utf-8'],
  ['/fixture.css', 'fixture.css', 'text/css; charset=utf-8'],
  ['/preview.ts', 'preview.ts', 'text/javascript; charset=utf-8'],
  ['/model.ts', 'model.ts', 'text/javascript; charset=utf-8'],
  ['/view.ts', 'view.ts', 'text/javascript; charset=utf-8']
]) {
  const source = readFileSync(new URL(name, import.meta.url), 'utf8');
  const content = name.endsWith('.ts') ? ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 }
  }).outputText : source;
  files.set(route, { type, content });
}
const csp = "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'";
export async function startPreview() {
  let host = '';
  const server = createServer((req, res) => {
    const file = files.get(req.url);
    if (req.method !== 'GET' || req.headers.host !== host || !file) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('Not found');
      return;
    }
    res.writeHead(200, {
      'content-type': file.type, 'content-security-policy': csp, 'cache-control': 'no-store',
      'x-content-type-options': 'nosniff'
    }).end(file.content);
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  host = '127.0.0.1:' + server.address().port;
  return { url: 'http://' + host + '/', close: () => new Promise(resolve => server.close(resolve)) };
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const preview = await startPreview();
  process.stdout.write('Synthetic Needs You preview: ' + preview.url + '\n');
}
