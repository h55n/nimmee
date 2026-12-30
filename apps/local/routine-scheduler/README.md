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

## Historical occurrence inspection

Pass the exact positive, safe-integer cursor returned by `history(ownerScope, routineId)` to `inspectOccurrence(ownerScope, routineId, cursor)`. The result contains `occurrence` (the existing queued, late or skipped history metadata) and `schedule` (the normalized rule, zone and missed-run policy of that occurrence's actual stored revision). It is not the current schedule returned by `get`. Late/queued classification uses the same persisted due and recorded timestamps as history.

The private read transaction joins the occurrence to its exact composite revision and current routine owner in the supplied workspace and routine. The current owner grant is checked again before releasing data; the historical revision's stored execution grant is not used or returned. Cross-scope, unknown or foreign cursors return the same absence error. A revoked or stale owner grant is denied, including a change during the read. A current owner may inspect its prior revisions after authorization renewal without re-enabling or re-saving a routine. Only the existing normalized rule and missed-policy fields are projected from bounded stored values. Invalid records fail closed rather than exposing extra stored fields or raw parser messages.

Inspection does not read the trusted clock, normalize a historical zone against installed timezone data, calculate a new due date or change the revision, occurrence, due pointer, clock floor or outbox. The returned values are disposable copies. There is no new migration, public API, live calendar export, queued work, executor action or complete A-077/A-066/D-153 acceptance claim. Rollback omits the new method and preserves the stored history.

The scheduler tests can retain newly made synthetic directories for review by setting `NIMMEE_ROUTINE_RETAIN_FIXTURES=1` and optionally selecting a dedicated test parent with `NIMMEE_ROUTINE_TEST_ROOT`. The existing default cleanup of disposable fixtures is unchanged.
