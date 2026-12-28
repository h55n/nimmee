# Selected local calendar schedule editor

This isolated synthetic local integration supports existing calendar rules
(once, elapsed UTC interval, weekly, monthly, last day, annual) and existing
skip/latest/bounded catch-up policy. Fixed test-parent owner, selected routine,
database and UTC clock are not browser inputs. Bind only ephemeral loopback;
not an actual authenticated host or shared wire contract.

Editor loads saved revision, rule, enabled status and next due pointer. Preview
uses existing private scheduler, no SQLite/clock writes. Displays exact
rule/policy, entered and resolved zone, up to three local/UTC/offset occurrences
and gap/fold policy. A draft change clears visible review. Same-session ephemeral
review ID correlates exact proposal/revision/enabled state; not authority or a
human approval credential. Explicit save consumes review, rechecks current
owner/revision/preview, uses existing save CAS preserving enabled. Cancel reloads
without writing. Explicit pause/resume uses existing CAS, no catch-up across
paused time. No automatic retry: intentional omitted body after committed
mutation requires manual saved-state reload; not network-loss evidence.
No execution, occurrence creation, outbox work, provider, notification, grant,
cron, natural-language parser, actual device, deployment or live settings.

Run node --test --test-concurrency=1 apps/local/routine-editor-integration/integration.test.ts,
npm test and full applicable gates. Native browser proof uses existing authorized
sandbox-capable Chromium and Playwright with absolute CHROMIUM_PATH /
PLAYWRIGHT_MODULE; node apps/local/routine-editor-integration/browser.mjs.
Optional private SCREENSHOT_DIR captures sanitized synthetic evidence.
Disposable synthetic DB; actual listener and SQLite close/reopen not child PID.
Controlled test clock can be advanced only by test parent. Fixed-clock evidence
is not atomic real-time preview-to-save guarantee. Real production host authority
and clock coordination remain for Codex. No existing schema/core/scheduler edits.
Rollback isolated new files only; no migration or data deletion.
