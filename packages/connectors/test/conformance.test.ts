import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { FixtureAuthority } from '../src/authority.ts'
import { FixtureCatalog, fixtureManifests, parseFixtureManifest, parseInventory } from '../src/catalog.ts'
import { ConnectorHarness } from '../src/harness.ts'

const source = readFileSync(new URL('../../../docs/catalog.md', import.meta.url), 'utf8')
const inventory = parseInventory(source)
const manifests = fixtureManifests(inventory)
const catalog = new FixtureCatalog('inventory-v1', inventory, manifests)
function host() {
  const authority = new FixtureAuthority()
  authority.register('owner-a', { workspaceId: 'w1', subjectId: 'o', role: 'owner' })
  authority.register('agent-a', { workspaceId: 'w1', subjectId: 'a', role: 'agent' })
  authority.register('agent-other', { workspaceId: 'w1', subjectId: 'b', role: 'agent' })
  authority.register('owner-b', { workspaceId: 'w2', subjectId: 'o', role: 'owner' })
  authority.register('agent-b', { workspaceId: 'w2', subjectId: 'a', role: 'agent' })
  return { authority, service: new ConnectorHarness(authority, catalog) }
}
const fixture = { installationId: 'i', manifestId: 'gmail', revision: 'fixture-v1', host: 'local' }
test('I-001: search, filter, inspect all reviewable fields without claiming real provider facts', () => {
  assert.equal(catalog.search().length, 269)
  assert.ok(catalog.search({ query: '  GmaiL ' }).some(m => m.manifestId === 'gmail'))
  assert.equal(catalog.search({ query: 'not-present-123' }).length, 0)
  assert.equal(catalog.search({ kind: 'agent' }).length, 0)
  assert.equal(catalog.search({ host: 'cloud', author: 'Nimmee test harness', category: 'conformance-fixture', capability: 'read' }).length, 269)
  const custom = manifests.slice(0, 3).map((m, i) => ({
    ...m, kind: (['app', 'skill', 'agent'] as const)[i], category: 'example', author: i === 2 ? 'other' : 'test',
    hosts: i === 1 ? ['local'] : ['cloud'], tools: i === 0 ? [{ id: 'fixture-read', access: 'read' }] : m.tools
  }))
  const mixed = new FixtureCatalog('example', inventory.slice(0, 3), custom)
  assert.equal(mixed.search({ kind: 'skill', host: 'local', capability: 'write' })[0]?.manifestId, inventory[1].manifestId)
  assert.equal(mixed.search({ kind: 'agent', author: 'other' })[0]?.manifestId, inventory[2].manifestId)
  assert.equal(mixed.search({ kind: 'app', capability: 'write' }).length, 0)
  const card = catalog.get('gmail')!
  assert.equal(card.fixtureOnly, true)
  assert.match(card.setup, /No provider connection/)
  assert.match(card.terms, /not verified/)
  assert.ok(Object.isFrozen(card.tools) && Object.isFrozen(card.hosts) && Object.isFrozen(card.tools[0]))
  assert.throws(() => catalog.search({ query: 'x'.repeat(257) }), /invalid search/)
})

test('I-002: reject missing, duplicated, reordered, malformed or mismatched inventory/manifest IDs', () => {
  assert.throws(() => parseInventory(source.replace('I-002-269', 'I-002-268')), /inventory ID/)
  assert.throws(() => parseInventory(source.replace('| I-002-001 |', '| I-002-A01 |')), /inventory ID/)
  assert.throws(() => parseInventory(source.replace('`21st`', '`1inch`')), /duplicate/)
  assert.throws(() => parseInventory(source.replace(/\| I-002-269 \|.*\n/, '')), /missing/)
  assert.throws(() => new FixtureCatalog('v1', inventory, manifests.slice(0, -1)), /coverage/)
  assert.throws(() => new FixtureCatalog('v1', inventory, [manifests[0], ...manifests.slice(0, -1)]), /match inventory/)
  assert.throws(() => new FixtureCatalog('v1', inventory, [{ ...manifests[0], name: 'different' }, ...manifests.slice(1)]), /match inventory/)
  assert.throws(() => parseFixtureManifest({ ...manifests[0], schemaVersion: 2 }), /unsupported/)
  assert.throws(() => parseFixtureManifest({ ...manifests[0], fixtureOnly: false }), /unsupported/)
  assert.throws(() => parseFixtureManifest({ ...manifests[0], endpoint: 'https://example.invalid' }), /fields/)
  assert.throws(() => parseFixtureManifest({ ...manifests[0], tools: [manifests[0].tools[0], manifests[0].tools[0]] }), /duplicate tool/)
  assert.throws(() => parseFixtureManifest({ ...manifests[0], hosts: ['local', 'local'] }), /hosts/)
  assert.throws(() => parseFixtureManifest({ ...manifests[0], hosts: ['unknown'] }), /invalid option/)
})

