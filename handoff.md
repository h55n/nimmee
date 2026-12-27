# Handoff for Dot, coding agents and maintainers

1. Open [the queue](https://github.com/h55n/nimmee/issues). Verify write access or use a fork. Read AGENTS.md and claim an unassigned issue before editing. Public read access does not grant push permissions. Follow [the work map](docs/work-map.md).
2. Clone h55n/nimmee in an isolated worktree. Run npm ci --ignore-scripts, npm test and npm run demo. No secrets are needed. Do not upload .env files or real conversation histories.
3. Work in parallel on a single vertical slice per PR. The shared boundary is [contracts](docs/contracts.md). Coordinate contract changes through the integrator. The root lockfile is serialized during bootstrap.
4. Start with a simulated local run from user input through a durable event stream and human approval to a verified receipt. In parallel, build the UI against fixtures, the native comparator and the cloud reservation tests. After the contract fixtures merge, connect clients, then add a sandboxed provider. See [delivery gates](docs/delivery.md).
5. End each session with a branch push, tests, open risks, next check-in and one concrete next step on the issue. Do not claim a production capability until its acceptance evidence is attached.

## Outstanding decisions

Confirm merchant country, initial markets, retention policy and approved model jurisdictions before enabling live accounts. WhatsApp personal linking requires a supported route and official assistant eligibility varies by market. Keep both disabled pending approval. Treat SOUL.md as a profile convention pending clarification. Validate the Blood compiler on target hosts before pinning a release. No production credentials, paid services, billing plans, cloud resources or third-party access have been provisioned.

## First failure checks

If CI fails, reproduce with Node 24 and the committed lock. If a side effect has unknown status, reconcile the receipt before retrying. If local and cloud disagree, stop execution and refresh from the designated authority. If spend cannot be priced, fail closed. Never reset a user workspace to repair a development test.
