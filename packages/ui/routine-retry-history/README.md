# Read-only routine retry history (synthetic)

Issue #500, D-155. Isolated client display for the child projection defined by #494 (exact head 1270dbb794f67648c652c53dd884f53bceebf7d7). This is not a production or desktop-shell integration and does not open the fixture endpoint.

Run on the repository's Node 24 / TypeScript installation:
- node --test packages/ui/routine-retry-history/model.test.ts
- node packages/ui/routine-retry-history/preview.mjs (loopback synthetic demonstration only)
- Optional browser gate: install the locally approved Python Playwright test runner separately, set CHROMIUM_PATH to the sandbox-capable Chromium binary, and run python packages/ui/routine-retry-history/browser.py. RETRY_HISTORY_SCREENSHOT optionally records a local synthetic screenshot.

The model's transport interface is for a caller which has independently established exact actor/workspace/routine scope and current authority epoch, routine revision and grant revision. Each read captures a frozen scope, cursor and limit; the wire response remains exactly {rows:[{child,parent,status}],next}. It cannot authenticate a response's tenant independently because the wire projection intentionally has no scope field. The synthetic preview has no live adapter, credentials, persistence, scheduling, reconciliation writes, receipt generation or execution. Any future real adapter must obtain independently reviewed scoped authority and reauthorize the exact selection, not trust a UI ID as proof.

Pages enforce canonical UUIDs, five exact statuses, exact keys, descending child ID, no duplicates, full nonfinal pages and opaque 64-hex cursors. Cursor cycles, malformed/expired pages or unavailable reads clear the visible pass; selection/epoch/revision/actor changes, replacement reads and disconnect invalidate old responses (including ABA) even if a transport ignores abort. Reconnect requires explicit refresh. Limit is fixed per model, bounded to 1–50, with a local cap of at most 500 rows; no background fetch, no automatic retry. The client does not claim chronological order or server snapshot isolation across pages. Settled describes projection state only; it is not a task completion, receipt, reserved budget or proof of successful work.
