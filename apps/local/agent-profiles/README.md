# Private local agent profiles

This Node 24 service stores reviewed agent profiles without opening a browser, creating a process, or contacting a provider. It accepts a trusted host-owned database path, authorization broker and review broker. An external client must never choose these brokers, assert its own trusted scope or write this database directly.

1. Ask the host to prepare `preview` for a validated create, edit, or eligible copy request. Preview returns the normalized settings and exact digest without persisting them. A caller can cancel by doing nothing.
2. Display those exact settings. The trusted host verifies the human's approval for the scope and digest by means of a nonsecret review identifier. The digest alone cannot approve a request.
3. Submit `apply` with the unchanged request, confirmed digest, review identifier, and one stable retry key. A new mutation commits the profile, immutable revision and receipt together. An exact retry rechecks access and returns only the original identity and revision. A review consumed by another logical mutation cannot be reused.
4. Use `get` or paged `history` with current owner authority. A profile gives no right to start a task or use a provider.

A copy has a fresh profile identity and a distinct, already-authorized destination workspace. The same trusted subject needs both source-copy and destination-create authority. The copy can carry profile presentation and role fields; it copies instructions only with an explicit reviewed option and defaults notifications to off. It copies no skill, history, connection, grant, credential, artifact, file handle, browser, or session. All profile text must be rendered as untrusted user content.

This slice does not provide user-facing UI, provider settings, generated natural-language drafts, voice or avatar assets, workspace provisioning, or application of revisions to a live conversation. Model accounts, skills, budgets, event publication and next-safe-turn integration require separate review. No external communication or deployment is configured.

Tests use only disposable SQLite fixtures.

```sh
node --test apps/local/agent-profiles/profiles.test.ts
node apps/local/agent-profiles/benchmark.mjs
```
