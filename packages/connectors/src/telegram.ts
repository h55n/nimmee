import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { FixtureAuthority, type CurrentPrincipal } from './authority.ts'
import { identifier, record } from './catalog.ts'

const TTL_MS = 15 * 60 * 1000
const CAPACITY = 4096
const CODE = /^nimmee_[a-zA-Z0-9_-]{22}$/
const EXTERNAL_ID = /^-?[1-9][0-9]{0,18}(?![\s\S])/
const EVENT_ID = /^(0|[1-9][0-9]{0,18})(?![\s\S])/
type ChatKind = 'private' | 'group'
type Incoming = Readonly<{
  eventId: string; chatId: string; senderId: string; kind: ChatKind
  topicId: string | null; canManageChat: boolean; text: string
}>
type Installation = Readonly<{ id: string; owner: CurrentPrincipal; hostId: string }>
type Binding = Readonly<{
  installationId: string; workspaceId: string; chatId: string; senderId: string
  kind: ChatKind; topicId: string | null
}>
type Pairing = Readonly<{ installationId: string; issuerSession: string; kind: ChatKind; expiresAt: number }>
type TopicState = { generation: number; binding: Binding | null }
type ChatOwner = Readonly<{ workspaceId: string; hostId: string; kind: ChatKind }>
type ChatState = { generation: number; owner: ChatOwner | null; active: number; topics: Map<string | null, TopicState> }
type Captured = Readonly<{ update: Incoming; chatGeneration: number; topicGeneration: number }>
type Packet = Readonly<{ body: string; proof: string }>

export type IngressResult =
  | Readonly<{ kind: 'linked' | 'rejected' | 'ignored' | 'duplicate' | 'capacity' }>
  | Readonly<{ kind: 'forward'; installationId: string; workspaceId: string; externalEventId: string
      chatId: string; topicId: string | null; senderId: string; text: string }>

function digest(code: string): string { return createHash('sha256').update(code).digest('hex') }
function externalId(value: unknown): string {
  if (typeof value !== 'string' || !EXTERNAL_ID.test(value)) throw new Error('invalid external ID')
  return value
}
function parseIncoming(input: unknown): Incoming {
  const v = record(input, ['eventId', 'chatId', 'senderId', 'kind', 'topicId', 'canManageChat', 'text'])
  if (typeof v.eventId !== 'string' || !EVENT_ID.test(v.eventId) ||
      (v.kind !== 'private' && v.kind !== 'group') || typeof v.canManageChat !== 'boolean' ||
      typeof v.text !== 'string' || v.text.length > 4096 || v.text.includes('\0')) throw new Error('invalid update')
  const chatId = externalId(v.chatId)
  const senderId = externalId(v.senderId)
  const topicId = v.topicId === null ? null : externalId(v.topicId)
  if (senderId.startsWith('-') || topicId?.startsWith('-') ||
      (v.kind === 'private' && (chatId !== senderId || topicId !== null)) ||
      (v.kind === 'group' && !chatId.startsWith('-'))) throw new Error('incompatible chat')
  return { eventId: v.eventId, chatId, senderId, kind: v.kind, topicId, canManageChat: v.canManageChat, text: v.text }
}

function generation(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || value > CAPACITY * 2) {
    throw new Error('invalid intake generation')
  }
  return value
}

function parseCaptured(input: unknown): Captured {
  const value = record(input, ['update', 'chatGeneration', 'topicGeneration'])
  return { update: parseIncoming(value.update), chatGeneration: generation(value.chatGeneration),
    topicGeneration: generation(value.topicGeneration) }
}

/** A private, synthetic relay proof. It does not implement Telegram webhook
 * authentication and never contains a shared Telegram bot credential.
 */
