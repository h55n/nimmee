# Connector conformance harness

Issue [#3](https://github.com/h55n/nimmee/issues/3), fixture-only. No network, provider keys, paid calls or external messages. Node 24. No added dependencies.

Run from repository root after the locked dependency install:

```sh
npm ci --ignore-scripts
npm test
node --test "packages/connectors/test/*.test.ts"
```

## Tested scope

| Requirement | Evidence | Limit |
|---|---|---|
| I-001 | Strict manifest shape/version, indexed lookup, query, category, author, kind, host and capability filters, immutable metadata | No UI or live discovery |
| I-002 | Every catalog test ID in docs/catalog.md, for local/cloud/self-hosted logical fixture selections: discovery, install, tool list, explicit grant/read, revocation, remove | The inventory contains names, not vendor manifest bodies. Generated manifests are clearly synthetic. No claim about actual vendor capabilities, authentication, terms, host availability or live access |
| I-019 | Fake managed relay proof, private/group challenge, exact 15-minute single use, sender/chat/topic fences, rotation, replay and ordinary Start forwarding, revocation | No Telegram bot, webhook, credential, external delivery, persistence or real account |

Catalog data remains data. No URL, prompt, package or command from a manifest is executed. Fixture tools accept only known fields, shapes and operations; a catalog result or installation is not an agent grant. The fixture host controls session issuance and current membership. A grant is exact to one installation, member generation and declared tool. Every fixture invocation rechecks that grant, then a same-intent, same-actor write retry returns the earlier receipt. Effects are in-memory and synchronous. No real write or approval decision is modeled.

The managed relay fixture authenticates a bounded JSON envelope with an in-process synthetic HMAC. The real Telegram integration must use the supported webhook proof, trusted route and provider-derived sender/group authority, not this proof or an unverified client-supplied role. Pairing creates a narrow inbound routing binding only, not a workspace permission. Generated pairing values have 128 bits of entropy; only digests remain pending, consumed values cannot be reissued and the code is absent from forwarded linking events. Ordinary Start messages on a bound route are forwarded. Only the linked sender/topic may pass this scaffold. Group expansion needs reviewed policy for I-021. Unknown, expired and malformed link codes do not become an agent instruction.

## Integration

These modules are an isolated conformance lane, not a deployed service or a replacement for the shared contracts. The production authority must own identity, leases, durable installations and grants, channel inbox/outbox, replay and policy. It must bind receipts to the reviewed intent and implement durable unknown-outcome reconciliation. Persist the actual provider transport's credentials only in the server-side vault. Do not copy this in-memory fixture authority or codec into a live provider.

Next: after #4 contract review, register connector fixtures with the root CI test gate, wire the host using the authority's validated session and event interfaces, source licensed/versioned actual provider manifests, record individual exceptions, and build one reviewed sandbox adapter. Record OS, live-provider and restart evidence separately. The integrator owns the root scripts and lockfile.
