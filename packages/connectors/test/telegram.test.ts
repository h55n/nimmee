import assert from 'node:assert/strict'
import test from 'node:test'
import { FixtureAuthority } from '../src/authority.ts'
import { FixtureRelayCodec, FixtureTelegramRelay } from '../src/telegram.ts'

function setup() {
  const authority = new FixtureAuthority()
  authority.register('owner-a', { workspaceId: 'wa', subjectId: 'a', role: 'owner' })
  authority.register('owner-b', { workspaceId: 'wb', subjectId: 'b', role: 'owner' })
  authority.register('agent-a', { workspaceId: 'wa', subjectId: 'ag', role: 'agent' })
  const codec = new FixtureRelayCodec()
  let now = Date.UTC(2026, 0, 1), counter = 0
  const relay = new FixtureTelegramRelay(authority, codec, () => now)
  relay.addInstallation('owner-a', 'ia', 'host-a')
  relay.addInstallation('owner-b', 'ib', 'host-b')
  const packet = (text: string, overrides: Record<string, unknown> = {}) => relay.capture({
    eventId: String(++counter), chatId: '101', senderId: '101', kind: 'private', topicId: null,
    canManageChat: false, text, ...overrides
  })
  const event = (text: string, overrides: Record<string, unknown> = {}) => {
    const captured = packet(text, overrides)
    assert.ok(captured)
    return captured
  }
  const receive = (text: string, overrides: Record<string, unknown> = {}) => {
    const captured = packet(text, overrides)
    return captured ? relay.receive(captured.body, captured.proof) : { kind: 'rejected' } as const
  }
  return { authority, codec, relay, event, receive, advance: (ms: number) => { now += ms } }
}

test('I-019: direct chat links exactly once, expires in 15 minutes, forwards ordinary Start', () => {
  const { relay, receive, event } = setup()
  assert.equal(receive('/start').kind, 'ignored')
  const { code, expiresAt } = relay.issuePairing('owner-a', 'ia', 'private')
  assert.equal(expiresAt, Date.UTC(2026, 0, 1) + 15 * 60_000)
  const link = event('/start ' + code)
  assert.equal(relay.receive(link.body, link.proof).kind, 'linked')
  assert.equal(relay.receive(link.body, link.proof).kind, 'duplicate')
  assert.equal(receive('/start ' + code, { chatId: '102', senderId: '102' }).kind, 'rejected')
  assert.equal(receive('/start ' + code).kind, 'rejected')
  const ordinary = event('/start welcome')
  assert.deepEqual(relay.receive(ordinary.body, ordinary.proof), {
    kind: 'forward', workspaceId: 'wa', installationId: 'ia', externalEventId: '5',
    chatId: '101', senderId: '101', topicId: null, text: '/start welcome'
  })
  assert.equal(relay.receive(ordinary.body, ordinary.proof).kind, 'duplicate')
  assert.equal(receive('/start').kind, 'forward')
  assert.equal(receive('/start nimmee_invalid').kind, 'rejected')
  assert.equal(receive('/start ' + code + '\n').kind, 'rejected')
  assert.throws(() => relay.listBindings('owner-b', 'ia'), /not_found/)
  assert.equal(relay.listBindings('owner-a', 'ia').length, 1)
})

test('I-019: group requires an authorized manager and preserves chat, topic, sender scope', () => {
  const { relay, receive } = setup()
  const one = relay.issuePairing('owner-a', 'ia', 'group')
  const group = { chatId: '-290', senderId: '101', kind: 'group', topicId: '7', canManageChat: true }
  assert.equal(receive('/start ' + one.code).kind, 'rejected')
  assert.equal(receive('/start ' + one.code, { ...group, canManageChat: false }).kind, 'rejected')
  assert.equal(receive('/start ' + one.code, group).kind, 'linked')
  assert.equal(receive('/start', { ...group, canManageChat: false }).kind, 'forward')
  assert.equal(receive('not my topic', { ...group, topicId: '8' }).kind, 'ignored')
  assert.equal(receive('not my sender', { ...group, senderId: '102' }).kind, 'ignored')
  const two = relay.issuePairing('owner-b', 'ib', 'group')
  assert.equal(receive('/start ' + two.code, group).kind, 'rejected')
  assert.throws(() => relay.unlink('owner-b', 'ib', '-290', '7'), /not_found/)
  relay.unlink('owner-a', 'ia', '-290', '7')
  assert.equal(receive('/start', group).kind, 'ignored')
  assert.equal(receive('/start ' + two.code, group).kind, 'linked')
  assert.equal(relay.listBindings('owner-b', 'ib')[0].workspaceId, 'wb')
  relay.revokeInstallation('owner-b', 'ib')
  assert.equal(receive('/start', group).kind, 'ignored')
})

