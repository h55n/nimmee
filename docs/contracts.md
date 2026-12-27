# nimmee contracts v1

Proposed implementation contract for the [system architecture](architecture.md). These routes and records specify the target. A service should advertise only operations it implements and has verified. Terms such as “must” describe release requirements.

## Common rules

Use strict TypeScript discriminated unions with runtime validation at every process boundary. Keep JSON schemas, examples and generated types together, version them and run the same fixtures on SQLite and PostgreSQL. Reject unknown command fields. Allow additional response fields. A client that cannot interpret an authorization, price or state change stops the affected action and refreshes.

- IDs are opaque strings. Treat external provider IDs as strings too. Timestamps are UTC RFC 3339 instants with milliseconds. Store calendar intent separately as local time plus IANA timezone. Sequence numbers, generations, versions and money use integer storage and decimal strings on the wire.
- The principal comes from the authenticated session. Derive tenant, subject, role, scopes and device from verified credentials and current membership. Never trust identity fields supplied by a client or model. Scope every lookup and foreign key by workspace. A resource outside the caller's visibility returns the same result as a missing resource.
- Each mutable aggregate has a monotonic version. Send a strong `If-Match` on edits and decisions. Return the new `ETag` on success. An append needs a stable message ID in place of a transcript version. Use a new `Idempotency-Key` for each logical mutation, reusing it only for transport retries.
- Commit command receipt, state, ordered events and outbox together. Scope receipts by workspace, principal, method, route and key. Compare a canonical request digest including preconditions. A retry after a lost response returns the original result after authorization, before evaluating the now-stale precondition. Different payload under the same key returns `409 key_reused`. Keep permanent business uniqueness constraints independent of receipt expiry.

## Logical storage

Every row below belongs to a workspace. Each entity with an ID has primary key `(workspace_id, id)`. References carry the same workspace ID. Unique indexes below include that prefix. Use explicit transactions and foreign keys, SQLite with a single writer and WAL on local disk, and PostgreSQL with scoped transactions and row policies in cloud. Keep SQL migrations per dialect and prove logical parity with shared fixtures.

| Records | Required fields and invariants |
| --- | --- |
| Workspace, member, device | Authority location, epoch, next sequence, authorization revision. One membership per user. Device stores public identity, last seen, capability revision and revocation time. |
| Agent, agent revision, skill install | Profile, model route, executor policy, budget, instruction reference, immutable revision and pinned skill digests. One active revision per agent. |
| Conversation, participant, session | Kind, roster, context, lead, responder rule, folder grant, archive status. Unique participant per subject. One active session per conversation and agent. |
| Message, reaction, read marker | Client-generated ID, sender, ordered position, reply target, typed content parts and attachment references. Unique message position. Read markers only advance. Edits preserve revisions. Deletions leave tombstones for sync. |
| Task, run, step | Root and parent, assignee, state, queue position, revision, checkpoint reference, lease generation, expiry and deadline. Unique run per trigger occurrence. Unique logical step within run. |
| Effect, attempt, approval | Stable effect ID, normalized intent digest, policy revision, provider account, status and receipt. Attempts have a separate index. One approval consumption per authorized intent. |
| Connection, grant, secret reference | Provider and account identity, scopes, target restrictions, allowed agents, credential version and expiry. Secret bytes live in the vault only. |
| Routine, occurrence, inbox | Schedule revision, next due instant, catch-up rule, destination, trigger identity. Unique active occurrence by routine and calendar slot. Unique upstream event by installation and event ID. |
| Memory, summary, artifact | Owner, visibility, source references, revision, retention, content digest and storage reference. Summary records its source interval. Private object handles never act as grants. |
| Computer, control lease | Profile, volume generation, controller, input generation, expiry and protected mode. At most one input owner per computer. |
| Wallet, allowance, hold, ledger | Currency, rate version, window IDs, reserved amount, actual amount and provider receipt. Append adjustments. Unique financial settlement per charge identity. See [metering](economics.md). |
| Command receipt, event, outbox, audit | Request digest and result, unique sequence within epoch, publish attempts, actor, redacted decision and reason. Audit retention is separate from sync retention. |

Index ready runs by location, state and due time, live leases by expiry, obligations by owner and deadline, events by epoch and sequence, and outbox entries by next attempt. Enforce one active writer per session with a unique active slot. A transaction that appends events locks the workspace sequence row until commit. This keeps commit order and cursor order aligned. Never allocate these cursors from independent client clocks.

## Client protocol

