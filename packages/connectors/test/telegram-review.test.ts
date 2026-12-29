import assert from 'node:assert/strict'
import test from 'node:test'
import { FixtureAuthority } from '../src/authority.ts'
import { FixtureRelayCodec, FixtureTelegramRelay } from '../src/telegram.ts'

function setup() {
  const authority = new FixtureAuthority()
  authority.register('owner-a', { workspaceId: 'wa', subjectId: 'a', role: 'owner' })
  authority.register('owner-b', { workspaceId: 'wb', subjectId: 'b', role: 'owner' })
  const codec = new FixtureRelayCodec()
  const relay = new FixtureTelegramRelay(authority, codec, () => Date.UTC(2026, 0, 1))
  relay.addInstallation('owner-a', 'ia', 'host-one')
  relay.addInstallation('owner-a', 'ia-other', 'host-two')
  relay.addInstallation('owner-a', 'ia-same', 'host-one')
  relay.addInstallation('owner-b', 'ib', 'host-one')
  let counter = 0
  function update(text: string, topicId = '7') {
    return { eventId: String(++counter), chatId: '-290', senderId: '101', kind: 'group',
      topicId, canManageChat: true, text }
  }
  function capture(text: string, topicId = '7') {
    const input = update(text, topicId)
    const packet = 'capture' in relay && typeof relay.capture === 'function'
      ? relay.capture(input) : codec.encode(input)
    assert.ok(packet)
    return packet
  }
  const accept = (packet: { body: string; proof: string }) => relay.receive(packet.body, packet.proof)
  const pair = (owner: string, installation: string, topicId = '7') => {
    const { code } = relay.issuePairing(owner, installation, 'group')
    return accept(capture('/start ' + code, topicId))
  }
  return { relay, codec, update, capture, accept, pair }
}

test('first delivery captured while workspace A owned the topic never reaches workspace B after rebinding', () => {
  const { relay, capture, accept, pair } = setup()
  assert.equal(pair('owner-a', 'ia').kind, 'linked')
  const delayed = capture('old fixture message')
  relay.unlink('owner-a', 'ia', '-290', '7')
  assert.equal(pair('owner-b', 'ib').kind, 'linked')
  assert.equal(accept(delayed).kind, 'rejected')
  assert.equal(accept(capture('fresh')).kind, 'forward')
})

test('revoking the prior installation also fences a delayed first delivery', () => {
  const { relay, capture, accept, pair } = setup()
  assert.equal(pair('owner-a', 'ia').kind, 'linked')
  const delayed = capture('fixture message before revocation')
  relay.revokeInstallation('owner-a', 'ia')
  assert.equal(pair('owner-b', 'ib').kind, 'linked')
  assert.equal(accept(delayed).kind, 'rejected')
  const current = accept(capture('fresh'))
  assert.ok(current.kind === 'forward' && current.workspaceId === 'wb')
})

test('one workspace host owns the whole chat; other hosts fail and same-host topics remain isolated', () => {
  const { relay, capture, accept, pair } = setup()
  assert.equal(pair('owner-a', 'ia', '7').kind, 'linked')
  assert.equal(pair('owner-b', 'ib', '8').kind, 'rejected')
  assert.equal(pair('owner-a', 'ia-other', '8').kind, 'rejected')
  assert.equal(relay.listBindings('owner-b', 'ib').length, 0)
  assert.equal(relay.listBindings('owner-a', 'ia-other').length, 0)
  const priorTopic = capture('still authorized', '7')
  assert.equal(pair('owner-a', 'ia-same', '8').kind, 'linked')
  const original = accept(priorTopic)
  const other = accept(capture('other topic', '8'))
  assert.ok(original.kind === 'forward' && original.topicId === '7' && original.installationId === 'ia')
  assert.ok(other.kind === 'forward' && other.topicId === '8' && other.installationId === 'ia-same')
  assert.equal(accept(capture('unbound topic', '9')).kind, 'ignored')
  relay.unlink('owner-a', 'ia', '-290', '7')
  assert.equal(accept(capture('still connected', '8')).kind, 'forward')
  assert.equal(accept(capture('removed', '7')).kind, 'ignored')
})

test('unbound route tombstone rejects delayed pairing after an intervening link and unlink', () => {
  const { relay, capture, accept, pair } = setup()
  const pending = relay.issuePairing('owner-b', 'ib', 'group')
  const delayed = capture('/start ' + pending.code)
  assert.equal(pair('owner-a', 'ia').kind, 'linked')
  relay.unlink('owner-a', 'ia', '-290', '7')
  assert.equal(accept(delayed).kind, 'rejected')
  assert.equal(accept(capture('/start ' + pending.code)).kind, 'linked')
})

test('topic tombstones fence delayed pairing even while the chat remains owned', () => {
  const { relay, capture, accept, pair } = setup()
  assert.equal(pair('owner-a', 'ia', '7').kind, 'linked')
  const pending = relay.issuePairing('owner-a', 'ia-same', 'group')
  const delayed = capture('/start ' + pending.code, '8')
  assert.equal(pair('owner-a', 'ia', '8').kind, 'linked')
  relay.unlink('owner-a', 'ia', '-290', '8')
  assert.equal(accept(delayed).kind, 'rejected')
  assert.equal(accept(capture('/start ' + pending.code, '8')).kind, 'linked')
  assert.equal(accept(capture('other topic persists', '7')).kind, 'forward')
})

test('a signed body without a trusted intake generation cannot be forwarded', () => {
  const { codec, update, accept, pair } = setup()
  assert.equal(pair('owner-a', 'ia').kind, 'linked')
  assert.equal(accept(codec.encode(update('no intake generation'))).kind, 'rejected')
})

test('the 4096-event replay ceiling fails closed without losing earlier receipts or safety controls', () => {
  const { relay, capture, accept, pair } = setup()
  assert.equal(pair('owner-a', 'ia').kind, 'linked')
  const prior = capture('first receipt after pairing')
  assert.equal(accept(prior).kind, 'forward')
  for (let i = 2; i < 4096; i++) assert.equal(accept(capture('bounded fixture')).kind, 'forward')
  assert.equal(accept(capture('overflow')).kind, 'capacity')
  assert.equal(accept(prior).kind, 'duplicate')
  assert.throws(() => relay.issuePairing('owner-a', 'ia', 'group'), /fixture capacity/)
  relay.revokeInstallation('owner-a', 'ia')
  assert.equal(accept(capture('not admitted after revoke')).kind, 'capacity')
  assert.throws(() => relay.listBindings('owner-a', 'ia'), /not_found/)
})
