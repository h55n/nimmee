# Private local notification inbox

This scoped slice provides a durable local service for content-minimal private notification items and member preferences. It does not deliver notifications. It is not an authenticated endpoint or a separately trusted identity source.

Use Node 24 and a dedicated file in a trusted private app directory. Call `openNotificationInbox(absolutePath, "create-new" | "open-existing", authority, utcClock)`. The host must provide a current member/source authorization callback for each operation and a trusted canonical millisecond UTC clock, enforce workspace/epoch lifecycle and protect the file. The callbacks are synchronous to keep writes bounded; the host owns coordination with membership changes, authenticated source admission and policy updates. Never accept these callbacks or opaque IDs from a model or client payload.

The service provides:

- `preferences` and `setPreferences`: conservative unconfigured defaults, explicit categories, generic or category-only preview, sound preference, half-open IANA quiet interval and 0–3 Today attention limit, with full replacement CAS and durable idempotency receipts.
- `ingest`: exact recipient-scoped source identity and immutable content. Identical replay returns only `{accepted:true}` and does not reopen an acknowledged item or report private member state. Different content under the same identity conflicts after current authorization.
- `inbox`: current authorized recipient-only content-minimal read, including acknowledged items. It does not mark items read merely by opening the inbox.
- `markRead` and `acknowledge`: exact source identity, current read and action permission, monotonic idempotent persisted timestamps.
- `today`: no more than three authorized unacknowledged eligible items across host IDs; pinned first, urgent second, recency and bytewise tie-break. Quiet intervals and category/attention filters do not consume events. The sound boolean and generic/category previews are presentation choices, not commands to send or play audio.

The member receives only their authorized opaque source references, category, occurrence time and flags/read/ack times in the private inbox. Notification presentation previews contain no source IDs or content. There is no subject, title, body, URL, attachment, transcript, account token or recipient list in the event envelope.

Create-new never overwrites an existing file. Open-existing checks the exact application ID, version, owned main-file schema and live schema before writes. SQLite uses WAL and bounded transactions. There are at most 512 events and 512 preference receipts per member; a full store fails closed without evicting deduplication state. Actual retention, cross-host sync, user-intent/consent policy, OS permission and desktop/mobile notification adapters remain implementation and architecture work. No real data or notification is needed to run the checks.

From the repository root:
```sh
npm ci --ignore-scripts
npm test
node --test --test-concurrency=1 apps/local/notification-inbox/test/service.test.ts
node apps/local/notification-inbox/bench.ts
```

The scoped test uses disposable real SQLite files and independent child processes. Linux symlink rejection is checked when supported; this is not a claim of cross-platform production or live push parity. See [ADR 61](../../../docs/decisions/61.md) and [change record](../../../changes/61.md).
