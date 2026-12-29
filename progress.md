# Progress · 2026-12-27

## Review through batch 8

40 implementation and support PRs merged through 9d05bb8. See the [review ledger](changes/105.md) for exact head and merge commits, quality flags, holds and verification. The offline wire boundary, SQLite journal, fixture workspace, connector and policy helpers are integrated. The PostgreSQL ledger remains disposable. No live deployment, payment authority, native enablement or production model integration.

Verified production acceptance remains 0/379. The 269 plugin identifiers are indexed, with no end-to-end verification claimed. Unit and fixture tests track a different measure.

## Archived kickoff snapshot

|Area|State|Evidence|
|---|---|---|
|System and experience design|Drafted|README links architecture, contracts, tokens, prompts and cost model|
|Acceptance inventory|Indexed|218 desktop, 84 agent and 77 integration scenarios. Overlap is intentional. These are requirements, not passes.|
|Policy kernel|Offline tests pass|Plan constants, token estimates, calendar month and Monday UTC resets, spend admission and context ranking|
|Local runner|Simulation only|npm run demo, no durable reservations or live model calls|
|Release engineering|Bootstrap|Lockfile, CI workflow, PR template, ownership rules|
|Clients, cloud, native, providers and payments|Planned|See delivery gates and GitHub issues|

Local Windows Node 24 verification: strict typecheck and 9 unit tests passed. Catalog structure passed. No installer, audited live connections, provider eligibility, production load results or full visual parity claims. Log future results by commit, platform and test command. Reconcile inventory at every release.

## Completion snapshot

0 of 379 product scenarios independently verified. Desktop 0/218, agents 0/84, integrations 0/77. Separately 269 catalog entries indexed, 0 verified end to end. Six initial work packages queued, unassigned at kickoff. See the [live queue](https://github.com/h55n/nimmee/issues) and [work map](docs/work-map.md). Kernel unit tests are separate from product acceptance.

At 6fb3419 the TypeScript baseline contained 119 lines of core policy code, 20 demo lines and 86 test lines. Initial CI passed Windows, Linux and macOS. Changes after that revision require new CI evidence.
