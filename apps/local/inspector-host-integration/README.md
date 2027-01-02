# Private selected inspector host

One disposable host can inspect the selected delegation plan, saved routine or human task. The trusted parent supplies the current selection from its existing scope and borrow-only native handles. The adapter does not accept renderer-supplied identifiers or issue grants. Use `begin()` only after explicit selection. On selection loss, call `retire()`; on disconnect/reconnect, call `connection(false/true)`; on revocation, call `revoke()` and withdraw the actual host authorization. These events retire capabilities even when the next selection has the same IDs and revision. Reconnect neither reinstates prior selection nor changes the native permission.

A read checks the exact selected identities and revisions before, between, and after the native observations. The existing delegation broker decides inspection authority. Routine refresh runs the existing saved-state what-if preview and its resolver; no timer, scheduler tick or candidate execution runs. The human task consumer takes only authorized `inspect` and an owner-only contiguous page of at most 64 recent history rows ending at the exact inspected revision. It re-inspects before disclosure and does not pass evidence references through. A change or denial ends that capability with an opaque unavailable result. Separate snapshots are not a durable transaction across services. Native scope loss, reassignment, or revocation must be propagated synchronously to both parent adapters; the renderer cannot infer a silent change after disclosure.

The browser panel retires its result subtree and pending reads immediately on its lifecycle events. The fixture wires explicit routine Refresh, choice, close, Escape, loss, reconnect and revoke to that lifecycle. The fixed loopback harness admits one fixture document at a time; opening a new one retires old views and request counters without restoring removed authorization. Its synthetic credentials, test controls and SQLite seeds are never a production transport, sign-in or mount.

```sh
node --test apps/local/inspector-host-integration/integration.test.ts
PLAYWRIGHT_MODULE=/path/to/playwright-core/index.mjs CHROMIUM_PATH=/path/to/chromium \
  node apps/local/inspector-host-integration/browser.mjs
```

The browser runner requires Chromium sandbox support and optionally saves synthetic captures using `INSPECTOR_SCREENSHOT_DIR`. No dependencies, schema, deployment, external traffic or costs. Remove this folder and its change record to roll back. Production host, physical device/screen reader verification and #171 remain separate.
