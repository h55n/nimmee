const examples = new Map([
  ['url', 'https://example.invalid/synthetic-mcp'],
  ['stdio', 'npx demo-mcp-package@1.2.3'],
  ['json', '{\n  "mcpServers": {\n    "demo": { "type": "sse", "url": "https://example.invalid/synthetic-events" }\n  }\n}'],
]);
const guidance = new Map([
  ['invalid-input', 'Enter one URL, command or JSON configuration.'],
  ['input-limit', 'Reduce the size of the example or the number of entries.'],
  ['invalid-json', 'Correct the JSON syntax before reviewing again.'],
  ['duplicate-key', 'Remove duplicate or reserved JSON keys.'],
  ['unknown-field', 'Remove unsupported fields before reviewing again.'],
  ['ambiguous-transport', 'Choose exactly one transport for each entry.'],
  ['invalid-field', 'Check the types and formatting of configuration fields.'],
  ['unsupported-form', 'Use an explicit executable or a supported package launcher.'],
  ['unsafe-shell', 'Remove shell syntax, wrappers or inline evaluation. Use explicit arguments.'],
  ['unsafe-url', 'Use a clean HTTPS endpoint without credentials, a query or a fragment.'],
  ['literal-secret', 'Do not paste credentials. Use a synthetic reference to review this shape.'],
  ['unresolved-variable', 'References were not resolved. A separate authorized process would be needed.'],
  ['package-unpinned', 'Pin the package to an exact version before reviewing again.'],
  ['executable-review', 'An executable and its permissions would need a separate review.'],
  ['package-review', 'A package and its version, provenance and dependencies would need a separate review.'],
  ['destination-review', 'The destination and its access policy would need a separate review.'],
  ['loopback-review', 'A loopback destination requires separate host review.'],
]);
const labels = new Map([
  ['review-required', 'Parsed. Further approval would be required to use this configuration.'],
  ['blocked', 'Blocked. This example needs changes before it can be reviewed for use.'],
  ['rejected', 'Rejected. This example could not be accepted by the parser.'],
]);
const transports = ['stdio', 'streamable-http', 'sse'];
const byId = id => document.getElementById(id);
const [editor, open, close, example, load, config, review, status, result, heading, counts, list] = [
  'editor', 'open', 'close', 'example', 'load', 'config', 'review', 'status', 'result', 'result-heading', 'counts', 'diagnostics',
].map(byId);
let active;

function exact(value, keys) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}
function checked(value) {
  if (!exact(value, ['status', 'counts', 'diagnostics']) || !labels.has(value.status) ||
      !exact(value.counts, transports) || transports.some(key =>
        !Number.isInteger(value.counts[key]) || value.counts[key] < 0 || value.counts[key] > 32) ||
      !Array.isArray(value.diagnostics) || !value.diagnostics.length || value.diagnostics.length > guidance.size ||
      !value.diagnostics.every(code => guidance.has(code)) || new Set(value.diagnostics).size !== value.diagnostics.length) return null;
  const total = transports.reduce((sum, key) => sum + value.counts[key], 0);
  if (total > 32 || (value.status === 'rejected' ? total !== 0 : total < 1)) return null;
  return value;
}
function clearResult() {
  result.hidden = true;
  counts.textContent = '';
  list.replaceChildren();
}
function reset() {
  active?.abort();
  active = undefined;
  config.value = '';
  config.disabled = false;
  review.disabled = false;
  clearResult();
}
function choose() {
  reset();
  load.disabled = !examples.has(example.value);
  status.textContent = 'Enter synthetic text or load the selected example.';
}
function hide(moveFocus) {
  reset();
  editor.hidden = true;
  open.hidden = false;
  example.value = 'custom';
  load.disabled = true;
  status.textContent = 'Review panel closed. Nothing was kept.';
  if (moveFocus) open.focus();
}
function show() {
  choose();
  editor.hidden = false;
  open.hidden = true;
  example.focus();
}
function render(value) {
  status.textContent = labels.get(value.status);
  counts.textContent = `StdIO: ${value.counts.stdio} · Streamable HTTP: ${value.counts['streamable-http']} · SSE: ${value.counts.sse}`;
  for (const code of value.diagnostics) {
    const item = document.createElement('li');
    item.textContent = guidance.get(code);
    list.append(item);
  }
  result.hidden = false;
}
async function submit() {
  if (active || editor.hidden) return;
  const input = config.value;
  reset();
  if (!input.trim()) {
    status.textContent = 'Enter synthetic text to review.';
    config.focus();
    return;
  }
  if (new TextEncoder().encode(input).byteLength > 65_536) {
    status.textContent = guidance.get('input-limit');
    config.focus();
    return;
  }
  const controller = new AbortController();
  active = controller;
  config.disabled = true;
  review.disabled = true;
  status.textContent = 'Reviewing synthetic configuration…';
  try {
    const response = await fetch('/fixture/review', {
      method: 'POST', body: input, headers: { 'Content-Type': 'text/plain; charset=utf-8' },
      cache: 'no-store', redirect: 'error', signal: controller.signal,
    });
    if (!response.ok || response.headers.get('Content-Type') !== 'application/json; charset=utf-8') throw new Error();
    const value = checked(await response.json());
    if (!value) throw new Error();
    if (active !== controller) return;
    render(value);
    if (document.activeElement === document.body || document.activeElement === review) heading.focus();
  } catch {
    if (active !== controller) return;
    reset();
    status.textContent = 'Review unavailable. Enter synthetic text to try again.';
    if (document.activeElement === document.body || document.activeElement === review) config.focus();
  } finally {
    if (active === controller) {
      active = undefined;
      config.disabled = false;
      review.disabled = false;
    }
  }
}
open.addEventListener('click', show);
close.addEventListener('click', () => hide(true));
editor.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !event.defaultPrevented) hide(true);
});
window.addEventListener('pagehide', () => hide(false));
example.addEventListener('change', choose);
load.addEventListener('click', () => {
  choose();
  config.value = examples.get(example.value) ?? '';
  config.focus();
});
config.addEventListener('input', () => {
  clearResult();
  status.textContent = 'Ready to review synthetic text.';
});
review.addEventListener('click', submit);
show();