Expose the same logical commands over authenticated local IPC and HTTPS. Resolve the workspace once at the boundary. HTTP uses `/v1/workspaces/{workspaceId}` plus the paths below. On a browser session require an allowed origin and CSRF protection on writes. Paginate reads with opaque cursors bound to the principal and query. Never put a reusable credential in a URL.

| Request | Result or important precondition |
| --- | --- |
| `GET /capabilities` | Supported commands, model and executor capabilities, effective limits, policy revision and unavailable reasons. Reevaluate on execution. |
| `GET /snapshot`, `GET /events?after=…` | Consistent authorized view with cursor, then changes and next cursor. A stale epoch or expired cursor requires a new snapshot. |
| `POST /stream-tickets` | Single-use, short-lived ticket for an authenticated socket. Bind to workspace, user, device and authorization revision. |
| `POST /agents`, `PATCH /agents/{id}`, `POST /conversations` | Reviewable profile or room settings. A profile change applies on the next safe turn boundary. |
| `POST /conversations/{id}/messages` | Persist message, resolve eligible assignees and enqueue work. Return accepted IDs before generation. Unassigned messages remain readable. |
| `GET /runs/{id}`, `POST /runs/{id}/commands` | Current state, attempts, children and usage. Commands include pause, resume, cancel and reassign. A deliberate retry creates a linked run with a new ID and requires review of earlier effects. |
| `POST /approvals/{id}/decisions`, `POST /questions/{id}/answers` | A decision binds to an exact intent. A question records a typed answer and cannot grant tool access. |
| `POST /artifacts`, `POST /artifacts/{id}/complete` | Reserve bounded upload, verify length, digest and content policy, then expose an authorized reference. Quarantine uploads until validation succeeds. |
| `POST /routines/preview`, `POST /routines`, `PATCH /routines/{id}` | Preview next local and UTC occurrences, limits and target. Save the reviewed schedule revision. |
| `POST /connections`, `POST /grants`, `DELETE /grants/{id}` | Initiate authorization, narrow access or revoke. A connection result contains public metadata only. |
| `POST /computers/{id}/control` | Take, release or stop against a specific input generation. Human-only. Successful handoff returns the next generation. |
| `POST /imports/preview`, `POST /imports/{id}/apply` | Validate the bundle and display a diff. Apply the reviewed digest atomically. A changed input invalidates the preview. |
| `POST /backups`, `POST /restores`, `POST /resets` | Asynchronous job. Require explicit scope, a fresh preview digest and step-up authentication for replacement or deletion. |

### Example turn

```http
POST /v1/workspaces/w1/conversations/c1/messages HTTP/1.1
Content-Type: application/json
Idempotency-Key: 76082ac1-1215-4d4b-a28a-ad3af849c86a

{"id":"m1","parts":[{"kind":"text","text":"Draft the weekly brief."}],"mentions":["a1"]}
```

```json
{"messageId":"m1","taskId":"t1","runIds":["r1"],"state":"queued","cursor":"cur_89"}
```

Return `202` only after durable acceptance. A command receipt cursor marks the write. It cannot advance the client's read cursor past intervening events. A persisted event returned by the feed looks like this.

```json
{
  "v": 1,
  "id": "ev89",
  "workspaceId": "w1",
  "epoch": "4",
  "seq": "89",
  "at": "2026-06-12T08:00:00.000Z",
  "type": "run.queued",
  "aggregate": {"kind": "run", "id": "r1", "version": "1"},
  "causeId": "m1",
  "traceId": "trace7",
  "data": {"taskId": "t1", "agentId": "a1", "conversationId": "c1"}
}
```

Persist message creation, revision and finalization, run transitions, tool receipts, approval and question changes, membership, memory invalidation, schedule occurrences, usage settlement and artifact readiness. Stream typing, presence, token deltas and live frames separately. Each delta includes the current generation and a per-stream offset. Discard stale or duplicate deltas and replace partial text with the canonical final message. Keep credentials, full tool arguments, hidden reasoning and raw provider responses out of the event feed.

Use consistent errors, for example `{"code":"version_conflict","requestId":"req7","retryable":false,"currentVersion":"8"}`. Return `401` for expired authentication, `403` for a forbidden operation on a visible resource, `404` for hidden or absent objects, `409` for an invalid transition, `410` for an unusable cursor, `412` for stale edits, `422` for invalid input and `429` for throttling. Honor `Retry-After`. Retry transport failures with jitter and the original key. Never retry a rejected decision automatically.

## Sync and ownership changes

