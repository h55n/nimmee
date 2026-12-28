import { createHash } from 'node:crypto'
import { FixtureAuthority, type CurrentPrincipal } from './authority.ts'
import { boundedText, FixtureCatalog, HOSTS, identifier, record, type Host, type Manifest, type ToolDescriptor } from './catalog.ts'

type Grant = { generation: number; tools: ReadonlySet<string> }
type Receipt = Readonly<{ toolId: string; value: string; effects: number }>
type Effect = { digest: string; receipt: Receipt }
type Installation = {
  id: string; workspaceId: string; manifest: Manifest; host: Host
  grants: Map<string, Grant>; effects: Map<string, Effect>; value: string; count: number
}
export type InstallationView = Readonly<{ id: string; manifestId: string; revision: string; host: Host; fixtureOnly: true }>
function view(i: Installation): InstallationView {
  return Object.freeze({ id: i.id, manifestId: i.manifest.manifestId, revision: i.manifest.revision,
    host: i.host, fixtureOnly: true })
}

/** Implements the fixture host boundary and synthetic endpoint together.
 * It cannot reach an external provider. Do not expose it as a network service.
 */
export class ConnectorHarness {
  readonly #authority: FixtureAuthority
  readonly #catalog: FixtureCatalog
  readonly #workspaces = new Map<string, Map<string, Installation>>()
  readonly #used = new Map<string, Set<string>>()
  constructor(authority: FixtureAuthority, catalog: FixtureCatalog) {
    this.#authority = authority
    this.#catalog = catalog
  }

  install(sessionRef: string, input: unknown): InstallationView {
    const p = this.#authority.requireOwner(sessionRef)
    const request = record(input, ['installationId', 'manifestId', 'revision', 'host'])
    const id = identifier(request.installationId)
    const manifest = this.#catalog.get(identifier(request.manifestId))
    const host = request.host as Host
    if (!manifest || request.revision !== manifest.revision || !HOSTS.includes(host) ||
        !manifest.hosts.includes(host)) throw new Error('incompatible fixture')
    let installations = this.#workspaces.get(p.workspaceId)
    let used = this.#used.get(p.workspaceId)
    if (!installations || !used) {
      installations = new Map()
      used = new Set()
      this.#workspaces.set(p.workspaceId, installations)
      this.#used.set(p.workspaceId, used)
    }
    if (used.has(id)) throw new Error('installation ID already used')
    // Listing may include a synthetic skill or agent, but it never supplies executable code.
    if (manifest.tools.some(t => t.id !== 'fixture-read' && t.id !== 'fixture-write' ||
        (t.id === 'fixture-read' ? t.access !== 'read' : t.access !== 'write'))) {
      throw new Error('unsupported fixture tool')
    }
    const i: Installation = {
      id, workspaceId: p.workspaceId, manifest, host, grants: new Map(), effects: new Map(), value: 'empty', count: 0
    }
    used.add(id)
    installations.set(id, i)
    return view(i)
  }

  #find(p: CurrentPrincipal, installationId: string): Installation {
    const i = this.#workspaces.get(p.workspaceId)?.get(identifier(installationId))
    if (!i) throw new Error('not_found')
    return i
  }
  listInstallations(sessionRef: string): readonly InstallationView[] {
    const p = this.#authority.resolve(sessionRef)
    const all = this.#workspaces.get(p.workspaceId)?.values() ?? []
    return Object.freeze([...all].filter(i => p.role === 'owner' || this.#allowed(p, i).length > 0).map(view))
  }
  #allowed(p: CurrentPrincipal, i: Installation): readonly ToolDescriptor[] {
    if (p.role === 'owner') return i.manifest.tools
    const grant = i.grants.get(p.subjectId)
    if (!grant || grant.generation !== p.generation) return []
    return i.manifest.tools.filter(tool => grant.tools.has(tool.id))
  }

  listTools(sessionRef: string, installationId: string): readonly ToolDescriptor[] {
    const p = this.#authority.resolve(sessionRef)
    const i = this.#find(p, installationId)
    const tools = this.#allowed(p, i)
    if (p.role === 'agent' && tools.length === 0) throw new Error('not_found')
    return Object.freeze([...tools])
  }

  setGrant(ownerSession: string, installationId: string, agentId: string, toolIds: readonly string[]): void {
    const owner = this.#authority.requireOwner(ownerSession)
    const i = this.#find(owner, installationId)
    const generation = this.#authority.agentGeneration(owner.workspaceId, identifier(agentId))
    if (generation === undefined) throw new Error('not_found')
    if (!Array.isArray(toolIds) || toolIds.length > i.manifest.tools.length ||
        new Set(toolIds).size !== toolIds.length ||
        toolIds.some(id => !i.manifest.tools.some(t => t.id === id))) throw new Error('invalid grant')
    if (!toolIds.length) i.grants.delete(agentId)
    else i.grants.set(agentId, { generation, tools: new Set(toolIds) })
  }
  revokeGrant(ownerSession: string, installationId: string, agentId: string): void {
    const owner = this.#authority.requireOwner(ownerSession)
    this.#find(owner, installationId).grants.delete(identifier(agentId))
  }
  remove(ownerSession: string, installationId: string): void {
    const owner = this.#authority.requireOwner(ownerSession)
    this.#find(owner, installationId)
    this.#workspaces.get(owner.workspaceId)!.delete(installationId)
  }

  /** Synchronous fake effects are atomic within this fixture host. Receipts
   * survive transport retries while the fixture lives, not process death.
   * No approval or durable idempotency is implied for any real provider.
   */
  invoke(agentSession: string, installationId: string, toolId: string, input: unknown): Receipt {
    const p = this.#authority.resolve(agentSession)
    if (p.role !== 'agent') throw new Error('denied')
    const i = this.#find(p, installationId)
    const allowed = this.#allowed(p, i)
    if (!allowed.length) throw new Error('not_found')
    if (!allowed.some(tool => tool.id === toolId)) throw new Error('denied')
    if (toolId === 'fixture-read') {
      record(input, [])
      return Object.freeze({ toolId, value: i.value, effects: i.count })
    }
    if (toolId !== 'fixture-write') throw new Error('unsupported fixture tool')
    const request = record(input, ['effectId', 'value'])
    const effectId = identifier(request.effectId)
    const value = boundedText(request.value, 2048)
    // Scope receipt identity by current actor and exact intent; deny cross-actor lookup.
    const digest = createHash('sha256').update(JSON.stringify([p.subjectId, p.generation, toolId, value])).digest('hex')
    const previous = i.effects.get(effectId)
    if (previous) {
      if (previous.digest !== digest) throw new Error('key_reused')
      return previous.receipt
    }
    if (i.effects.size >= 4096) throw new Error('fixture capacity')
    i.value = value
    const receipt = Object.freeze({ toolId, value, effects: ++i.count })
    i.effects.set(effectId, { digest, receipt })
    return receipt
  }
}
