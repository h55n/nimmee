# Private stale profile conflict review

D-040 and A-002 supporting non-mutating review and preparation. This consumer uses only the existing `AgentProfiles.get`, bounded `history`, and `preview` operations. It does not import or implement an apply action, create or duplicate agents, grant access, change profile state, start a provider, or perform a merge on its own.

The host must own the exact borrowed AgentProfiles store and current workspace, subject, agent, and authorization/policy revisions. It must authenticate the caller and confirm the original editing base revision and exact profile fingerprint from its authorized editor state, plus the exact proposed draft fingerprint and opaque store/edit references. The fingerprint helper computes a change detector from the strict normalized seven-field profile. A digest, agent ID, revision or reference is not authority. Never accept the resolver from an untrusted client. An inspect grant permits only the authorized review; preparing a resolved preview additionally requires current prepare access and the underlying existing edit-preview authorization.

```ts
const review = inspectProfileConflict(store, binding, originalProposedProfile, authorizeExactConflict);
// The authorized user sees the reviewed fields, then explicitly chooses each divergent field.
const resolved = prepareResolvedProfileEdit(
  store, binding, originalProposedProfile, review.reviewDigest,
  { instructions: "proposed" }, // only if instructions is a divergent field
  authorizeExactConflict,
);
```

Both calls take strict plain own-data snapshots. Current trusted authority must match the entire immutable binding and actual store before reads and again before exposure. The existing selected `get` returns the current revision. Read exactly one historical row with `history(scope, selectedAgent, baseRevision - 1, 1)`; it must be the precise original revision and match the host-verified original fingerprint. No broad history or caller-assembled base/current is accepted. The current revision must be newer than the original base. Invalid, unknown, malformed, missing, foreign, revoked, stale, throwing or changed state fails with the same opaque `ProfileConflictUnavailable("unavailable")`. A new review is required, not an automatic refresh.

**Field rules** on the existing normalized profile: name, job, instructions, avatar, color, backdrop and notifications. If the proposed value equals the original, preserve the current value. If the current value equals the original, use the proposed value. If both made the same change, agree. Otherwise mark a conflict. Instructions are a single atomic value; there is no guessed text merge. The frozen review contains only exact authorized field name/base/current/proposed and disposition, base/current revisions and its exact review digest. Those values remain private untrusted text; a future UI must render them safely.

When preparing, re-read the authorized original and current, recompute the same review digest and require exactly one explicit `current` or `proposed` choice for every divergent field and no other choice. Re-read the current revision and compare its exact state before the existing edit preview. Existing `preview` performs the actual current-revision CAS. Return only the frozen exact existing edit request (target, expected current revision, resolved profile) and its validated existing preview. Fresh current state and exact authority before disclosure. This is still a non-mutating preview, not approval, a receipt, or an instruction to apply. No cancellation side effect.

A trusted host must display the final exact existing preview, obtain separate human approval bound to its digest and review ID, then call the already-reviewed **AgentProfiles.apply** directly with that exact request and a stable approved key. A concurrent change requires a new reviewed proposal; no automatic retry. This consumer does not implement or change apply, receipt/replay, authorization or grant rules. Existing CAS protects the eventual edit; distinct read transactions and the host verifier are not an atomic distributed lock, and the host must handle a subsequent change rather than assume the returned review is permanently current.

```sh
node --test apps/local/profile-conflict-review/conflict.test.ts
```

Actual synthetic SQLite separate process and handle tests, exact bounded historical query, v1/v2/v3 and reopen, all seven fields, opaque negative paths and direct existing separately approved apply/replay. Only synthetic data; tests retain generated disposable private DBs. No UI, real cross-device authentication, live profile activation, provider, send, costs or full scenario acceptance. Roll back by reviewed revert of the isolated consumer, tests and record without altering the existing store.
