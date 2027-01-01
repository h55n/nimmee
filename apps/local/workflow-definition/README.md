# Local workflow definitions

This host-private service stores reviewed, inert workflow graphs. It implements the graph definition, branch validation, revision, and undo portion of A-079. It does not implement an editor screen, run state, workflow execution, deployment, provider calls, schedules, approvals of effects, or tool access.

## Use

Construct `WorkflowDefinitions` with an application-owned dedicated database filename and synchronous trusted broker callbacks. Do not expose the database path, these callbacks, or this API to untrusted clients. The host must authenticate the current user and validate current authorization, ownership, and exact typed reference visibility for each call. The broker must hold or fence these facts through acceptance before production use; the standalone store has no transaction with an external authority.

- `preview(scope, request)` is read-only. It validates the current expected revision and graph and returns a canonical next version and exact review digest. It does not grant authorization or consume a review.
- `apply(scope, request, approval)` accepts only a separate trusted review for that exact digest and review ID. It rechecks current authority and reference visibility immediately after review. It saves the immutable revision, head and receipt in one transaction. An exact retry can return the recorded result without a new review, subject to current authority and visibility.
- `inspect(scope, workflowId, revision?)` returns the current or specified immutable version only to an authorized current owner with visibility of every referenced identity. It does not report live step state.
- `close()` releases the SQLite connection.

The request kind is `create`, `edit`, or `undo`. Create supplies `expected: null` and a graph. Edit supplies the current expected revision and a graph. Undo has the current expected revision and a prior `fromRevision` instead of a graph. The service restores the prior graph as a **new** revision with a new review. A changed create/edit/undo with a previously used idempotency key is rejected.

## Graph rules

Use one entry. Every agent or model node takes one `next` edge. Conditions take `yes` and `no` edges, and approval-definition nodes take `allow` and `deny` edges. The two branches must have different destinations. Outputs terminate. Nodes contain opaque typed references only, not prompts, code, URLs, paths, credentials, grant values or executable payloads. The graph permits shared successor nodes as topology only. It rejects loops, disconnected nodes, duplicate IDs or labels, edges into entry, unknown fields, and graphs larger than 48 nodes, 96 edges or 24 nodes along one path.

## Verify

Use the repository's Node 24 toolchain. Run:

```sh
node --test apps/local/workflow-definition/workflow.test.ts
node apps/local/workflow-definition/benchmark.mjs
```

The tests use disposable SQLite files and fresh worker processes. The benchmark measures graph preview and commit on synthetic maximum-node graphs. No real user, model, provider, execution step or account was used.

To inspect synthetic databases after a run, point the operating system temporary directory at an isolated test folder and set `NIMMEE_RETAIN_TEST_FIXTURES=1`. This option affects only the test and benchmark commands; the service does not read it.

## Final decision

The trusted broker must implement current as a synchronous snapshot of the operation and every distinct typed reference. A new write additionally supplies the exact confirmed review including ID and digest. Validate all facts together and hold the decision through acceptance. Preview, inspect and exact receipt replay pass null for the review and cannot commit a new definition.
