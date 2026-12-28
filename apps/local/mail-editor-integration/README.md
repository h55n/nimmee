# Selected private attachment-free mail draft editor

An isolated local synthetic I-035/D-171 integration through native To, Cc,
Bcc, subject and body controls to the existing private LocalMailDraftStore.
A trusted test parent selects one existing attachment-free draft and supplies
the existing exact workspace/host/actor/provider/account and authority/account
revision tuple. The browser cannot choose identity, account, draft ID, store
path, fence, attachment or delivery. The existing Linux-only private-directory
SQLite fence, CAS and durable receipts remain unchanged. Nothing starts on
import. Test-only ephemeral loopback HTML admission requires the fixture
parent's exact synthetic session header. Authorized HTML contains only that
synthetic meta value; the page sends it in same-origin requests. No query token,
external transmission, actual credentials or production authentication.
Static page and API responses are no-store.

The response contains only the currently authorized revision and editable
fields. Selected and fresh pre-edit reads refuse an attachment-bearing,
missing or inaccessible draft without revealing attachment refs. The server
passes only an empty attachment array to the existing edit operation after
observing that the selected current revision is attachment-free. A request
cannot guess a future revision; concurrent later revisions invalidate a new
CAS. No artifact stream, grant, attachment edits or listing. Existing store
validates canonical mailbox/text limits and current account fence in the same
transaction as mutation and receipt. Same-key exact replay may return original
recorded revision alongside independently read newer current authorized state;
browser never retries. An intentionally omitted committed response body
exercises unknown outcome: conceal prior content and require manual reload.
This is not proof of real network loss. Stale CAS retains typed edits visibly
disabled until explicit reload, never silently merges. Native textarea display
normalizes CRLF to LF; editor captures displayed baseline and uses exact original
saved text for untouched fields. A genuinely edited body uses native LF text.
No send, account login, mailbox retrieval or provider sync.

Run node --test --test-concurrency=1 apps/local/mail-editor-integration/integration.test.ts,
npm test and full applicable gates. Actual private SQLite gate Linux-only;
pure shape test portable. Native browser proof requires existing authorized
sandbox-capable Chromium and Playwright via absolute CHROMIUM_PATH and
PLAYWRIGHT_MODULE. Run node apps/local/mail-editor-integration/browser.mjs.
Optional private SCREENSHOT_DIR receives fictional fixture proof. Tests create
new disposable private stores and synthetic .test addresses; actual
handle/listener reopen is not separate PID restart. Real authenticated host,
live mail, protected production storage, cross-device, attachment authority
(#164), list/recovery (#115) and full acceptance remain separate. Rollback
isolated files only, no migration or deletion.
