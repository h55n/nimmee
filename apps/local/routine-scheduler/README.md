# Local routine scheduler

This private Node 24 service saves a reviewed calendar rule and durably records its next due occurrence. It does not execute prompts or call external services.

The trusted host owns an absolute file path in its private profile area. The caller provides an authorization broker and, for tests only, a fixture clock. It must check the current workspace, subject, role and authorization revision for each scope. Do not expose these arguments on a public route or let a lower-trust plugin create the broker. A positive scheduler scope cannot replace the recorded owner's current grant. This branch includes no real broker.

- `preview` returns up to three resolved dates without writing any file state.
- `save` compares the revision and stores the normalized schedule and explicitly chosen enabled state. `setEnabled` invalidates stale outbox offers. Resume does not backfill paused time.
- `tick` advances one already-selected routine. An immediate SQLite transaction records a bounded skipped span and any due occurrences, inserts outbox rows, and advances the due pointer together.
- `history` pages queued, late and skipped records for the owner. `offerOutbox` pages eligible rows. It does not grant execution, claim a lease or acknowledge work; an executor must recheck the exact current revision, enabled state and authority when it claims any row.

A tick may consume at most 16 occurrences. The grace window cannot exceed seven days. Each skipped record describes a UTC range, not the count of calendar occurrences in that range. A trusted clock reversal blocks due work until the persisted floor is reached. Calendar behavior uses the installed timezone data. The current scope does not implement cron, a natural-language parser, executor integration, polling, duplicate/delete, a manual execution command, long-running retention, or public routes and UI.

Tests use a fresh temporary database. They include independent worker processes and force a process to exit without cleanup both before and after SQLite commit.

```sh
node --test apps/local/routine-scheduler/scheduler.test.ts
node apps/local/routine-scheduler/benchmark.mjs
```
