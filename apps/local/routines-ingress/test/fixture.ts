import { createHmac } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import type { Binding, SignedEvent } from '../ingress.ts'
import { createRoutineIngress } from '../ingress.ts'

export const AT = Date.UTC(2026, 11, 27, 8, 0)
export const binding: Binding = {
  routeId: 'route-a', workspaceId: 'alpha', installationId: 'install-a',
  memberId: 'member-a', routineId: 'routine-a', topic: 'arrived', senderRef: 'sender-a',
  state: 'active', keyRef: 'test-ref', secretRevision: 1,
}

export function secret(revision: number): Uint8Array {
  return Buffer.alloc(32, revision)
}

export function sign(
  id = 'event-1',
  changes: Partial<Pick<SignedEvent, 'routeId' | 'sentAtMs' | 'secretRevision' | 'body'>> = {},
): SignedEvent {
  const { routeId = binding.routeId, sentAtMs = AT, secretRevision = 1,
    body = Buffer.from(JSON.stringify({ externalEventId: id, senderRef: binding.senderRef, topic: binding.topic })) } = changes
  const tag = createHmac('sha256', secret(secretRevision))
    .update(`nimmee-routine-event-v1\n${routeId}\n${secretRevision}\n${sentAtMs}\n`, 'ascii')
    .update(body).digest('hex')
  return { routeId, sentAtMs, secretRevision, body, tag }
}

export function open(path: string, now = () => AT) {
  const db = new DatabaseSync(path)
  const ingress = createRoutineIngress(db, { resolveKey: (_, revision) => secret(revision), now })
  return { db, ingress }
}
