/** Offline inventory and manifest conformance. A catalog entry never grants access. */
export const HOSTS = ['local', 'cloud', 'self-hosted'] as const
export const KINDS = ['app', 'skill', 'agent'] as const
export const ACCESS = ['read', 'write'] as const
export type Host = typeof HOSTS[number]
export type Kind = typeof KINDS[number]
export type Access = typeof ACCESS[number]

export type InventoryEntry = Readonly<{ testId: string; manifestId: string; name: string }>
export type ToolDescriptor = Readonly<{ id: string; access: Access }>
export type Manifest = Readonly<InventoryEntry & {
  schemaVersion: 1; revision: string; kind: Kind; category: string; author: string
  setup: string; terms: string; hosts: readonly Host[]; tools: readonly ToolDescriptor[]
  fixtureOnly: true
}>
export type CatalogFilter = Readonly<{
  query?: string; kind?: Kind; category?: string; author?: string; capability?: Access; host?: Host
}>

const ID = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,95}$/
const MANIFEST_ID = /^[a-z0-9][a-z0-9-]{0,95}$/
const TEST_ID = /^I-002-\d{3}$/

export function record(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(value))) {
    throw new Error('invalid record')
  }
  if (Object.keys(value).length !== keys.length || keys.some(k => !Object.hasOwn(value, k))) {
    throw new Error('invalid record fields')
  }
  return value as Record<string, unknown>
}
export function boundedText(value: unknown, max: number): string {
  if (typeof value !== 'string' || value.length < 1 || value.length > max ||
      value !== value.trim() || /[\x00-\x1f\x7f]/.test(value)) {
    throw new Error('invalid text')
  }
  return value
}
export function identifier(value: unknown): string {
  const id = boundedText(value, 96)
  if (!ID.test(id)) throw new Error('invalid identifier')
  return id
}
function oneOf<T extends string>(value: unknown, options: readonly T[]): T {
  if (typeof value !== 'string' || !options.includes(value as T)) throw new Error('invalid option')
  return value as T
}

export function parseInventory(markdown: string, expectedCount = 269): readonly InventoryEntry[] {
  if (typeof markdown !== 'string' || markdown.length > 200_000 ||
      !Number.isSafeInteger(expectedCount) || expectedCount < 1 || expectedCount > 999) {
    throw new Error('invalid inventory')
  }
  const entries = markdown.split(/\r?\n/).filter(line => /^\|\s*I-002-/.test(line)).map((line, i) => {
    const match = /^\| (I-002-\d{3}) \| `([a-z0-9][a-z0-9-]{0,95})` \| ([^|]+) \|$/.exec(line)
    if (!match || match[1] !== 'I-002-' + String(i + 1).padStart(3, '0')) {
      throw new Error('invalid or reordered inventory ID')
    }
    return Object.freeze({ testId: match[1], manifestId: match[2], name: boundedText(match[3], 128) })
  })
  if (entries.length !== expectedCount || new Set(entries.map(entry => entry.manifestId)).size !== entries.length) {
    throw new Error('inventory missing or duplicate entries')
  }
  return Object.freeze(entries)
}

/** Accept only reviewable synthetic manifests. Never execute fields or resolve URLs. */
export function parseFixtureManifest(input: unknown): Manifest {
  const v = record(input, [
    'testId', 'manifestId', 'name', 'schemaVersion', 'revision', 'kind', 'category', 'author',
    'setup', 'terms', 'hosts', 'tools', 'fixtureOnly'
  ])
  if (v.schemaVersion !== 1 || v.fixtureOnly !== true) throw new Error('unsupported fixture schema')
  const testId = boundedText(v.testId, 9)
  const manifestId = boundedText(v.manifestId, 96)
  if (!TEST_ID.test(testId) || !MANIFEST_ID.test(manifestId)) throw new Error('invalid manifest identity')
  const hosts = Array.isArray(v.hosts) ? v.hosts.map(host => oneOf(host, HOSTS)) : []
  if (!hosts.length || hosts.length > HOSTS.length || new Set(hosts).size !== hosts.length) throw new Error('invalid hosts')
  if (!Array.isArray(v.tools) || !v.tools.length || v.tools.length > 64) throw new Error('invalid tools')
  const tools = v.tools.map(tool => {
    const row = record(tool, ['id', 'access'])
    return Object.freeze({ id: identifier(row.id), access: oneOf(row.access, ACCESS) })
  })
  if (new Set(tools.map(tool => tool.id)).size !== tools.length) throw new Error('duplicate tool')
  return Object.freeze({
    testId, manifestId, name: boundedText(v.name, 128), schemaVersion: 1, revision: identifier(v.revision),
    kind: oneOf(v.kind, KINDS), category: boundedText(v.category, 64), author: boundedText(v.author, 128),
    setup: boundedText(v.setup, 1000), terms: boundedText(v.terms, 1000),
    hosts: Object.freeze(hosts), tools: Object.freeze(tools), fixtureOnly: true
  })
}

