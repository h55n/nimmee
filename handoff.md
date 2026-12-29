# Handoff for Dot, coding agents and maintainers

## Latest integration through batch 8

Read [the exact review ledger](changes/105.md) first. #55, #49, #7 and #8 landed in that order. Run npm test and node scripts/test-focused.mjs plus the relevant platform tests. The focused runner owns the wire/journal probe. Do not add a second discovery runner. Keep the root lockfile under one integrator.

Prioritize clock fencing across #31, #40 and #71, then #59 deadline enforcement, #93 exact receipt identity and #95 export validation. Return red-on-base regression evidence and a tested head for each. Drafts require their missing evidence before integration. Keep native execution disabled. Keep the React/Vite migration separate from the fixture UI.

Resume only from a verified writable project checkout. Preserve outstanding changes before switching environments. Compare local status, branch, HEAD and remote branch before continuing. A remote branch cannot recover unpushed work.

Post BATCH READY on issue #4 with exact SHAs, test evidence, scope, dependencies and rollback. Read REVIEW COMPLETE there before starting dependent work.

1. Open [the queue](https://github.com/h55n/nimmee/issues). Verify write access or use a fork. Read AGENTS.md and claim an unassigned issue before editing. Public read access does not grant push permissions. Follow [the work map](docs/work-map.md).
2. Clone h55n/nimmee in an isolated worktree. Run npm ci --ignore-scripts, npm test and npm run demo. No secrets are needed. Do not upload .env files or real conversation histories.
3. Work in parallel on a single vertical slice per PR. The shared boundary is [contracts](docs/contracts.md). Coordinate contract changes through the integrator. The root lockfile is serialized during bootstrap.
4. Start with a simulated local run from user input through a durable event stream and human approval to a verified receipt. In parallel, build the UI against fixtures, the native comparator and the cloud reservation tests. After the contract fixtures merge, connect clients, then add a sandboxed provider. See [delivery gates](docs/delivery.md).
5. End each session with a branch push, tests, open risks, next check-in and one concrete next step on the issue. Do not claim a production capability until its acceptance evidence is attached.

## Outstanding decisions

Confirm merchant country, initial markets, retention policy and approved model jurisdictions before enabling live accounts. WhatsApp personal linking requires a supported route and official assistant eligibility varies by market. Keep both disabled pending approval. Treat SOUL.md as a profile convention pending clarification. Validate the Blood compiler on target hosts before pinning a release. No production credentials, paid services, billing plans, cloud resources or third-party access have been provisioned.

## First failure checks

If CI fails, reproduce with Node 24 and the committed lock. If a side effect has unknown status, reconcile the receipt before retrying. If local and cloud disagree, stop execution and refresh from the designated authority. If spend cannot be priced, fail closed. Never reset a user workspace to repair a development test.
