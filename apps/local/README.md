# Local SQLite run journal

This is an offline, single-owner service slice. No model credentials, host shell, network listeners or paid resources are used. The simulated provider creates a synthetic record in a **second** SQLite database. It never sends a message or writes a user's document.

Run with Node.js 24:

```sh
npm ci --ignore-scripts
npm test
npm test --workspace @nimmee/local
npm run demo:journal --workspace @nimmee/local
```

The demo starts in a new private temporary directory. It appends a synthetic message, streams two transient progress chunks, waits for consent, reloads from disk, approves its own disposable sample and reconciles a provider receipt. It deletes only the temporary sample directory on exit.

## Host API

Create a private directory with mode 0700 on Unix (or equivalent owner-only ACL on Windows). The local host supplies the database path, workspace and owner. Do not forward untrusted file paths or expose this class directly to the network. SQLite files are created with mode 0600 on Unix; Windows ACLs are the host's responsibility. WAL needs local storage with locking support; never put these files on a network share. This prototype is not an encrypted vault.

- `LocalJournal.create(conversation, key, body)`: accepts one text part, one agent mention and a stable message ID. Exact command retries replay the original receipt. Reusing a key or message ID with different content fails. The limits are intentionally narrower than the shared v1 schema.
- `advance(runId, provider, onDelta?)`: advances one eligible run or shows its durable wait. Progress chunks are transient; use `get` for the canonical state. Waiting runs hold only their conversation/agent queue slot, not an execution lease.
- `effectPreview`, `decideCommand`: display and approve or deny a single exact offline note. The current run version, preview ID, owner, expiry and intent digest must match. At expiry an exact decision attempt cannot grant consent; it commits one failed-transition event and releases the session slot. No implicit approvals. This fixture has fixed grant/policy versions; do not reuse it as a production broker.
- `cancel`: version-checked, durable cancellation. A previous effect may already have committed; late receipts and authoritative lookup absence are reconciled without dispatching a new effect or changing the terminal run row.
- `events(after, limit)`: an ordered, capped local journal page in the bound workspace. Local numeric sequences are **not** authenticated remote cursors. The shared v1 wire gate covers the two `run.queued` events; other lifecycle types remain private to this offline journal. Reconciliation records a separate effect aggregate at version 1, including applied receipt or confirmed absence. A paged replay can recover the terminal run version and effect outcome without reapplying the run transition.
- `resumePending(provider, limit)`: expire due pending approvals and find eligible work after reboot within the requested batch limit. A different provider store is rejected. The original fake service has durable idempotency and definitive receipt lookup. Do not apply this retry algorithm to a live provider that cannot prove absence/deduplication.

On a checkout containing the reviewed #4 candidate, run `node apps/local/test/check-wire.mjs /path/to/checkout/packages/contracts` to consume the real wire examples and parsers. No package code or fixture is copied onto this branch. See [decision record](../../docs/decisions/2.md) and [issue 2](../../changes/2.md) for migration, limitations and review gates.
