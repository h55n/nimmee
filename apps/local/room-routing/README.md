# Private accepted-message room routing

This Node 24 local SQLite module proposes private responder plans. It does not read message text, change who is in the room, request a classifier, send anything or start a worker.

A trusted host independently verifies that the viewer can inspect or plan the already accepted message. It supplies the current immutable room/message/roster revisions, policy, typed mentions, feature limits and bounded eligibility signals. It may include already authorized classifier scores from the same room. Do not accept these facts from the renderer or from message text.

- Explicit authorized mentions are resolved first and deduplicated without changing their order. If an explicit candidate is missing, ineligible, or exceeds the cap, no unrelated lead or score gets the work.
- Lead mode requires the actual configured lead to be eligible. Everyone mode needs a current eligible accountable lead and a group within the fan-out cap. Mention-only without an explicit mention is unassigned.
- Automatic mode chooses only a unique, eligible, sufficiently confident hint. Absent, low or tied valid evidence can use the *explicitly allowed* current eligible lead, with the reason recorded. A hint for an unauthorized or missing agent is invalid and cannot use fallback. An unavailable lead or disabled fallback yields an unassigned result.
- The module stores a private immutable decision version and actor-scoped receipt in one transaction. Exact current evidence can reuse a decision. A stale decision/replay never returns prior recipients. Replanning requires an explicit new key and exact current version. Older source revisions than the committed route are rejected.

The result grants no authority, delivery, budget or execution. A future task boundary must revalidate all capability, cost, roster and role checks. There is no public wire shape, current live authority integration, model, or actual dispatch. Disconnect the module and retain its private file to roll back.

Synthetic checks:

```sh
node --test apps/local/room-routing/routing.test.ts
node apps/local/room-routing/benchmark.mjs
```