for (const row of inventory) for (const selectedHost of ['local', 'cloud', 'self-hosted'] as const) test(row.testId + ': discover, install, list, revoke and remove synthetic ' + row.manifestId + ' (' + selectedHost + ' fixture host)', () => {
  const { service } = host()
  const m = catalog.search({ query: row.manifestId }).find(x => x.manifestId === row.manifestId)!
  assert.equal(m.testId, row.testId)
  assert.deepEqual(service.listInstallations('agent-a'), [])
  const id = 'i-' + row.manifestId
  const installed = service.install('owner-a', { ...fixture, installationId: id, manifestId: m.manifestId, host: selectedHost })
  assert.equal(installed.fixtureOnly, true)
  assert.equal(installed.host, selectedHost)
  assert.deepEqual(service.listInstallations('owner-a'), [installed])
  assert.throws(() => service.listTools('agent-a', id), /not_found/)
  assert.throws(() => service.listTools('owner-b', id), /not_found/)
  assert.deepEqual(service.listTools('owner-a', id), m.tools)
  service.setGrant('owner-a', id, 'a', ['fixture-read'])
  assert.deepEqual(service.listTools('agent-a', id), [{ id: 'fixture-read', access: 'read' }])
  assert.deepEqual(service.invoke('agent-a', id, 'fixture-read', {}), { toolId: 'fixture-read', value: 'empty', effects: 0 })
  assert.throws(() => service.invoke('agent-a', id, 'fixture-write', { effectId: 'e', value: 'test' }), /denied/)
  service.revokeGrant('owner-a', id, 'a')
  assert.throws(() => service.invoke('agent-a', id, 'fixture-read', {}), /not_found/)
  service.remove('owner-a', id)
  assert.deepEqual(service.listInstallations('owner-a'), [])
  assert.throws(() => service.listTools('owner-a', id), /not_found/)
  assert.throws(() => service.install('owner-a', { ...fixture, installationId: id, manifestId: m.manifestId, host: selectedHost }), /already used/)
})

test('fixture invocation revalidates session, tenant and exact grant; effect retries do not duplicate', () => {
  const { authority, service } = host()
  assert.throws(() => service.install('agent-a', fixture), /denied/)
  assert.throws(() => service.install('owner-a', { ...fixture, revision: 'other' }), /incompatible/)
  assert.throws(() => service.install('owner-a', { ...fixture, host: 'unknown' }), /incompatible/)
  service.install('owner-a', fixture)
  assert.throws(() => service.setGrant('owner-b', 'i', 'a', ['fixture-write']), /not_found/)
  assert.throws(() => service.setGrant('agent-a', 'i', 'a', ['fixture-write']), /denied/)
  assert.throws(() => service.setGrant('owner-a', 'i', 'a', ['*']), /invalid grant/)
  assert.throws(() => service.setGrant('owner-a', 'i', 'unknown', ['fixture-read']), /not_found/)
  service.setGrant('owner-a', 'i', 'a', ['fixture-read', 'fixture-write'])
  service.setGrant('owner-a', 'i', 'b', ['fixture-write'])
  const first = service.invoke('agent-a', 'i', 'fixture-write', { effectId: 'e', value: 'changed' })
  assert.equal(first.effects, 1)
  assert.deepEqual(service.invoke('agent-a', 'i', 'fixture-write', { effectId: 'e', value: 'changed' }), first)
  assert.throws(() => service.invoke('agent-a', 'i', 'fixture-write', { effectId: 'e', value: 'different' }), /key_reused/)
  assert.throws(() => service.invoke('agent-other', 'i', 'fixture-write', { effectId: 'e', value: 'changed' }), /key_reused/)
  assert.throws(() => service.invoke('agent-b', 'i', 'fixture-read', {}), /not_found/)
  service.install('owner-b', fixture)
  service.setGrant('owner-b', 'i', 'a', ['fixture-read'])
  assert.equal(service.invoke('agent-b', 'i', 'fixture-read', {}).effects, 0)
  assert.equal(service.invoke('agent-a', 'i', 'fixture-read', {}).effects, 1)
  assert.throws(() => service.invoke('agent-a', 'i', 'fixture-write', { effectId: 'new', value: 'x', account: 'wrong' }), /fields/)
  service.setGrant('owner-a', 'i', 'a', ['fixture-read'])
  assert.throws(() => service.invoke('agent-a', 'i', 'fixture-write', { effectId: 'e', value: 'changed' }), /denied/)
  authority.revokeSubject('w1', 'a')
  assert.throws(() => service.listTools('agent-a', 'i'), /denied/)
  authority.register('agent-readded', { workspaceId: 'w1', subjectId: 'a', role: 'agent' })
  assert.throws(() => service.listTools('agent-readded', 'i'), /not_found/)
  assert.equal(service.invoke('agent-b', 'i', 'fixture-read', {}).effects, 0)
})

test('incompatible hosts and unsupported fixture tools fail closed', () => {
  const authority = new FixtureAuthority()
  authority.register('owner', { workspaceId: 'w', subjectId: 'o', role: 'owner' })
  const limited = new FixtureCatalog('v1', inventory.slice(0, 1), [{ ...manifests[0], hosts: ['local'] }])
  const service = new ConnectorHarness(authority, limited)
  assert.throws(() => service.install('owner', { ...fixture, manifestId: manifests[0].manifestId, host: 'cloud' }), /incompatible/)
  const unsupported = new FixtureCatalog('v1', inventory.slice(0, 1), [{ ...manifests[0], tools: [{ id: 'real-send', access: 'write' }] }])
  assert.throws(() => new ConnectorHarness(authority, unsupported).install('owner', { ...fixture, manifestId: manifests[0].manifestId }), /unsupported/)
})