export class FixtureCatalog {
  readonly revision: string
  readonly #byId = new Map<string, Manifest>()
  constructor(revision: string, inventory: readonly InventoryEntry[], manifestInputs: readonly unknown[]) {
    this.revision = identifier(revision)
    if (inventory.length > 999 || inventory.length !== manifestInputs.length || inventory.length === 0) {
      throw new Error('manifest coverage mismatch')
    }
    const expected = new Map<string, InventoryEntry>()
    inventory.forEach((row, i) => {
      if (row.testId !== 'I-002-' + String(i + 1).padStart(3, '0') || !MANIFEST_ID.test(row.manifestId) ||
          expected.has(row.manifestId)) throw new Error('invalid inventory')
      boundedText(row.name, 128)
      expected.set(row.manifestId, { ...row })
    })
    for (const input of manifestInputs) {
      const manifest = parseFixtureManifest(input)
      const row = expected.get(manifest.manifestId)
      if (!row || row.testId !== manifest.testId || row.name !== manifest.name || this.#byId.has(manifest.manifestId)) {
        throw new Error('manifest does not match inventory')
      }
      this.#byId.set(manifest.manifestId, manifest)
    }
  }
  get(id: string): Manifest | undefined { return this.#byId.get(id) }

  search(filter: CatalogFilter = {}): readonly Manifest[] {
    if (filter.query !== undefined && (typeof filter.query !== 'string' || filter.query.length > 256)) {
      throw new Error('invalid search')
    }
    const query = filter.query?.trim().toLowerCase() ?? ''
    if (filter.kind !== undefined) oneOf(filter.kind, KINDS)
    if (filter.host !== undefined) oneOf(filter.host, HOSTS)
    if (filter.capability !== undefined) oneOf(filter.capability, ACCESS)
    if (filter.category !== undefined) boundedText(filter.category, 64)
    if (filter.author !== undefined) boundedText(filter.author, 128)
    return Object.freeze([...this.#byId.values()].filter(m =>
      (!query || [m.name, m.manifestId].some(s => s.toLowerCase().includes(query))) &&
      (filter.kind === undefined || m.kind === filter.kind) &&
      (filter.category === undefined || m.category === filter.category) &&
      (filter.author === undefined || m.author === filter.author) &&
      (filter.host === undefined || m.hosts.includes(filter.host)) &&
      (filter.capability === undefined || m.tools.some(tool => tool.access === filter.capability))
    ).sort((a, b) => a.testId < b.testId ? -1 : a.testId > b.testId ? 1 : 0))
  }
}

/** The repository indexes provider names, not actual provider manifests.
 * Generate explicit synthetic inputs for lifecycle tests, without inferring vendor capabilities.
 */
export function fixtureManifests(entries: readonly InventoryEntry[]): readonly Manifest[] {
  return entries.map(entry => parseFixtureManifest({
    ...entry, schemaVersion: 1, revision: 'fixture-v1', kind: 'app', category: 'conformance-fixture',
    author: 'Nimmee test harness', setup: 'Synthetic installation only. No provider connection.',
    terms: 'Offline test data. Vendor terms and eligibility are not verified.', hosts: [...HOSTS],
    tools: [{ id: 'fixture-read', access: 'read' }, { id: 'fixture-write', access: 'write' }], fixtureOnly: true
  }))
}