1. Read an authorized snapshot at a consistent high-water mark. Pin any paginated snapshot to the same revision. Store the view and cursor atomically. Open the socket and immediately pull events after that cursor. Treat socket updates as hints. Poll on reconnect and periodically as a fallback.
2. The server signs an opaque cursor over epoch, principal, authorization revision and scanned high-water mark. It returns only visible events. Hidden events may leave sequence gaps. Advance to the server's next cursor after applying the whole page, including an empty page. Deduplicate by event ID and ignore older aggregate versions. On an unexpected aggregate gap, refresh that resource.
3. Keep drafts, offline appends and proposed edits in a separate local queue. Reconnect by refreshing identity and membership first. Apply fresh changes, then replay commands in dependency order with their original IDs and versions. Surface conflicts with both versions. Never silently merge instructions, policies or permissions. Never queue an offline approval or takeover.
4. On membership change invalidate affected streams, tickets and cursors. Purge inaccessible cache entries and rebuild from a fresh authorized view. On reset reject commands carrying the old epoch. Quarantine old drafts for user review only where access still permits. A disconnected device cannot be remotely erased until it reconnects. Bound offline cache lifetime.
5. Moving authority requires a controlled cutover. Freeze writes and new leases at the source, drain outstanding effects, copy a verified snapshot and object manifest, disable old dispatch, then activate a new epoch at the destination. Require explicit permission before uploading local data. Rebind device grants and reconnect credentials there. Roll back before activation by unfreezing the original. After activation migrate back with another epoch. Never elect a second authority during a partition.

## Execution and recovery

The authority serializes transitions using the current epoch, run version and lease generation. A run belongs to exactly one task. A task can have sequential runs and bounded child tasks. A blocked run releases its executor but retains the conversation ordering slot. Decision and cancellation commands bypass the ordinary FIFO. Delegates use separate sessions so they cannot queue behind their waiting parent.

| Current state | Allowed next state | Guard or action |
| --- | --- | --- |
| `queued` | `running`, `waiting`, `paused`, `cancelled`, `failed` | Claim the head of the eligible queue. Check deadline, membership, device, route, concurrency and funds. |
| `running` | `queued`, `waiting`, `paused`, `cancelling`, `succeeded`, `failed` | Persist checkpoint and effects before yielding. Requeue only a safe retry or a new step. |
| `waiting` | `queued`, `paused`, `cancelled`, `failed` | Require a matching wake condition. Expired work fails with a reason. Unresolved external effects continue reconciliation independently. |
| `paused` | `queued`, `cancelled`, `failed` | An authorized resume rechecks all preconditions. Reassignment fences the prior owner and invalidates approvals. |
| `cancelling` | `cancelled` | Revoke executor authority, propagate to children, stop active tools and record any dispatched effect still awaiting reconciliation. |
| `succeeded`, `cancelled`, `failed` | None | Terminal history is immutable. Link late receipts to the original effect. A later run must check unresolved effects. |

Represent `waiting` as a tagged reason with resource ID, deadline and optional next check. Reasons include `device`, `approval`, `answer`, `budget`, `children`, `human_control`, `provider` and `reconciliation`. Resuming merely requeues the run. It cannot override denial or expiry.

**Executor traffic.** Internal endpoints authenticate an enrolled device or execution service identity. Public clients cannot call them. A queue wakeup contains only a workspace ID, epoch, run ID, dispatch ID and schema version. It conveys no right to execute.

1. `POST /internal/v1/claims` includes the wakeup and executor capability revision. Atomically check the registered identity, required location, session slot and [route policy](routing.md). Reserve bounded spend. Issue a lease containing workspace, epoch, run, step, executor, generation and expiry. The broker returns a scoped input reference and capability handles.
2. `POST /internal/v1/heartbeats` renews a current unexpired lease using authority time. A starting policy is a 30-second lease with heartbeats every 10 seconds. Stop new actions on renewal failure. Claims, renewals, checkpoints and effects all reject stale generations. High-risk actions require a live online authorization check immediately before dispatch.
3. `POST /internal/v1/checkpoints` persists a step outcome and references to verified outputs. In one transaction settle known usage, update run state, append events and enqueue follow-up work. Checkpoint only resumable data. Exclude credentials, process handles and raw hidden model state.
4. On expiry, fence the old executor, inspect effect records and assign a new generation only for safe continuation. A late executor cannot advance the run. Accept independently verifiable provider receipts through reconciliation. Alert on repeated failures, move poison dispatches to a dead-letter queue and show an operator the safe replay point.