test('I-019: exact expiry boundary, replacement code invalidates prior challenge, stale owner rejected', () => {
  const { relay, receive, advance, authority } = setup()
  assert.throws(() => relay.issuePairing('agent-a', 'ia', 'private'), /denied/)
  assert.throws(() => relay.issuePairing('owner-b', 'ia', 'private'), /not_found/)
  const old = relay.issuePairing('owner-a', 'ia', 'private')
  const fresh = relay.issuePairing('owner-a', 'ia', 'private')
  assert.equal(receive('/start ' + old.code).kind, 'rejected')
  advance(15 * 60_000)
  assert.equal(receive('/start ' + fresh.code).kind, 'rejected')
  const valid = relay.issuePairing('owner-a', 'ia', 'private')
  advance(15 * 60_000 - 1)
  assert.equal(receive('/start ' + valid.code).kind, 'linked')
  const next = relay.issuePairing('owner-a', 'ia', 'private')
  authority.revokeSubject('wa', 'a')
  assert.equal(receive('/start ' + next.code, { chatId: '102', senderId: '102' }).kind, 'rejected')
  assert.equal(receive('/start').kind, 'ignored')
  authority.register('owner-rejoined', { workspaceId: 'wa', subjectId: 'a', role: 'owner' })
  assert.equal(receive('/start').kind, 'ignored')
  assert.throws(() => relay.issuePairing('owner-rejoined', 'ia', 'private'), /denied/)
  relay.revokeInstallation('owner-rejoined', 'ia')
})

test('I-019: reject forged, altered, malformed, oversized and mismatched-direct updates', () => {
  const { relay, event, receive, codec } = setup()
  const { code } = relay.issuePairing('owner-a', 'ia', 'private')
  const link = event('/start ' + code)
  assert.equal(relay.receive(link.body, '0'.repeat(64)).kind, 'rejected')
  assert.equal(relay.receive(link.body.replace('"101"', '"201"'), link.proof).kind, 'rejected')
  assert.equal(receive('/start ' + code, { chatId: '202' }).kind, 'rejected')
  assert.equal(receive('/start ' + code, { workspaceId: 'wb' }).kind, 'rejected')
  const invalid = codec.encode({ malformed: true })
  assert.equal(relay.receive(invalid.body, invalid.proof).kind, 'rejected')
  const oversized = codec.encode('x'.repeat(30_000))
  assert.equal(relay.receive(oversized.body, oversized.proof).kind, 'rejected')
  assert.equal(relay.receive(link.body, link.proof).kind, 'linked')
})

test('reissued duplicate pairing value cannot reactivate a consumed code', () => {
  const authority = new FixtureAuthority()
  authority.register('owner', { workspaceId: 'w', subjectId: 'o', role: 'owner' })
  const codec = new FixtureRelayCodec()
  const relay = new FixtureTelegramRelay(authority, codec, () => 0, () => 'nimmee_' + 'x'.repeat(22))
  relay.addInstallation('owner', 'i', 'host')
  const { code } = relay.issuePairing('owner', 'i', 'private')
  const captured = relay.capture({ eventId: '1', chatId: '100', senderId: '100',
    kind: 'private', topicId: null, canManageChat: false, text: '/start ' + code })
  assert.ok(captured)
  assert.equal(relay.receive(captured.body, captured.proof).kind, 'linked')
  assert.throws(() => relay.issuePairing('owner', 'i', 'private'), /collision/)
})
