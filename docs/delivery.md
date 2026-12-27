# Release plan and dependencies

Planning estimate for four experienced full-time engineers plus part-time design, operations and security review, aided by coding agents. Weeks from kickoff, overlapping tracks. Reforecast after two measured sprints. Vendor approvals, native signing, licensing and policy changes can extend dates. No external approval date is assumed.

|Weeks|Exit gate|Evidence|
|---|---|---|
|1–2|Foundation|Contracts reviewed, fixtures, budget caps, UI tokens, architecture decisions, feature inventory reconciled with current releases|
|3–6|Local alpha|Create agent, stream a real reply, save and restore conversation, grant and revoke one tool, restart offline, signed development shell|
|5–10|Cloud MVP|Phone or web triggers cloud job with laptop off, live updates, Telegram, browser takeover, cancellation and budget settlement|
|9–16|Private beta|Multi-agent rooms, attachments, model switching, voice, scheduled routines, billing sandbox, restore drill, integrations and mobile pairing|
|15–24|Paid pilot|Tenant isolation review, signed installers, staged updates, support runbooks, refunds, metered workspaces, real-world costs measured|
|22–36|Broad release|Desktop matrix, remote computers, mobile distribution, enterprise controls, marketplace and documented connector checks pass|
|32–52|Full target review|Exercise every catalog ID on supported platforms, resolve gaps and document vendor-blocked capabilities separately|

A solo maintainer aided by agents should budget roughly 12–24 months for the broad scope. A narrower cloud MVP could take 3–5 months solo. Estimates include testing and integration. Never call a blocked feature complete.

## Work partition

Core owns packages/core and versioned fixtures. Desktop owns apps/desktop and apps/local. Web owns apps/web and packages/ui. Cloud owns apps/api, migrations and infrastructure. Connectors own packages/connectors. Native owns native/. Only the integrator edits root lockfiles during parallel bootstrap. Record requested dependency changes in the PR for reconciliation. Keep versioned wire examples shared. Feature work uses disposable test accounts and no production data.

For each inventory ID track planned → claimed → implemented → verified, or blocked with reason, evidence, tested OS, commit and reviewer in the linked issue. One issue can cover several IDs if tests isolate each behavior. Before closing a milestone reconcile the latest release delta, settings, hidden shortcuts, feature flags, platform exceptions and removal notices. Re-run offline, fresh install, upgrade and downgrade paths.

## Launch gates

Measure first token, queue age, tool success, duplicate effects, cancellations, cost per successful run, free cohort cost and p95 memory. Proposed targets are 99.9% monthly API availability, p95 enqueue under 500 ms and zero cross-tenant reads or duplicate charges. Exercise a tenfold traffic burst, vendor timeouts, exhausted budgets, failed migrations and provider revocation. Block launch on unresolved critical or high security findings. Roll out by cohort 1%, 10%, 50%, 100% with a pause for error and cost review at each step. Roll back binaries independently of additive migrations. Keep paid features disabled until merchant approval and reconciliation tests pass.
