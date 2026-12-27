import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import type { DatabaseSync, SQLOutputValue } from 'node:sqlite'

type RouteState = 'active' | 'disabled' | 'membership-revoked'

export interface Binding {
  readonly routeId: string
  readonly workspaceId: string
  readonly installationId: string
  readonly memberId: string
  readonly routineId: string
  readonly topic: string
  readonly senderRef: string
  readonly state: RouteState
  readonly keyRef: string
  readonly secretRevision: number
}

export interface SignedEvent {
  readonly routeId: string
  readonly secretRevision: number
  readonly sentAtMs: number
  readonly tag: string
  readonly body: Uint8Array
}

export interface PendingEvent {
  readonly workspaceId: string
  readonly installationId: string
  readonly externalEventId: string
  readonly routeId: string
  readonly memberId: string
  readonly routineId: string
  readonly senderRef: string
  readonly topic: string
  readonly bindingRevision: number
  readonly receivedAt: string
  readonly bodyDigest: string
}

type Admission =
  | { readonly status: 'accepted' | 'duplicate' }
  | { readonly status: 'rejected' | 'conflict' | 'rate-limited' | 'at-capacity' | 'unavailable' }

type BindingChange =
  | { readonly status: 'updated'; readonly revision: number }
  | { readonly status: 'rejected' | 'stale' | 'conflict' | 'unavailable' }

interface IngressOptions {
  readonly resolveKey: (keyRef: string, secretRevision: number) => Uint8Array | undefined
  readonly now?: () => number
}

type StoredBinding = Binding & { readonly revision: number }
type Row = Record<string, SQLOutputValue>
type Body = { readonly externalEventId: string; readonly senderRef: string; readonly topic: string }