export class FixtureRelayCodec {
  readonly #key = randomBytes(32)
  encode(input: unknown): Packet {
    const body = JSON.stringify(input)
    if (typeof body !== 'string') throw new Error('invalid body')
    return { body, proof: createHmac('sha256', this.#key).update(body).digest('hex') }
  }
  verify(body: string, proof: string): boolean {
    if (proof.length !== 64 || !/^[0-9a-f]{64}$/.test(proof)) return false
    return timingSafeEqual(Buffer.from(proof, 'hex'), createHmac('sha256', this.#key).update(body).digest())
  }
}

/** In-process managed-relay conformance. The host owns codec, identity and
 * installation routes. External inputs are messages, not workspace grants.
 * Production must replace this in-memory state with the authority/inbox contract.
 */
export class FixtureTelegramRelay {
  readonly #authority: FixtureAuthority
  readonly #encode: (body: unknown) => Packet
  readonly #verify: (body: string, proof: string) => boolean
  readonly #clock: () => number
  readonly #newCode: () => string
  readonly #installations = new Map<string, Installation>()
  readonly #retired = new Set<string>()
  readonly #pairings = new Map<string, Pairing>()
  readonly #usedCodes = new Set<string>()
  readonly #pending = new Map<string, string>()
  readonly #chats = new Map<string, ChatState>()
  readonly #seen = new Set<string>()
  #lastNow = -1

  constructor(authority: FixtureAuthority, codec: FixtureRelayCodec, now = Date.now,
    randomCode = () => 'nimmee_' + randomBytes(16).toString('base64url')) {
    this.#authority = authority
    this.#encode = codec.encode.bind(codec)
    this.#verify = codec.verify.bind(codec)
    this.#clock = now
    this.#newCode = randomCode
  }
  #now(): number {
    const now = this.#clock()
    if (!Number.isSafeInteger(now) || now < 0 || now < this.#lastNow || now > Number.MAX_SAFE_INTEGER - TTL_MS) {
      throw new Error('invalid authority clock')
    }
    this.#lastNow = now
    return now
  }
  addInstallation(ownerSession: string, installationId: string, hostId: string): void {
    const owner = this.#authority.requireOwner(ownerSession)
    const id = identifier(installationId)
    const trustedHost = identifier(hostId)
    if (this.#installations.has(id) || this.#retired.has(id)) throw new Error('installation ID already used')
    if (this.#installations.size + this.#retired.size >= CAPACITY) throw new Error('fixture capacity')
    this.#installations.set(id, Object.freeze({ owner, id, hostId: trustedHost }))
  }
  #owned(ownerSession: string, installationId: string): Installation {
    const owner = this.#authority.requireOwner(ownerSession)
    const installation = this.#installations.get(identifier(installationId))
    if (!installation || owner.workspaceId !== installation.owner.workspaceId) throw new Error('not_found')
    return installation
  }
  #clearPending(installationId: string): void {
    const previous = this.#pending.get(installationId)
    if (previous) this.#pairings.delete(previous)
    this.#pending.delete(installationId)
  }
  issuePairing(ownerSession: string, installationId: string, kind: ChatKind): Readonly<{ code: string; expiresAt: number }> {
    const installation = this.#owned(ownerSession, installationId)
    if (kind !== 'private' && kind !== 'group') throw new Error('invalid chat kind')
    if (!this.#authority.isCurrent(installation.owner)) throw new Error('denied')
    if (this.#seen.size >= CAPACITY || this.#usedCodes.size >= CAPACITY) throw new Error('fixture capacity')
    const expiresAt = this.#now() + TTL_MS
    const code = this.#newCode()
    if (code.length !== 29 || !CODE.test(code)) throw new Error('invalid generated code')
    const key = digest(code)
    if (this.#usedCodes.has(key)) throw new Error('pairing code collision')
    this.#usedCodes.add(key)
    this.#clearPending(installationId)
    this.#pairings.set(key, Object.freeze({ installationId: installation.id, issuerSession: ownerSession, kind, expiresAt }))
    this.#pending.set(installation.id, key)
    return Object.freeze({ code, expiresAt })
  }
  listBindings(ownerSession: string, installationId: string): readonly Binding[] {
    this.#owned(ownerSession, installationId)
    const matches: Binding[] = []
    for (const chat of this.#chats.values()) {
      for (const slot of chat.topics.values()) {
        if (slot.binding?.installationId === installationId) matches.push(slot.binding)
      }
    }
    return Object.freeze(matches)
  }
  #release(chat: ChatState, topic: TopicState): void {
    topic.binding = null
    topic.generation++
    chat.active--
    if (chat.active === 0) {
      chat.owner = null
      chat.generation++
    }
  }
  unlink(ownerSession: string, installationId: string, chatId: string, topicId: string | null): void {
    this.#owned(ownerSession, installationId)
    const chat = this.#chats.get(externalId(chatId))
    const topic = chat?.topics.get(topicId === null ? null : externalId(topicId))
    if (!chat || topic?.binding?.installationId !== installationId) throw new Error('not_found')
    this.#release(chat, topic)
    this.#clearPending(installationId)
  }
  revokeInstallation(ownerSession: string, installationId: string): void {
    this.#owned(ownerSession, installationId)
    this.#clearPending(installationId)
    for (const chat of this.#chats.values()) {
      for (const topic of chat.topics.values()) {
        if (topic.binding?.installationId === installationId) this.#release(chat, topic)
      }
    }
    this.#installations.delete(installationId)
    this.#retired.add(installationId)
  }
  capture(input: unknown): Packet | undefined {
    try {
      const update = parseIncoming(input)
      const chat = this.#chats.get(update.chatId)
      return this.#encode({ update, chatGeneration: chat?.generation ?? 0,
        topicGeneration: chat?.topics.get(update.topicId)?.generation ?? 0 })
    } catch { return undefined }
  }
  #link(update: Incoming, payload: string, now: number, chat: ChatState | undefined): IngressResult {
    if (payload.length !== 29 || !CODE.test(payload)) return { kind: 'rejected' }
    const pairing = this.#pairings.get(digest(payload))
    if (!pairing || now >= pairing.expiresAt) {
      if (pairing) this.#clearPending(pairing.installationId)
      return { kind: 'rejected' }
    }
    const installation = this.#installations.get(pairing.installationId)
    let issuer: CurrentPrincipal
    try { issuer = this.#authority.requireOwner(pairing.issuerSession) } catch { return { kind: 'rejected' } }
    if (!installation || !this.#authority.isCurrent(installation.owner) ||
        installation.owner.workspaceId !== issuer.workspaceId || pairing.kind !== update.kind ||
        (update.kind === 'group' && !update.canManageChat)) return { kind: 'rejected' }

    const owner = chat?.owner
    if (owner && (owner.workspaceId !== issuer.workspaceId || owner.hostId !== installation.hostId ||
      owner.kind !== update.kind)) return { kind: 'rejected' }
    const previous = chat?.topics.get(update.topicId)
    if (previous?.binding) return { kind: 'rejected' }

    const route = chat ?? { generation: 0, owner: null, active: 0, topics: new Map<string | null, TopicState>() }
    if (!route.owner) {
      route.owner = { workspaceId: issuer.workspaceId, hostId: installation.hostId, kind: update.kind }
      route.generation++
    }
    route.topics.set(update.topicId, { generation: (previous?.generation ?? 0) + 1, binding: Object.freeze({
      installationId: installation.id, workspaceId: issuer.workspaceId, chatId: update.chatId,
      senderId: update.senderId, kind: update.kind, topicId: update.topicId,
    }) })
    route.active++
    this.#chats.set(update.chatId, route)
    this.#clearPending(pairing.installationId)
    return { kind: 'linked' }
  }
  receive(body: string, proof: string): IngressResult {
    if (typeof body !== 'string' || Buffer.byteLength(body) > 24_576 || typeof proof !== 'string' ||
        !this.#verify(body, proof)) return { kind: 'rejected' }
    let captured: Captured
    let now: number
    try { captured = parseCaptured(JSON.parse(body)); now = this.#now() } catch { return { kind: 'rejected' } }
    const { update, chatGeneration, topicGeneration } = captured
    if (this.#seen.has(update.eventId)) return { kind: 'duplicate' }
    const chat = this.#chats.get(update.chatId)
    const topic = chat?.topics.get(update.topicId)
    if (chatGeneration !== (chat?.generation ?? 0) || topicGeneration !== (topic?.generation ?? 0)) {
      return { kind: 'rejected' }
    }
    if (this.#seen.size >= CAPACITY) return { kind: 'capacity' }
    this.#seen.add(update.eventId)
    const start = /^\/start(?:@nimmee_fixture_bot)?(?:[ \t]+([\s\S]*))?$/.exec(update.text)
    const payload = start?.[1]
    if (payload?.startsWith('nimmee_')) return this.#link(update, payload, now, chat)
    const binding = topic?.binding
    const installation = binding && this.#installations.get(binding.installationId)
    if (!binding || !installation || !this.#authority.isCurrent(installation.owner) ||
        chat?.owner?.hostId !== installation.hostId || chat.owner.workspaceId !== binding.workspaceId ||
        binding.kind !== update.kind || binding.senderId !== update.senderId) return { kind: 'ignored' }
    return { kind: 'forward', installationId: binding.installationId, workspaceId: binding.workspaceId,
      externalEventId: update.eventId, chatId: update.chatId, topicId: update.topicId,
      senderId: update.senderId, text: update.text }
  }
}
