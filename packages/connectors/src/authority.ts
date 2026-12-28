import { identifier } from './catalog.ts'

/** Fixture identity authority, not authentication. Only the test host
 * registers and revokes sessions; callers pass an issued session reference.
 */
export type Principal = Readonly<{ workspaceId: string; subjectId: string; role: 'owner' | 'agent' }>
export type CurrentPrincipal = Principal & Readonly<{ generation: number }>
export class FixtureAuthority {
  readonly #sessions = new Map<string, CurrentPrincipal>()
  readonly #subjects = new Map<string, Map<string, CurrentPrincipal>>()
  readonly #issued = new Set<string>()
  #generation = 0

  register(sessionRef: string, principal: Principal): void {
    identifier(sessionRef); identifier(principal.workspaceId); identifier(principal.subjectId)
    if (principal.role !== 'owner' && principal.role !== 'agent') throw new Error('invalid role')
    if (this.#issued.has(sessionRef)) throw new Error('session already issued')
    let subjects = this.#subjects.get(principal.workspaceId)
    if (!subjects) {
      subjects = new Map()
      this.#subjects.set(principal.workspaceId, subjects)
    }
    let current = subjects.get(principal.subjectId)
    if (current && current.role !== principal.role) throw new Error('role conflict')
    if (!current) {
      current = Object.freeze({ workspaceId: principal.workspaceId, subjectId: principal.subjectId,
        role: principal.role, generation: ++this.#generation })
      subjects.set(principal.subjectId, current)
    }
    this.#issued.add(sessionRef)
    this.#sessions.set(sessionRef, current)
  }
  resolve(sessionRef: string): CurrentPrincipal {
    const principal = this.#sessions.get(sessionRef)
    if (!principal || !this.isCurrent(principal)) throw new Error('denied')
    return principal
  }
  requireOwner(sessionRef: string): CurrentPrincipal {
    const principal = this.resolve(sessionRef)
    if (principal.role !== 'owner') throw new Error('denied')
    return principal
  }
  isCurrent(principal: CurrentPrincipal): boolean {
    const current = this.#subjects.get(principal.workspaceId)?.get(principal.subjectId)
    return current?.generation === principal.generation && current.role === principal.role
  }
  agentGeneration(workspaceId: string, subjectId: string): number | undefined {
    const current = this.#subjects.get(workspaceId)?.get(subjectId)
    return current?.role === 'agent' ? current.generation : undefined
  }
  revokeSession(sessionRef: string): void { this.#sessions.delete(sessionRef) }
  revokeSubject(workspaceId: string, subjectId: string): void {
    this.#subjects.get(workspaceId)?.delete(subjectId)
    for (const [ref, p] of this.#sessions) {
      if (p.workspaceId === workspaceId && p.subjectId === subjectId) this.#sessions.delete(ref)
    }
  }
}
