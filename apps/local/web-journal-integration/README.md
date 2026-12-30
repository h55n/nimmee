# Synthetic web-to-journal integration fixture

This is a test-only vertical path through the existing web composer, v1 wire codecs, durable `LocalJournal` and independent `FakeNoteProvider`. It is not a production web server, authentication system or network-connected assistant. Nothing starts on import. The test runner creates two separate synthetic journal and provider stores in one new private temporary directory and starts an explicit child process. The child binds only to an ephemeral `127.0.0.1` port. It receives fixed synthetic host scope and ephemeral fixture session identifiers from its private parent, never from the browser's command body. The existing web shell, journal, contracts and dependencies are unchanged.

1. The real existing DOM composer sends one v1 text append with one fixed selected fixture agent, a stable message ID and idempotency key. The child checks the exact fixture session, `Host`, same origin on mutations, JSON media type and bounded byte stream. `parseCommandBytes` runs before the existing journal's durable append and receipt. The browser receives `202` only after actual acceptance. Duplicate identical transport requests return the original receipt; changed payloads with a reused key or message ID are refused.
2. Only the test parent can advance one selected synthetic run through the private child channel. An HTTP append or decision never advances or dispatches it. The browser explicitly refreshes the selected run. The fixture's private snapshot is not a public wire schema; only the currently pending effect uses the actual shared v1 effect schema. The host validates the digest and checks that its observed version is still current. The exact intent, destination, account, expiry, charge, resource and literal payload appear for review. The browser calls the existing decision path with a new key, normalized strong `If-Match` version, exact approval ID and v1 decision bytes only after a human-style button action. No automatic approval, persistent grant or retry of a rejected decision.
3. The test parent advances separately. The provider is an explicitly simulated SQLite service, not a live provider. The fixture can deliberately exit the child after the independent synthetic provider commits. Restarting the same dedicated files exposes the recorded `dispatching` state; the existing journal's reviewed synthetic reconciliation returns the same receipt. Direct read-only inspection of the independent provider database confirms exactly one recorded effect. This does not establish any guarantee for arbitrary external providers or unknown real effects.
4. Reconnect restores one selected run under the exact same synthetic scope and clears inaccessible views. Same-scope refresh preserves a typed draft; busy decision controls prevent overlapping sends. A fresh synthetic session never reads or decides another tenant's run. The private test-parent evidence channel validates only the supported `run.queued` wire envelopes for the selected run; other stored journal events stay private. No public event feed, cursor/sign-in, actual policy/grant binding, role management, transport encryption, attachment or general reconnect/replay protocol is implemented.

## Actual verification

```sh
node --test --test-concurrency=1 apps/local/web-journal-integration/integration.test.ts
npm test
node scripts/test-focused.mjs
```

The four central-discovery tests use real independent child processes, HTTP bytes and disposable SQLite stores. They cover durable acceptance, exact replay and changed-key rejection, explicit denial, stale version and wrong digest, fixed agent/tenant and foreign session checks, malformed UTF-8/wire shape, `Host`/Origin/duplicate session/media/body bounds, process restart while waiting, deliberate process exit after synthetic provider commit and exactly one independently verified effect/receipt. They close their own processes and retain synthetic database files for evidence. No real user file, connected account, token, paid provider or external network is used.

The separate optional browser proof uses an existing independently installed Playwright module and sandbox-capable Chromium. It requires explicit executable/module paths, sufficient resources and Chromium sandbox support; no installation or unsandboxed fallback. Run only on an authorized isolated test computer:

```sh
PLAYWRIGHT_MODULE=/path/to/existing/playwright/index.mjs CHROMIUM_PATH=/path/to/sandbox-capable/chromium node apps/local/web-journal-integration/browser.mjs
```

Optionally set `SCREENSHOT_DIR` to a new authorized evidence directory. Real browser input/selected state, literal preview, explicit approve and deny, same-scope draft/decision-busy behavior, actual process restart/disconnect/reconnect, deliberate synthetic effect crash/reconciliation and one receipt are tested on narrow and wide viewports. Page requests are restricted to the exact fixture origin. The fixture session header is injected only by the private test runner, has no production authorization significance and is never stored in a URL. The proof does not extend cross-platform browser or production access claims beyond the actual executed environment.

## Acceptance and rollback

Supports portions of D-023, D-056, D-066, D-093, D-094, A-038, A-044 and I-055. The actual production React/Vite shell, authenticated host transport, current grant and policy transaction, durable event/draft replay and live provider capabilities remain independent review/implementation. Do not count this isolated synthetic path as a full product acceptance scenario. Rollback by reverting only these new fixture files and its changes record; no source store, existing project data, production settings or user data are touched. See `changes/145.md` for exact test evidence and limitations.

## Room switching fixture

For an isolated two-destination session use launchFixture({...createFixture(), roomSwitching:true}).
The private parent enables Home and Studio for synthetic viewer A. Archive remains
read-only. The default fixture stays single-room. Read the context binding into
memory and use it for scoped requests. Refresh the directory before selecting a
handle. Never print identifiers or session headers. Switches are explicit and do
not run queued work. A restarted child begins at Home with new bindings.
