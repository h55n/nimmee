import { selectContext, type Candidate } from '../../packages/core/src/context.ts'

export const PROTOCOL = 1
export const MAX_REQUEST = 600_000
export const MAX_RESPONSE = 410_000
export const TIMEOUT_MS = 1_500

export type Failure = 'unavailable' | 'integrity' | 'unsupported' | 'timeout' | 'output-limit' | 'exit' | 'response' | 'mismatch'
export type NativeResult = { ok: true, output: Uint8Array } | { ok: false, reason: Failure }
export type NativeTransport = (request: Uint8Array) => NativeResult
export type Selection = { ids: string[], engine: 'blood' | 'typescript', reason?: Failure | 'disabled' | 'circuit-open' }

/** Shadow-only validation. An invalid input is never sent to the optional native process. */
export class CheckedSelector {
  private readonly transport: NativeTransport | undefined
  private failure: Failure | undefined

  constructor(transport?: NativeTransport) {
    this.transport = transport
  }

  select(items: readonly Candidate[], capacity: number): Selection {
    // Validate before projecting; retain the same rejection behavior as the reference.
    const expected = selectContext(items, capacity)
    if (!this.transport) return { ids: expected, engine: 'typescript', reason: 'disabled' }
    if (this.failure) return { ids: expected, engine: 'typescript', reason: 'circuit-open' }

    const request = Buffer.from(JSON.stringify({
      v: PROTOCOL, capacity,
      items: items.map(({ id, score, tokens }) => ({ id, score, tokens }))
    }), 'utf8')
    if (request.length >= MAX_REQUEST) return this.fallback(expected, 'integrity')
    let result: NativeResult
    try {
      result = this.transport(request)
    } catch {
      return this.fallback(expected, 'exit')
    }
    if (!result.ok) return this.fallback(expected, result.reason)
    if (result.output.byteLength > MAX_RESPONSE) return this.fallback(expected, 'output-limit')
    let parsed: unknown
    try {
      parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(result.output))
    } catch {
      return this.fallback(expected, 'response')
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return this.fallback(expected, 'response')
    }
    const value = parsed as Record<string, unknown>
    if (Object.keys(value).length !== 3 || value.v !== PROTOCOL || value.ok !== true ||
        !Array.isArray(value.ids) || value.ids.length > 4096 ||
        value.ids.some((id) => typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,96}$/.test(id))) {
      return this.fallback(expected, 'response')
    }
    if (value.ids.length !== expected.length || value.ids.some((id, i) => id !== expected[i])) {
      return this.fallback(expected, 'mismatch')
    }
    // Native output has no authority over which candidates are eligible. Exact order must match.
    return { ids: [...expected], engine: 'blood' }
  }

  private fallback(ids: string[], reason: Failure): Selection {
    this.failure = reason
    return { ids, engine: 'typescript', reason }
  }
}
