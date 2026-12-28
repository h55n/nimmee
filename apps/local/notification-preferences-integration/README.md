# Private notification preference integration

An isolated local synthetic D-210/A-083 path through native preference controls,
a bounded fixture HTTP adapter, the existing private notification-inbox SQLite
service and the existing Today policy. The trusted test parent creates a
disposable synthetic store and fixes the current workspace/member/auth revision,
narrowing existing save authority with read permission. The browser cannot
choose identity, path, authority or delivery. No server starts on import. Bind
only to ephemeral loopback; not an authenticated production listener or new
public/shared contract.

Explicit edit and cancel; save uses exact existing revision and one stable
idempotency key. Stale requires explicit reload. An intentionally omitted committed
response body exercises the unknown-outcome path. The UI conceals old settings
and requires explicit reload before a new mutation; never retries. Separate
HTTP test replays the exact original request against existing durable receipts
after reopen. This is not transport-loss evidence. Older receipts never
substitute for newer current settings. Today returns quiet state and up to three
allowlisted generic/category labels, no source IDs, text, URLs, raw events or
playback/delivery. Preference choice is not consent to notify.

Run node --test --test-concurrency=1 apps/local/notification-preferences-integration/integration.test.ts,
npm test, and full applicable gate. Set absolute PLAYWRIGHT_MODULE and CHROMIUM_PATH
for sandbox-capable Chromium, then node apps/local/notification-preferences-integration/browser.mjs.
Optional SCREENSHOT_DIR receives private sanitized fixture proof. No browser
install or unsandboxed fallback. Actual SQLite handle and HTTP listener close/reopen
in same process; no PID restart claim. Real host authority, authenticated transport,
cross-process authorization, OS settings and live delivery/audio remain separate.
No claim of hard revocation of displayed view without refresh. Rollback only
isolated files, no schema migration or data deletion.