**Effects and approvals.** For each external mutation, derive a stable logical identity from the task, action slot and approved intent. Preserve it across retries and reassignments. The intent includes account, operation, resolved destination, exact payload, attachment digests, maximum charge and relevant preconditions. A preview binds its digest to the approving subject, run, grant version, expiry and policy revision.

- Check current policy first. A denied operation never reaches a provider. An approval-required step persists its preview and stops. A verified authorized person can approve once or deny. The first valid decision wins by conditional update. Expiration, revocation, changed recipient or new content invalidate the decision.
- At dispatch revalidate the current lease and intent. Atomically consume any approval, record the effect as `dispatching` and reserve the applicable balance once. Supply the same effect ID as provider idempotency key wherever supported. Record a confirmed receipt as `applied`. A definitive rejection becomes `rejected`.
- If the connection breaks after dispatch, mark `unknown` and reconcile by provider key or receipt. Preserve the hold. If no lookup or safe deduplication exists, display the uncertain outcome and require review before any further send. A local transaction cannot guarantee exactly one mutation in an external system. A cancelled task may still have a delivered message.

**Computer input.** A take request switches `agent → draining → human`. Increment input generation, block new agent calls, drain or discard pending inputs and suspend observation before granting exclusive input. Reject agent input at the final driver boundary using the generation. Human disconnect moves to `locked`. Only a verified release switches `human` or `locked` back to `agent` with a new generation. A reset revokes all tickets and increments the volume generation.

## Adapter contracts

- **Provider.** Validate `{routeRevision, sessionRef, contextRefs, capabilityHandles, limits, deadline}`. Emit text deltas, tool proposals, usage, finish or typed failure. The host controls timeouts, tool admission and cancellation. Never pass raw account credentials in an invocation.
- **Native context selection v1.** Pass only authorized candidates `{id, score, tokens}` and remaining capacity. Permit at most 4,096 distinct IDs matching `^[a-zA-Z0-9_-]{1,96}$`. Accept integers from 0 through 2,147,483,647 with positive token counts. Sort by descending score, then ascending ASCII ID. Skip items too large for the remaining capacity and return ordered IDs. At capacity 4, candidates `b(9,3), a(9,5), c(8,1)` yield `["b","c"]`. Run the same fixture against the [TypeScript reference](../packages/core/src/context.ts) and every Blood target.
- **Scheduler.** For a due routine, lock its current revision and compute due slots. Skip nonexistent wall times and use the earlier occurrence on repeated wall times by default. Show this in preview. Intervals use elapsed UTC time. For a missed window choose skip, latest within grace or bounded catch-up. Insert occurrences and outbox rows and advance the due pointer together. A competing scheduler sees the updated pointer. Recheck enabled state at claim. Manual test runs have distinct IDs and default to preview.
- **Channel ingress.** Resolve installation from a server-owned route. Validate the provider's webhook proof over the required input, apply size and rate limits, and check sender, destination and topic bindings. Insert an inbox row keyed by installation and upstream event ID before acknowledging. Normalize to `{installationId, externalEventId, threadRef, senderRef, kind, receivedAt, bodyRef}`. Treat delivery receipts as updates to existing messages. Never dispatch a task from an outbound echo.
- **Channel egress.** Bind the chosen connector, account and conversation to the effect. Validate current consent, destination policy and eligibility at send time. Record provider message ID and delivery events separately from model success. Deduplicate out-of-order callbacks. A handoff to a personal messaging client remains a draft until a verifiable send result exists.

## Failure fixtures for release

Run each case against a fresh database and an upgraded one. Inject process death before and after every durable boundary. Assert persisted records and observable provider calls independently.

| Injected condition | Expected outcome |
| --- | --- |
| Two clients edit version 7 or approve the same preview | One update succeeds. The losing client receives a stale-version response. At most one effect is admitted. |
| Response lost after commit, then duplicate webhook and wakeup | One message, occurrence, run and initial hold. Retry returns the original authorized receipt. |
| Worker dies after external submit | One unresolved effect with its hold until reconciled. No blind retry. |
| Device disappears while a cloud routine needs a local file | Visible device wait, no file copied, resume on the permitted device or expire. |
| Revocation while an agent is streaming | Invalidate access, stop affected actions, reject stale tickets, rebuild the authorized view. |
| Human takeover while queued input is in transit | Old-generation input is rejected. No protected frames enter the transcript. |
| Restore followed by a stale client reconnect | Old commands fail epoch validation. No old schedule, approval or session is reactivated. |
| First run after allowance reset with a prior hold | Settle the old hold against its original windows. New work can use only the new entitlement. |
