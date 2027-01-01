# Private reviewed selected-agent skill distribution

This offline consumer coordinates existing reviewed `SkillRegistry` pin operations. The authenticated host supplies the current trusted `SkillScope` and registry; this module does not establish either one. A request names one existing immutable skill digest, its desired enabled state, and 1 to 16 distinct agents. No all-agent selection, discovery, import, install, transfer, execution, tool grant or actual profile activation.

## Review and apply

1. The host uses existing `registry.readPin` and `registry.preview` for each explicitly selected agent. A preview binds the exact expected pin, desired digest/state, agent, member, workspace and authority revision. Independently display and verify human review for every pin. A supplied preview digest alone is not a review.
2. Provide a single `DistributionRequest` to `distributeReviewedSkill(registry, currentScope, request)`: common `skill`, `digest`, `enabled`; each target has `agent`, exact `expected` pin (or null), verified `reviewId`, `reviewDigest`, and stable unique `receiptKey`. No per-target skill/digest override. The module copies and validates the entire request and scope before consulting the registry. Empty/oversized/sparse lists, unknown/accessor fields or proxies, invalid bounds and duplicate agents, review IDs, review digests or receipt keys are invalid input, with no read or mutation.
3. The existing authorized `readVersion` and each explicit `readPin` preflight the common intact version and current target access. No content or current pin values are returned. An unavailable common version returns unavailable for all selected targets; an unavailable selected-agent preflight returns unavailable for that target and not_attempted for all others. The broker must reject unknown agents. Preflight does not reserve a CAS value or guarantee authority stays current.
4. The existing registry `apply` checks exact preview/review/CAS and current permission inside each independent durable transaction. It alone authenticates the verified review. A receipt outcome means an exact matched durable pin receipt, possibly recovered by idempotent replay; it does not prove a new mutation. A typed conflict or capacity denial is a known safe failure and may allow the next selected pin. All other failures, including malformed/mismatched replies, are unavailable; stop the remaining pins and label them not_attempted. The registry does not distinguish denied from other unavailable states; do not guess or reveal internal errors. No automatic retry. If a prior commit or response is uncertain, explicitly reconcile using the same scoped per-pin intent, decision and receipt key through this entrypoint or the existing store. A revoked/changed review cannot authorize a new mutation. Exact committed receipt recovery remains subject to the registry's current-authority rule and does not repeat the original mutation. Reauthorize and obtain new review/keys for a changed intent. No atomic all-agent claim.
5. To undo a distribution result, read the now-current pin, preview its independently chosen previous digest and enabled state, obtain a new review and receipt; submit that one agent. For an originally unpinned agent, retain the pin in disabled state instead of deleting it. Never automatically roll back another agent or discard receipts. If another pin update intervenes, existing CAS rejects the stale rollback.

No direct SQLite statements or permission-broker calls in this consumer. The host still owns the private database lifecycle and permission transaction; the registry owns immutable versions and per-pin receipts. Consumers must not treat declared tools, preview hashes, or selection as additional authority. Paired-phone selection, real agent roster, UI review, profile integration and actual skill/tool activation remain outside this partial A-065 slice.

## Verify

```sh
node --test apps/local/skill-distribution/distribution.test.ts
node --test apps/local/skill-registry/registry.test.ts
npm test
node scripts/test-focused.mjs
npm run demo
node apps/local/skill-distribution/benchmark.ts
```

The new tests and benchmark retain newly created synthetic disposable fixture files under the selected temporary test location. They access no real user agent, skill, provider or credential. See `changes/116.md` and GitHub issue/PR for measured evidence and remaining platform/integration gates.

## Final disclosure

Construct DistributionRegistry with a trusted DistributionBroker. Its synchronous disclose decision must verify the current scope, version and all agents with protected outcomes together. Denial or an exception withholds those results. An unavailable result can follow a committed pin. Recheck authority and explicitly retry only with the original reviewed receipt keys.
