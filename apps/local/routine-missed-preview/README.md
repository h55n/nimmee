# Saved routine missed-run what-if preview

Supporting A-066, D-149 and A-075. Read-only private consumer of the existing selected RoutineScheduler state. It uses the existing pure `reviewedSchedule`, `nextSlot` and `planDue` logic used by the scheduler. No arbitrary caller rule, mutation, actual tick, outbox query, executor, provider, wake request, schedule enrollment or real time authority.

The host already owns the authenticated current routine owner scope and exact borrowed scheduler handle. It must verify the selected routine, expected current saved revision, workspace, subject, authorization/policy revisions and opaque scheduler reference, using a trusted synchronous resolver. The explicitly hypothetical sample must be a canonical UTC instant (ISO 1970–9999, milliseconds, Z). The host must match this exact input and handle. It cannot grant a scheduler role or use an untrusted caller-supplied resolver. The binding and proof are strict own-data snapshots; unknown/accessor/proxy/malformed/foreign/revoked/stale/throwing inputs fail with the same opaque `RoutinePreviewUnavailable("unavailable")`.

```ts
const whatIf = previewSavedRoutineMissedRuns(
  borrowedScheduler,
  currentOwnerSelectedRoutineBinding,
  "2026-12-01T00:10:00.000Z",
  authorizeExactCurrentPreview,
);
```

Check current exact owner scope and handle, then select only the named persisted routine through its existing owner `get` method. Strictly validate the saved schedule and policy through existing reviewed calendar logic, canonical persisted next pointer and its alignment to the saved rule. If an installed timezone data change makes the saved pointer inconsistent, fail closed instead of recalculating stored state. Compute from this exact saved state and hypothetical instant only, then freshly recheck current exact scope, re-read the selected state and confirm same revision, enabled flag, next pointer and normalized schedule. The final exact authority fence precedes disclosure. Changes require a new explicit request, no auto-retry.

The frozen **hypothetical** result contains the selected saved revision and its time zone/missed policy, explicit sample UTC, current saved next pointer, illustrative next pointer, and status `paused`, `exhausted` (enabled, no next occurrence), `future` or `due` (consider the saved due pointer). No candidate work for paused/exhausted/future. A due plan uses the exact existing skip/latest/bounded catch-up logic (maximum16 candidates), chronological UTC due instants and on-time/late classification using the existing boundary. The optional skipped interval is an inclusive UTC range, not a count of calendar occurrences. Candidate dates are illustrative policy output, never queued/committed work, a guarantee of actual wake/availability or a grant. The current persisted pointer is unchanged.

This consumer deliberately does not call the real clock, read or change its trusted floor, check actual scheduler role or the saved owner's execution grant, reserve work or reconcile prior committed effects. A hypothetical time may be older than the actual trusted floor. The real tick independently enforces its existing current authorization, persisted owner grant, clock floor, durable occurrence and outbox semantics. A hypothetical plan is not proof those checks would succeed or that records were committed. Separate read transactions and final host fence do not constitute a distributed lock; subsequent changes require fresh authorized UI state.

```sh
node --test apps/local/routine-missed-preview/preview.test.ts
```

Actual disposable synthetic SQLite tests compare predictions to separately invoked existing real ticks only after proving untouched rows, clock floor, history, outbox and durable main/WAL bytes. Include skip/latest/cap16, exact due/grace boundaries, paused/one-shot/exhausted/future, named-zone gaps, close/reopen, denied reads, actual second-handle concurrent same-revision tick/pointer and revision edit, synthetic schedule corruption and final scope revocation. New fixture DBs retained privately and closed. No actual provider, real schedule activation, cross-client UI, credentials or full product acceptance. Revert isolated consumer/tests without changing the existing store.
