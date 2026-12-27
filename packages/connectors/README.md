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

### Fixture intake and chat ownership

The trusted fixture host enrolls each installation with an explicit workspace host ID and calls `capture` before deferred processing. Capture signs the chat and exact topic generations into the offline envelope. `receive` verifies both against current binding state. Unlink and revocation retain bounded generation tombstones so an earlier unseen delivery cannot be relabeled under a new owner. An unstamped envelope is rejected. Do not recapture stale raw input as fresh; a real vendor transport must establish trustworthy ordering before using a binding.

One workspace-and-host tuple owns a whole chat while any topic is active. Same-host installations can link separate topics, preserving exact topic and sender routing. A topic from another workspace or host cannot acquire a parallel binding. The last unlink releases ownership without reusing its generation.

The synthetic replay ledger keeps up to 4,096 authenticated event IDs. At capacity, a valid unseen event returns `capacity`, earlier duplicates retain their prior deduplication status, and new pairing issuance stops. Unlink and revocation remain available. No receipt, ownership tombstone or consumed code is evicted to make room. This fixture has no live retention or restart guarantee; a production service requires the durable inbox and provider freshness contract.

## Integration

These modules are an isolated conformance lane, not a deployed service or a replacement for the shared contracts. The production authority must own identity, leases, durable installations and grants, channel inbox/outbox, replay and policy. It must bind receipts to the reviewed intent and implement durable unknown-outcome reconciliation. Persist the actual provider transport's credentials only in the server-side vault. Do not copy this in-memory fixture authority or codec into a live provider.

Next: after #4 contract review, register connector fixtures with the root CI test gate, wire the host using the authority's validated session and event interfaces, source licensed/versioned actual provider manifests, record individual exceptions, and build one reviewed sandbox adapter. Record OS, live-provider and restart evidence separately. The integrator owns the root scripts and lockfile.
