# Typed question cards

D-091: render accessible radio options, checkbox options, free text and optional notes. Recommended options are labeled, never automatically selected. Bounded plain-text content and exact validator discriminate the answer kind, option IDs, count and optional notes; questions are not approvals. No secret or private-input field is exposed.

The host supplies only the currently visible question, exact viewer/workspace/thread/question/version/authorization revision, availability and authoritative resolved state. At submission the component compares a fresh normalized snapshot and validates the typed answer. It calls only an injected answer dispatcher with immutable exact scope, answer and abort signal. The dispatcher must independently authenticate, verify current authority, bind the question/version and enforce atomic one-answer idempotency. A receipt must match exact scope. No approval, access grant, command or other operation can be emitted.

One pending attempt is allowed; duplicate activation is fenced. Changes to question content/version/scope or disconnect purge old drafts, invalidate generations and abort pending local work. A late response cannot populate the new view. Explicit refusal retains the draft; an uncertain response blocks resubmission until the authoritative host reconciles. A trusted resolved actor/status is displayed, not inferred from local input. No live question transport, private data, provider, credentials, durable state, or production readiness.

This isolated component and synthetic loopback fixture do not introduce public schema, dependency or framework choices. Codex owns the production authority/host and merge. D-092 numbered shortcuts, D-096 private input and full A-043 cross-device integration remain separate.

## Run and mount

Use Node 24 with the repository dependencies:
- node packages/ui/questions/preview.mjs
- node --test packages/ui/questions/model.test.ts

The preview prints its loopback URL; no outbound calls or credentials. The browser.mjs test can be run only with separately authorized browser resources, absolute PLAYWRIGHT_MODULE and CHROMIUM_PATH, and optional SCREENSHOT_DIR for private synthetic evidence.

Call createQuestionCard with a trusted current() reader and an answer() dispatcher. The host must call refresh() immediately when the visible question, its status, availability or authority changes. Call disconnect() on uncertain access and dispose() when unmounting. A previous accepted or uncertain target remains blocked by a bounded 128-target in-process ledger (scope and question/version IDs only, no answer text); refresh or reconnect must not reopen it merely because auth revision changed. A refused receipt must explicitly mean no answer was accepted. At the ledger cap the host must reconcile and mount a fresh authorized session, not evade a pending answer. Durable and cross-client uniqueness belongs to the real authoritative question service.

Radio and checkbox labels are plain text, recommendations do not preselect, and text fields retain native editing. Notes are optional only if permitted by the question. No credential or private-input field exists. A completed card shows the trusted resolved actor without exposing retained answer text.