const TOKEN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,95}(?![\s\S])/
const TAG = /^[a-f0-9]{64}(?![\s\S])/
const MAX_BODY_BYTES = 4096
const MAX_CLOCK_MS = 253402300799999
const MAX_PAST_MS = 300_000
const MAX_FUTURE_MS = 30_000
const RATE_WINDOW_MS = 60_000
const RATE_LIMIT = 60
const INSTALLATION_CAPACITY = 4096

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS routine_ingress_binding (
    route_id TEXT PRIMARY KEY NOT NULL,
    workspace_id TEXT NOT NULL,
    installation_id TEXT NOT NULL,
    member_id TEXT NOT NULL,
    routine_id TEXT NOT NULL,
    topic TEXT NOT NULL,
    sender_ref TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('active', 'disabled', 'membership-revoked')),
    key_ref TEXT NOT NULL,
    secret_revision INTEGER NOT NULL CHECK (secret_revision > 0),
    revision INTEGER NOT NULL CHECK (revision > 0),
    UNIQUE (workspace_id, installation_id),
    UNIQUE (workspace_id, installation_id, route_id)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS routine_ingress_inbox (
    workspace_id TEXT NOT NULL,
    installation_id TEXT NOT NULL,
    external_event_id TEXT NOT NULL,
    route_id TEXT NOT NULL,
    member_id TEXT NOT NULL,
    routine_id TEXT NOT NULL,
    sender_ref TEXT NOT NULL,
    topic TEXT NOT NULL,
    binding_revision INTEGER NOT NULL,
    received_at_ms INTEGER NOT NULL,
    body_digest TEXT NOT NULL,
    PRIMARY KEY (workspace_id, installation_id, external_event_id),
    FOREIGN KEY (workspace_id, installation_id, route_id)
      REFERENCES routine_ingress_binding (workspace_id, installation_id, route_id)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS routine_ingress_rate_idx
    ON routine_ingress_inbox (workspace_id, installation_id, received_at_ms);
  CREATE TABLE IF NOT EXISTS routine_ingress_pending (
    position INTEGER PRIMARY KEY,
    workspace_id TEXT NOT NULL,
    installation_id TEXT NOT NULL,
    external_event_id TEXT NOT NULL,
    UNIQUE (workspace_id, installation_id, external_event_id),
    FOREIGN KEY (workspace_id, installation_id, external_event_id)
      REFERENCES routine_ingress_inbox (workspace_id, installation_id, external_event_id)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS routine_ingress_pending_scope_idx
    ON routine_ingress_pending (workspace_id, position);
`

const token = (value: unknown): value is string => typeof value === 'string' && TOKEN.test(value)
const positive = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0
const instant = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= MAX_CLOCK_MS
const routeState = (value: unknown): value is RouteState =>
  value === 'active' || value === 'disabled' || value === 'membership-revoked'

function validBinding(value: Binding): boolean {
  return Boolean(value && token(value.routeId) && token(value.workspaceId) &&
    token(value.installationId) && token(value.memberId) && token(value.routineId) &&
    token(value.topic) && token(value.senderRef) && routeState(value.state) &&
    token(value.keyRef) && positive(value.secretRevision))
}

function storedBinding(row: Row | undefined): StoredBinding | undefined {
  if (!row) return undefined
  const { routeId, workspaceId, installationId, memberId, routineId, topic, senderRef,
    state, keyRef, secretRevision, revision } = row
  if (!(token(routeId) && token(workspaceId) && token(installationId) && token(memberId) &&
    token(routineId) && token(topic) && token(senderRef) && routeState(state) && token(keyRef) &&
    positive(secretRevision) && positive(revision))) throw Error('Invalid stored routine binding')
  return { routeId, workspaceId, installationId, memberId, routineId, topic, senderRef,
    state, keyRef, secretRevision, revision }
}

function decodeBody(bytes: Buffer): Body | undefined {
  try {
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
    const parsed: unknown = JSON.parse(text)
    if (!(parsed && typeof parsed === 'object' && !Array.isArray(parsed))) return
    if (!('externalEventId' in parsed && 'senderRef' in parsed && 'topic' in parsed)) return
    const { externalEventId, senderRef, topic } = parsed
    if (!(token(externalEventId) && token(senderRef) && token(topic))) return
    const body = { externalEventId, senderRef, topic }
    if (JSON.stringify(body) === text) return body
  } catch {
    return undefined
  }
}

function verify(key: Uint8Array, request: SignedEvent, body: Buffer): boolean {
  const header = ['nimmee-routine-event-v1', request.routeId, request.secretRevision,
    request.sentAtMs, ''].join('\n')
  const mac = createHmac('sha256', key).update(header, 'ascii').update(body).digest()
  return timingSafeEqual(mac, Buffer.from(request.tag, 'hex'))
}

function write<T>(db: DatabaseSync, operation: () => T): T {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = operation()
    db.exec('COMMIT')
    return result
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK')
    throw error
  }
}

function pending(row: Row): PendingEvent {
  const { workspaceId, installationId, externalEventId, routeId, memberId, routineId,
    senderRef, topic, bindingRevision, receivedAtMs, bodyDigest } = row
  if (!(token(workspaceId) && token(installationId) && token(externalEventId) &&
    token(routeId) && token(memberId) && token(routineId) && token(senderRef) &&
    token(topic) && positive(bindingRevision) && instant(receivedAtMs) &&
    typeof bodyDigest === 'string' && TAG.test(bodyDigest))) throw Error('Invalid stored routine event')
  return { workspaceId, installationId, externalEventId, routeId, memberId, routineId,
    senderRef, topic, bindingRevision, receivedAt: new Date(receivedAtMs).toISOString(), bodyDigest }
}

export function createRoutineIngress(db: DatabaseSync, options: IngressOptions) {
  const now = options.now ?? Date.now
  db.exec('PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL')
  write(db, () => db.exec(SCHEMA))

  const findBinding = db.prepare(`
    SELECT route_id routeId, workspace_id workspaceId, installation_id installationId,
      member_id memberId, routine_id routineId, topic, sender_ref senderRef,
      state, key_ref keyRef, secret_revision secretRevision, revision
    FROM routine_ingress_binding WHERE route_id = ?`)
  const findInstallation = db.prepare(`
    SELECT route_id FROM routine_ingress_binding WHERE workspace_id = ? AND installation_id = ?`)
  const insertBinding = db.prepare(`
    INSERT INTO routine_ingress_binding (route_id, workspace_id, installation_id, member_id,
      routine_id, topic, sender_ref, state, key_ref, secret_revision, revision)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`)
  const updateBinding = db.prepare(`
    UPDATE routine_ingress_binding SET member_id = ?, routine_id = ?, topic = ?, sender_ref = ?,
      state = ?, key_ref = ?, secret_revision = ?, revision = revision + 1
    WHERE route_id = ? AND revision = ?`)

  const findEvent = db.prepare(`
    SELECT route_id routeId, member_id memberId, routine_id routineId, body_digest bodyDigest
    FROM routine_ingress_inbox WHERE workspace_id = ? AND installation_id = ? AND external_event_id = ?`)
  const rateCount = db.prepare(`
    SELECT count(*) n FROM routine_ingress_inbox
    WHERE workspace_id = ? AND installation_id = ? AND received_at_ms > ?`)
  const pendingCount = db.prepare(`
    SELECT count(*) n FROM routine_ingress_pending WHERE workspace_id = ? AND installation_id = ?`)
  const insertInbox = db.prepare(`
    INSERT INTO routine_ingress_inbox (workspace_id, installation_id, external_event_id, route_id,
      member_id, routine_id, sender_ref, topic, binding_revision, received_at_ms, body_digest)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
  const insertPending = db.prepare(`
    INSERT INTO routine_ingress_pending (workspace_id, installation_id, external_event_id)
    VALUES (?, ?, ?)`)
  const readPending = db.prepare(`
    SELECT i.workspace_id workspaceId, i.installation_id installationId, i.external_event_id externalEventId,
      i.route_id routeId, i.member_id memberId, i.routine_id routineId, i.sender_ref senderRef,
      i.topic, i.binding_revision bindingRevision, i.received_at_ms receivedAtMs, i.body_digest bodyDigest
    FROM routine_ingress_pending p JOIN routine_ingress_inbox i
      USING (workspace_id, installation_id, external_event_id)
    WHERE p.workspace_id = ? ORDER BY p.position LIMIT ?`)

  function replaceBinding(binding: Binding, expectedRevision: number | null): BindingChange {
    if (!validBinding(binding) || (expectedRevision !== null && !positive(expectedRevision))) {
      return { status: 'rejected' }
    }
    try {
      return write(db, () => {
        const current = storedBinding(findBinding.get(binding.routeId))
        if (current) {
          if (current.workspaceId !== binding.workspaceId || current.installationId !== binding.installationId) {
            return { status: 'conflict' }
          }
          if (expectedRevision !== current.revision) return { status: 'stale' }
          if (current.revision === Number.MAX_SAFE_INTEGER || binding.secretRevision < current.secretRevision ||
            (binding.secretRevision === current.secretRevision && binding.keyRef !== current.keyRef)) {
            return { status: 'rejected' }
          }
          const update = updateBinding.run(binding.memberId, binding.routineId, binding.topic,
            binding.senderRef, binding.state, binding.keyRef, binding.secretRevision, binding.routeId, current.revision)
          if (update.changes !== 1) throw Error('Routine binding write lost')
          return { status: 'updated', revision: current.revision + 1 }
        }
        if (expectedRevision !== null) return { status: 'stale' }
        if (findInstallation.get(binding.workspaceId, binding.installationId)) return { status: 'conflict' }
        insertBinding.run(binding.routeId, binding.workspaceId, binding.installationId, binding.memberId,
          binding.routineId, binding.topic, binding.senderRef, binding.state, binding.keyRef, binding.secretRevision)
        return { status: 'updated', revision: 1 }
      })
    } catch {
      return { status: 'unavailable' }
    }
  }

  function admit(input: SignedEvent): Admission {
    if (!(input && token(input.routeId) && positive(input.secretRevision) && instant(input.sentAtMs) &&
      typeof input.tag === 'string' && TAG.test(input.tag) && input.body instanceof Uint8Array &&
      input.body.byteLength > 0 && input.body.byteLength <= MAX_BODY_BYTES)) {
      return { status: 'rejected' }
    }
    const request = { routeId: input.routeId, secretRevision: input.secretRevision,
      sentAtMs: input.sentAtMs, tag: input.tag, body: Buffer.from(input.body) }
    try {
      return write(db, () => {
        const clock = now()
        if (!instant(clock) || clock - request.sentAtMs > MAX_PAST_MS ||
          request.sentAtMs - clock > MAX_FUTURE_MS) return { status: 'rejected' }
        const binding = storedBinding(findBinding.get(request.routeId))
        if (binding?.state !== 'active' || binding.secretRevision !== request.secretRevision) {
          return { status: 'rejected' }
        }
        const key = options.resolveKey(binding.keyRef, binding.secretRevision)
        if (!(key instanceof Uint8Array && key.byteLength >= 32 && key.byteLength <= 64) ||
          !verify(key, request, request.body)) return { status: 'rejected' }
        const event = decodeBody(request.body)
        if (!event || event.topic !== binding.topic || event.senderRef !== binding.senderRef) {
          return { status: 'rejected' }
        }

        const { workspaceId, installationId, routeId, memberId, routineId } = binding
        const bodyDigest = createHash('sha256').update(request.body).digest('hex')
        const previous = findEvent.get(workspaceId, installationId, event.externalEventId)
        if (previous) {
          return previous.bodyDigest === bodyDigest && previous.routeId === routeId &&
            previous.memberId === memberId && previous.routineId === routineId ?
            { status: 'duplicate' } : { status: 'conflict' }
        }
        const rate = rateCount.get(workspaceId, installationId, clock - RATE_WINDOW_MS)?.n
        const capacity = pendingCount.get(workspaceId, installationId)?.n
        if (typeof rate !== 'number' || typeof capacity !== 'number') throw Error('Invalid ingress count')
        if (rate >= RATE_LIMIT) return { status: 'rate-limited' }
        if (capacity >= INSTALLATION_CAPACITY) return { status: 'at-capacity' }

        insertInbox.run(workspaceId, installationId, event.externalEventId, routeId, memberId, routineId,
          event.senderRef, event.topic, binding.revision, clock, bodyDigest)
        insertPending.run(workspaceId, installationId, event.externalEventId)
        return { status: 'accepted' }
      })
    } catch {
      return { status: 'unavailable' }
    }
  }

  function listPending(workspaceId: string, limit = 100): readonly PendingEvent[] {
    if (!token(workspaceId) || !positive(limit) || limit > 100) throw Error('Invalid pending event scope')
    return readPending.all(workspaceId, limit).map(pending)
  }

  return { replaceBinding, admit, listPending }
}
