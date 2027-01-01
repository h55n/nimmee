# Disposable cloud execution boundary

Run only against an independently created private AF_UNIX PostgreSQL database. The parent owns the disposable PostgreSQL binary, directory, test-only roles, workspace/owner/routine/worker scope, revision and epoch, fixed schedule, fresh synthetic grant, trusted clock and prepared route/entitlement observations. No credential or external database address is accepted; the service verifies the private socket, directory mode and disabled PostgreSQL TCP listener. It never sends an external request or invokes an inference provider, and it does not use a GUC as authentication. No production identity, scheduling or grant protocol is implied. Trusted synchronous callbacks must return promptly; asynchronous route refresh is bounded to four seconds and a late completion is inert. Private psql calls have a termination and hard-kill watchdog.

`startCloudExecutionFixture` opens loopback HTTP on a random port. Every POST is exact canonical JSON with `Content-Type: application/json; charset=utf-8`, the current fixture admission header `x-nimmee-fixture-session`, and exact local Origin. The parent controls the schedule, scope and grant outside HTTP. Successful routes are:

- `/fixture/wake {}` → `{run}` (native atomic enqueue of the parent-selected due slot; replay retains its run).
- `/fixture/claim {}` → `{offer}` (native scoped lease, or null; a sibling routine offer rolls back instead of being exposed).
- `/fixture/retryClaim {child}` → `{generation}` for a signed delegated worker. A waiting child uses a separate 30-second lease, up to five generations. Reclaiming it does not consume the next scheduled slot.
- `/fixture/retryAdmit {child,generation}` → `{state,dispatch:false}`. Initial admission rechecks the current review, resolved effects, settled parent, delegated cap and fresh funding. A lost response may mean that the reservation committed. Replay the exact child and generation under current authority. An unknown hold remains reserved.
- `/fixture/retryReconcile {child}` → `{state:'settled',replay}` for the enrolled reconciler after independent receipt binding. The executing delegate cannot settle. The caller supplies no price or receipt. Scheduled history still covers occurrences only.
- `/fixture/retryHistory {cursor,limit}` → `{rows,next}` for enrolled readers. Each row contains only child, parent and status. Child UUIDs sort descending for stable pagination. This order is independent of scheduled due dates. Cursors cannot cross hosts, history types or page sizes.

The private retry recovery worker starts a discovery pass when opened. Startup automatically runs up to five sweeps of five pages of 20 rows each and reconciles only admitted children marked reconciling. A missing receipt leaves funds pending. The initial counters describe the first sweep. The startup counters include every automatic sweep. While startup.more is true, call sweep promptly on the same worker before the 30-second cursor or grant expires. A rejected pass clears its cursor. The next pass starts from the first page. No timer, dispatch or external service is started.
- `/fixture/admit {run,generation}` → `{state,dispatch:false}`. Native admission and hold commit happen together; the service does not export the native dispatch ticket or run the synthetic workload. `loseNextAdmissionResponse()` is a parent-only fault after a committed unknown hold; retry/readback must not redispatch. This deliberately proves the conservative unknown state, not an effect.
- `/fixture/reconcile {run}` → `{state:'settled',replay}` only for an exact accepted scoped hold with independently verified native charge binding. No caller receipt or cost is accepted. Settlement is not proof of a successful task.
- `/fixture/history {cursor:null|string,limit:1..50}` → `{rows,next}` from the native read-only projection. Opaque random cursor tokens are bounded and expire after 30 seconds or the current grant, bind the fixed principal/routine/epoch and page size, and become invalid on close or restart. Continuation uses the native anchored run ID; reopen with a new admission to load the history again.

HTTP 400 is malformed input, 403 is denied fixture authority, 409 is rejected native transaction or stale cursor, 413 is body cap, and 503 is an unavailable outcome (never assumed rolled back). A closed or unauthorized request cannot trigger a new SQL call; already-started native work may commit and must be reconciled conservatively. The synthetic parent grant is not atomically coupled to SQL; production grant fencing, worker dispatch, cancellation, time sources and scheduler ownership remain out of scope. The fixture has no cancellation endpoint and an unknown ticket remains held until verified reconciliation.

Dedicated verification from repository root, Node 24.24.0 and verified local PostgreSQL binaries as in the established native runner:

```sh
PG_BINDIR=/verified/postgresql/bin python3 apps/api/cloud-execution-fixture/verify.py
```

The separate gated test must use actual private Unix sockets, never TCP, SQLite, fake SQL or an existing external PostgreSQL service. Codex owns CI wiring. No production acceptance is claimed from this disposable proof.
