# Private task delegation admission

This Node 24 local SQLite module prepares a bounded private child task offer. It never contacts an agent, reads chat or files, starts a process, spends, dispatches, or confers a grant.

The trusted synchronous host broker must provide the current authenticated workspace, host, policy revision and actor, verify an existing root task, supply a complete current room and ancestor proof, and separately authorize inspection. A caller cannot assign its original requester, room eligibility or policy. The host owns the database path and the clock.

- `registerRoot` captures immutable root facts, original requester, root agent, deadline and limited fan-out, depth and cumulative child capacity.
- `admit` requires the current actor to own the exact parent task. It verifies full ancestry and current recipient eligibility, rejects cycles and stale parent versions, limits expiry and total child count, and atomically stores the child, recipient-bound offer and idempotency receipt. An exact replay requires current scope and returns the original identity/version before parent CAS.
- Optional declared context is restricted to inert exact read tuples within every ancestor's ceiling. The merged predicate verifies the full current requester-to-recipient scope chain for each descriptor. It does not read the referenced data or grant later access.
- `inspect` is private to an eligible original requester, immediate delegator or assignee with current broker approval. It inspects the internal plan only, not delivery or completion.

A changed root authority blocks admission and inspection. An authorized expired registration/admission leaves only a terminal clock observation, so a fresh process cannot admit by rolling back past that deadline. Inspection does not write a clock or marker. No archived offer creates a new authority; future execution requires a separate current approval, lease, data policy and admission accounting. No role is permitted to use this interface as a substitute for shared task dispatch. No production rollout or existing database migration is performed. Keep the module disconnected and retain its private rows to roll back.

Use only isolated synthetic fixture tests:

```sh
node --test apps/local/task-delegation/delegation.test.ts
node apps/local/task-delegation/benchmark.mjs
```
