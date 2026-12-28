# Private standing-instruction revision preview

A-005 supporting local read seam. It presents externally edited instruction text as inert data for explicit review. It **does not** reload or adopt instructions into a turn, infer a grant, execute text, save a profile, or read a path. The caller is the trusted host that already selected and authorized a regular open file handle. Never let an unauthenticated client supply this handle or the authorization callback. A file/source reference or digest alone is not a grant.

The host supplies an exact `InstructionBinding`: workspace, subject, agent, opaque source reference, profile revision, authorization and policy revisions, and the host's last accepted digest and optional pending review digest (both nullable). Its `InstructionPreviewFence` must check that the exact borrowed handle still belongs to this authorized instruction source, that all binding fields and revisions are current, and that the observed digest and byte count can be exposed in the current review. It must return exactly `true`. The host, not this helper, owns authentication, source identity, OS permissions, current profile/authority lifecycle and confirmation. Do not use a different handle with the same bytes as identity proof.

```ts
const observed = await previewInstructionRevision(alreadyOpenedHandle, currentHostBinding, authorizeExactReview);
```

The helper snapshots the exact own data fields without invoking getters or proxy traps. It bounds input to the caller's smaller limit and at most 65,536 UTF-8 bytes and 16,384 Unicode points, matching the current profile instruction text bound. It rejects invalid UTF-8 and unsupported controls, preserves exact bytes/BOM/newlines instead of normalizing text, and never logs or returns raw native error details. The authorization callback receives only current binding, the already-owned handle, phase and observed digest/byte metadata, not instruction text.

- `initial`: no accepted or pending digest.
- `unchanged`: exact observed digest equals the accepted digest, no pending review.
- `changed`: observed digest differs from accepted digest, no pending review.
- `pending-match`: observed digest equals the supplied pending review digest. This is **not** proof of human approval or permission to adopt.
- `conflict`: the file changed since the pending review digest, including a return to the previously accepted bytes. Keep the pending and current digests distinct; never silently merge or adopt.

Authorize before any I/O. Inspect through the reviewed `inspectMemoryFile` helper (bounded positioned triple reads/stat checks), recheck exact observed digest/scope before the second coherent observation, compare both exact snapshots, then recheck exact digest/scope immediately before returning the frozen preview. On a read/validation failure recheck current authority before reporting even a file-specific failure. An observed edit during or between observations refuses preview; a subsequent explicit fresh review can inspect current bytes. Revocation/mismatched binding returns opaque `unavailable` without content or digest. This is an observed snapshot, **not** a lock against future or adversarial writes. A later explicit apply/adoption process must revalidate source identity, exact current digest, scope, consent and policy independently under Codex's reviewed architecture. No automatic retry, write, handle close or file-pointer movement here.

```sh
node --test apps/local/instruction-preview/preview.test.ts
```

Tests use generated disposable file content and real external writes, retained only as test fixtures. No actual user instructions, profile, account, path lookup, provider, live next-turn activation, or permission experiment. This is an offline private seam, not a completed A-005 application scenario.
