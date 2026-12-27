# Scope, parallel execution and completion

The [issue queue](https://github.com/h55n/nimmee/issues) is live. This is a baseline at kickoff. Every row below starts queued. A suggested lane is not an assignment. Dot can claim a lane only after confirming access and posting its claim. The integrator resolves conflicts and reviews PRs. Never run two owners in the same checkout.

|Lane|Owned outcome|Prerequisite for integration|Proof|
|---|---|---|---|
|#4 Core|Typed wire fixtures|Contracts review|Reject duplicate, stale, wrong tenant and malformed events|
|#5 Dot UI|Responsive shell and approval cards|#4|Keyboard, compact and wide, both themes, no live effects|
|#2 Runtime|SQLite run journal|#4|Crash before and after approval, recover once|
|#1 Cloud|Atomic holds and receipts|#4|Concurrent retry, window rollover, provider outage|
|#3 Connectors|Catalog and Telegram simulator|#4|269 discovery records and scoped revocation|
|#6 Native|Blood context scorer|Current TS kernel|Same vectors, failure fallback and measured speed|

All six can start on independent fixtures. Merge #4 first for consumers. Native can merge independently. Next integrate #2 and #5 with a fake provider, then #1 and #3 with a sandbox tenant. Gate real providers on consent and cost controls. Keep experimental channels off. The next waves below require scoped issues before starting.

## Engineering sizing

Indicative incremental hand-written thousands of lines including tests, excluding generated types, dependencies, assets and documentation. Count a shared capability once where it is owned. These are broad assumptions for estimation, not output quotas. Re-estimate from merged vertical slices after two sprints.

|Workstream|Primary inventory and scope|kLOC|
|---|---|---:|
|Shared UI, web, desktop|D setup, chat, settings, approvals, artifacts, themes|30–55|
|Phone and remote device|D hosts, compact screens, pairing, notifications|12–25|
|Agent engine|A lifecycle, providers, routing, memory, rooms, skills and routines|22–40|
|Cloud and persistence|Contracts, auth, sync, scheduling, backup and isolation|20–40|
|Tools and computers|I browser, desktop, voice, media, takeover and sandbox|18–38|
|Connectors|I channel, OAuth, MCP, catalogs, reusable adapters|18–45|
|Commerce|Metering, invoices, refunds, abuse and regional controls|10–20|
|Native|Blood execution, reference checks and packaging|5–12|
|Release engineering|OS matrix, migrations, recovery and operational checks|10–20|
|Total|Shared adapters and catalog metadata|145–295|

If each of 269 plugins needs a bespoke adapter rather than a shared protocol, at 300–1,000 additional lines each, add about 81–269k lines and replan delivery. External approvals may block release independently of code size.

## Evidence and status

Each acceptance ID is its own verification unit. Track platform variants in the issue. Never add plugin records to the feature denominator. Overlapping checks verify distinct surfaces. A verified check requires evidence for every applicable platform. Blocked items stay in scope.

|State|Required evidence to enter|
|---|---|
|Queued|Owned paths, acceptance IDs and failure case defined|
|Claimed|Issue comment with owner, branch, base SHA and check-in|
|In progress|Draft PR with reproducible fixture and failing or pending test|
|Review|Green tests, screenshots where relevant, cost and rollback notes|
|Merged|Reviewed integration SHA on main|
|Verified|Independent reproduction, build and platform, negative check and evidence link|
|Blocked|Specific external dependency, owner, retry date and safe fallback|

Only the integrator checks a catalog box after verification. Reopen on regression. Copy this example into changes/<issue>.md and fill every field.

```text
Issue / IDs / owner / branch / paths:
State / last update UTC / next check-in:
Base and merge SHAs / tested builds and platforms:
User outcome / reproduction steps:
Success and failure evidence / CI URL:
Privacy, permissions, cost delta and rollback:
Gaps / dependency / next owner and action:
```

## Agent startup prompt

Read AGENTS.md, SECURITY.md, handoff.md and the linked issue. State the outcome and owned paths. Verify another owner has not claimed it. Work on one branch using isolated fixtures. Keep contracts stable. Open a draft PR early. Report observed results, blockers and next step. Never claim a mock proves a real integration. Never put secrets or user data in evidence.
