# Private selected-run diagnostic preview

D-205/D-217/I-011 supporting state-only preview, and D-140 supporting execution state only. This is **not** feedback submission, exported diagnostics, logging, support upload, or production integration. The host already owns an authorized open local offline fixture journal. It must authenticate and bind the exact workspace, owner, viewer, selected run, opaque journal reference, authorization/policy revisions, and explicit inspect-selection revision. It must also bind those fields to the actual borrowed `LocalJournal` object. A run ID, reference, revision or result is not a grant; never accept a caller-supplied authority function or assembled `RunView` from an unauthenticated client.

```ts
const report = previewDiagnosticReport(borrowedLocalJournal, currentHostSelection, authorizeExactInspect);
```

Authorize the immutable exact binding and actual journal handle before any selected `get()`. Read just the selected run through the original `LocalJournal` method, not a caller-supplied body or instance override. Construct an explicit state-only allowlist and check the same exact current selection and authority again immediately before disclosure. The fence receives handle, binding and phase, not the sensitive run view or result. Unknown, foreign, missing, malformed, inconsistent, inactive, stale or throwing inputs produce the same opaque `DiagnosticPreviewError("unavailable")`. No raw exception text, cause, user payload or identifying fields escape.

The frozen report has exactly five fields:

- `source`: `local-offline-fixture`.
- `state`: finite queued/running/waiting/cancelled/succeeded/failed state of this selected local run.
- `approval`: finite none/pending/approved/consumed/denied/revoked state, not the approval object, intent or authorization.
- `effect`: finite none/dispatching/applied state from the selected durable view.
- `receiptPresent`: boolean indicating a validly shaped receipt is present in that selected view, never receipt text or proof of a real provider result.

The local fixture's exact record shape, known synthetic operation, nested approval/intent descriptors and consistent combinations are validated in memory (no receipt on dispatching; applied requires a present receipt). Private values are not copied into the report; payload and destination are not processed beyond type checks. The returned type is a finite consistent state union, not an unconstrained run view. The private consumer does not read another run or call `events()`/advance/decide/cancel/resume/lookup/submit. The existing journal's `get()` may use its own selected-run reconciliation view for a cancelled effect; this consumer does not enumerate or expose event records. It never infers external success from a dispatching state or from the independent provider's data. A post-provider fault can have an existing synthetic note without a committed journal receipt, and preview must preserve that unknown outcome. No path resolution, journal construction, close, DB/event mutation, permission change, provider action, persistence, network, upload, sharing or automatic retry.

Reproduce with `node --test apps/local/diagnostic-preview/preview.test.ts`. Tests use generated disposable synthetic SQLite journals and independent fake providers, actual fault child/reopen, durable state/event/receipt and file hash checks, selection/revocation and exact serialization assertions. No real profile, credentials or user text. The fixture DBs are retained privately for test evidence; they are not deliverables. Codex owns actual authenticated support/report consent/settings and any separately reviewed production integration. A state-only offline preview is not entire D-205/D-217/D-140/I-011 acceptance.
