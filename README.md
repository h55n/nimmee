# nimmee

A personal agent workspace designed for local execution and managed cloud jobs that can continue while your computer sleeps.

**Current build** · Offline TypeScript policy kernel and demo. There is no running assistant service, desktop client or payment collection yet. See [progress](progress.md) and [handoff](handoff.md).

## Try it locally

Use Node.js 24 and npm 11. No account or keys required.

```sh
npm ci --ignore-scripts
npm test
npm run demo
```

The demo chooses context within a token limit, estimates a sample model charge and shows both an admitted request and one blocked by the weekly limit. It performs no network calls. Tests include type checks and an acceptance catalog integrity check.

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
