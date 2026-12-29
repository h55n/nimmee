# Private human task state

This Node 24 local service records internal human-work states. It does not contact people, read evidence files, create an inbox notification, dispatch work, or prove that a recorded human report actually happened.

The trusted host verifies an existing task, current workspace/room/owner, immutable original requester, current actor identity, and policy. A target must be currently verified as an eligible human in the same room. Verify opaque evidence references separately for the authorized target. An ID provides no access to the underlying content.

- The current task owner can offer work or explicitly reassign unfinished work. A reassignment increments the generation and resets pending state. After an assignee's membership revision changes, a current owner can explicitly issue a new assignment; the old one does not silently reactivate.
- Only the exact current assignee and assignment generation can accept, block, resume, or report completion. Full completion is terminal. A due time records the planned UTC instant and an overdue indicator, not an automatic cancellation or notification.
- Every incoming mutation has the exact current state version and a stable retry key. Immutable history, state and a narrow receipt commit together. Replay revalidates current scope and assignment before returning metadata. A previous assignee cannot see or alter the current work.
- Private inspection verifies evidence references again; owner-only history returns narrow status and revision metadata without evidence references or former assignee identities.

No actual recipient list, external sender, provider, public route, evidence access or grant issuance exists here. A live inbox or task system requires Codex review of shared authority and enrollment. Disconnect the module and preserve its store to roll back.

Use only synthetic fixtures:

```sh
node --test apps/local/human-work/work.test.ts
node apps/local/human-work/benchmark.mjs
```
