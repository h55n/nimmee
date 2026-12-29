# Private reviewed skill registry

This local service stores reviewed inert Markdown revisions and explicit per-agent pins. It is not the skill runtime and does not grant tools. The host broker must authenticate the existing user, authorize the exact workspace/member/agent/action and current revision, and separately verify an actual human review. A preview digest is not a grant or an approval. Broker callbacks must be synchronous and read-only; real cross-service revocation and profile activation must share the authoritative permission transaction on integration.

1. Supply only already-staged content: title (512 UTF-8 bytes), Markdown (65,536 UTF-8 bytes) and at most 32 distinct bounded declared tool names. Tool ordering is canonicalized; the Markdown bytes and title otherwise remain exact. The service never follows links, reads referenced files, parses file or package manifests, interprets instructions, or executes declarations.
2. Read the current skill head or target agent's pin through the current-authority broker. Preview a typed revision intent using the exact expected current revision/digest (null for new). The immutable review digest binds actor scope/revision, target, current expected value, content or target digest, and requested enabled state.
3. Present exact content/requirements and diff for external human review. Submit only the verified decision ID, its exact preview digest, and an idempotency receipt key. The service rechecks authority and review inside a transaction; state and receipt commit together. An exact retry after lost response returns only its original scoped receipt if the same authority remains current. Review IDs cannot apply twice.
4. Publishing a local version never changes an agent pin. Each agent explicitly enables, disables, updates, or rolls back to one intact existing version using independent compare-and-set. Old revisions remain available. A rollback to an older content digest can also make it the head at a new head revision, without editing immutable content. No automatic update or real tool activation.

At most 128 heads, 512 distinct versions, 64 distinct versions per skill, 16 MiB aggregate stored document bytes, 1,024 pins and 4,096 mutation receipts per workspace in this slice. Reject capacity rather than evict evidence. The trusted host supplies a dedicated SQLite connection, owns its protected file/lifecycle and keeps authorization current. Exact schema/application ID/version preflight rejects foreign or attached databases before own persistent settings; no path opener or OS access policy. All inputs/outputs are private. This does not implement retention, backup or general disk-tamper recovery.

## Verify

```sh
npm ci --ignore-scripts
npm test
npm run demo
node --test apps/local/skill-registry/registry.test.ts
node apps/local/skill-registry/benchmark.ts
```

The test broker approves only synthetic, exact fixture decisions. Test actual independent SQLite processes, rollback, revocation, replay, version immutability and restart on disposable files. No user file or external provider is consulted. See proposed ADR and changes/78.md. Final skill discovery/import, complete manifest/assets, review UI, publication, agent revision integration and actual runtime/tool authority stay with Codex and maintainer.
