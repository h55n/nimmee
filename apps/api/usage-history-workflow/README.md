# Disposable usage and occurrence history workflow

Private, synthetic, read-only composition of two existing projections. No live account, billing/usage write, dispatch, new grant, schema change, provider call or production certification. The date range applies only to aggregate workspace usage. Routine history is bounded to the latest 20 authorized rows, and its timestamps/statuses do not identify costs, a particular user, or task completion. Extra older rows are indicated, not fetched. The parent independently admits an immutable pair of loopback read endpoints. Enrolled generation replacement is terminal; a fresh parent-enrolled facade and a new HttpOnly session cookie are required. Capability is checked before each requested read and after it completes. No browser-supplied authority, native identifiers, raw cursor or upstream credential is exposed. Existing native projections remain unchanged.

Local boundary regression (independent synthetic peers, not native PostgreSQL):

```sh
node --test apps/api/usage-history-workflow/server.test.ts
```

Optional actual sandboxed browser against the real composed facade with deterministic synthetic read-only upstream peers. Use a verified sandbox-capable installed browser and locked Playwright, as in neighboring fixture READMEs. This is not the PostgreSQL gate.

```sh
node apps/api/usage-history-workflow/browser-peer.mjs
```

Actual native gate (required before claiming integration; disposable unprivileged POSIX PostgreSQL 16 cluster, no external DB URL, no TCP database listener):

```sh
PG_BINDIR=/usr/lib/postgresql/16/bin python3 -B apps/api/usage-history-workflow/native.py --browser
```

For browser scripts supply `PLAYWRIGHT_MODULE` and `CHROMIUM_PATH` pointing to an independently verified module and sandbox-capable executable. The native harness creates and destroys its own 0700 socket/temporary data directory, initializes only existing fixture schema and reader grants, seeds separate synthetic ledger and routine data, restarts the database, verifies sibling/foreign/capability and generation replacement, and compares all twelve durable tables before/after. Browser proof uses the exact composed private endpoints; no source mutation or inference of money per occurrence. No native gate result may be inferred from passing the synthetic peers. Codex owns any hosted native gate workflow.

Read-only usage and occurrence history views remain navigable offline; both read controls are disabled and programmatic events cannot query. Offline/page lifecycle aborts and purges both reports, exact range drift suppresses held responses, reconnect requires explicit read. Local status filter applies to only the authorized loaded rows, shows filtered loaded count and preserves older-rows warning, no new request or outcome inference. Focus recovery to selected view only when active report/disabled action is lost. Exact weekly microsecond timestamp validation. Browser tests use actual sandboxed Chromium network offline/reconnect and held response; synthetic pagehide/pageshow events do not prove real BFCache lifecycle. No automatic query, production claim or database authority change.

Status counts describe the full loaded page, even while filtered. They exclude older pages and clear when the selected history is invalidated. Filtering makes no network request and never attributes spending to a status.
