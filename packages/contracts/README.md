# First v1 wire slice (proposed)

Use Node.js 24. No package install, provider, DB, runtime dependency or remote service is required for the focused test. These contracts are for a trusted authority adapter; do not expose the policy functions directly to unauthenticated inputs.

```sh
node --test packages/contracts/test/v1.test.ts
```

- `v1/wire.ts` exports structural parsers and inferred types. `v1/schemas.json` contains JSON Schema 2020-12 definitions; select a definition, and enable date-time format checking. The TS parser only accepts UTC RFC 3339 instants with milliseconds. Unknown command fields fail; additive response fields are ignored after validation. Unsupported event/operation types stop this slice instead of being silently applied.
- `v1/examples.json` contains a text-message append, one decision, one synthetic effect and one replay page. Message shape and sample queued event match the architecture document. No real people, grants or connected accounts.
- `v1/policy.ts`: `checkMutation` distinguishes a new command, an exact authorized retry, a changed key body and a stale decision version. Resolve the principal, workspace, resource visibility, permission and strong If-Match in the authority. Select the receipt using workspace, subject, epoch, operation, resource and key. A returned replay result must still be within current read access. For new decisions validate the currently displayed intent, expiry, pending status and grant before recording them. `checkApprovalBinding` verifies an already approved synthetic effect against the exact current intent/grant; it does **not** authorize posting to an arbitrary connector, reserve funds, acquire a lease, consume the approval or send anything.
- `v1/replay.ts` projects supported events after a trusted cursor. Use a tenant/principal/epoch-scoped lookup of persisted event identities. A feed, cursor and server-side snapshot must already be authorized. The host commits projections, event identities and checkpoint in one transaction. A fresh snapshot is required on authority revision drift; network verification and actual durable stores are downstream work.
- First-slice limits: opaque IDs of 1–256 characters without control bytes, nonnegative canonical counters up to 18 decimal digits, message text up to 32,768 Unicode code points per part, 32 parts, 128 unique mentions, 32 distinct attachment digests and 256 events/page. Only text appends, once decisions, an offline demonstration effect and `run.queued` events are implemented. Future variants require Codex review. No root dependency or lockfile change.

The inferred types and exported schema derive from the same declarations. To regenerate the schema from the repository root:

```sh
node --input-type=module -e "import {wireSchemas} from './packages/contracts/v1/wire.ts'; process.stdout.write(JSON.stringify(wireSchemas(),null,2)+'\\n')" > packages/contracts/v1/schemas.json
```
