# Scoped visible message presentation

D-069 and D-087: present only a bounded already-authorized visible message snapshot in its supplied order. Group consecutive valid rows by calendar day in an explicitly selected valid named timezone; display stable message ID, visible author, precise timestamp, edited and delivery state labels. Do not derive zone from the device, reorder by UTC, fetch hidden history, or infer a day for a malformed row. Separate broken rows from valid groups and keep surrounding content usable. Render user content literally with text nodes; never render raw payloads or markup.

The host supplies exact viewer/workspace/thread/authorization revision and snapshot revision plus already-visible row envelopes with stable IDs and an explicit recovery capability. Unknown, duplicate, malformed or over-limit envelopes fail closed without raw data exposure. Only a uniquely identified currently visible malformed row marked recoverable may invoke the injected recovery callback; independently re-read the exact normalized scope/snapshot and bind the target ID before dispatch. The host must independently authorize the operation and supply a fresh visible snapshot revision confirming replacement. This is not message sending, history loading or ACL. One pending operation; stale/revoked/late replies are fenced, disconnect purges rows, uncertain attempts block the old revision without auto-retry.

This component is isolated from #13, #42 and #48, with synthetic loopback fixture only. No streaming, scroll management, rich rendering, transport, providers, accounts, external effects or durable storage. Codex owns the production host, architecture and merge. No production acceptance claims.

## Run and mount

After the standard Node 24 dependency install:
- node packages/ui/message-presentation/preview.mjs prints the synthetic localhost URL.
- node --test packages/ui/message-presentation/model.test.ts runs focused model tests.

Call createMessagePresentation with an already authorized visible current() reader, explicit named IANA time zone, and injected recover() callback. The host must call refresh() immediately when scope or visible snapshot changes; disconnect() on uncertain access; dispose() on unmount. A recovery request contains only the exact scope/revision and unique visible message ID. The host must independently verify access and provide a fresh authoritative snapshot revision on success. A refused receipt means no accepted operation. Uncertain attempt keys remain blocked in a 64-key bounded in-process ledger; no automatic retry or exposure of raw payload. The host must reconcile before opening a new authorized session.

At most 128 rows, 16,000 units per body and 256,000 visible body units are supported. Invalid or duplicate envelopes render generic non-retry rows; over-budget rows ask for a smaller authorized slice. No arbitrary raw content is shown. Consecutive valid message dates retain host order, and malformed rows have no inferred date. The displayed time zone can resolve a named alias; the selected and resolved names are shown when different.

The actual browser.mjs is prepared for a separately approved verified Playwright/Chromium resource; use absolute PLAYWRIGHT_MODULE/CHROMIUM_PATH and optional private SCREENSHOT_DIR. No actual browser execution is claimed until verified.
