# nimmee

A personal agent workspace designed for local execution and managed cloud jobs that can continue while your computer sleeps.

**Current build** · Offline policy and wire contracts, local persistence, browser UI fixtures and connector previews. No production agent service or payment collection is enabled. See [progress](progress.md) and [handoff](handoff.md).

## Try it locally

Use Node.js 24 and npm 11. No account or keys required.

```sh
npm ci --ignore-scripts
npm test
node scripts/test-focused.mjs
npm run demo
```

The demo chooses context within a token limit, estimates a sample model charge and shows both an admitted request and one blocked by the weekly limit. It performs no network calls. The root test command runs strict type checks, the core suite and acceptance catalog integrity. The focused test gate lists and runs tracked Node test files in landed contract, connector, UI, local and native-context source trees; it includes native fixture type checks and local wire compatibility when those packages land. It does not rerun the root core tests. It ignores generated/dependency and asset directories, fails when a landed suite is empty, an established source/test pair is incomplete or a required contract is missing, and reports unlanded suites explicitly. Add new tests to Git and use `node scripts/test-focused.mjs --list` to inspect the test plan.

Public GitHub CI runs both test commands under Node 24.24.0 on standard Linux, Windows and macOS runners with read-only access and no secrets. This retains public fork pull-request checks without increasing their privileges; checkout credentials are not persisted and no shared job runs in a private repository. On Ubuntu 24.04, the landed contract suite also requires an independent Draft 2020-12 JSON Schema comparison using the checked-in hash-locked Python 3.12 wheel requirements and checker. This uses a temporary venv, not the root package lock. Once those files land, reproduce it using a fresh local venv, `python -m pip --isolated install --require-hashes --only-binary=:all: --no-cache-dir --index-url https://pypi.org/simple -r packages/contracts/test/schema-requirements-linux.txt` and `python -B packages/contracts/test/schema-check.py`.

These are offline tests, not proof of product acceptance, real provider integration, native Blood sandbox activation or a PostgreSQL rollout. Separate gated workflows and reviewed platform evidence remain necessary.

## System map

|Start here|Scope|
|---|---|
|[Architecture](docs/architecture.md) · [Contracts](docs/contracts.md)|Authority, leases, APIs, records, sync, isolation and recovery|
|[Routing](docs/routing.md) · [Prompts](prompts/)|Model choice, multimodal pipeline, consent and agent profile|
|[Economics](docs/economics.md)|Plans, usage, resets, payment and risk assumptions|
|[Experience](docs/experience.md) · [Desktop](docs/features-desktop.md)|UI, themes, accessibility and screen scenarios|
|[Agents](docs/features-agents.md) · [Integrations](docs/features-integrations.md)|Runtime and connector requirements|
|[Plugin inventory](docs/catalog.md)|269 stable plugin test IDs with display names|
|[Delivery](docs/delivery.md) · [Contributor rules](AGENTS.md)|Milestones, ownership and merge protocol|

Checkboxes describe intended behavior. The issue tracker records implementation and verification. All plans and prices are provisional. Public development repository. Read [security rules](SECURITY.md) and the [parallel work map](docs/work-map.md) before contributing.
