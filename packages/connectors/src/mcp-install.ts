/**
 * I-047: inert, bounded MCP setup preview. Not a wire contract, executor,
 * URL policy, credential vault, package installer or permission grant.
 * The result belongs to the requesting user's private review UI only.
 */
import { isIP } from 'node:net'

export type DiagnosticCode =
  | 'invalid-input' | 'input-limit' | 'invalid-json' | 'duplicate-key' | 'unknown-field'
  | 'ambiguous-transport' | 'invalid-field' | 'unsupported-form' | 'unsafe-shell'
  | 'unsafe-url' | 'literal-secret' | 'unresolved-variable' | 'package-unpinned'
  | 'executable-review' | 'package-review' | 'destination-review' | 'loopback-review'
export type Diagnostic = Readonly<{ code: DiagnosticCode; field: string; action: string }>
export type PackagePreview = Readonly<{ registry: 'npm' | 'pypi'; name: string; version: string | null }>
type Reference = Readonly<{ field: string; names: readonly string[] }>
export type StdioPreview = Readonly<{
  transport: 'stdio'; name: string; command: string; args: readonly string[]
  env: Readonly<Record<string, string>>; package: PackagePreview | null
  references: readonly Reference[]
}>
export type RemotePreview = Readonly<{
  transport: 'streamable-http' | 'sse'; name: string; url: string
  headers: Readonly<Record<string, string>>; loopback: boolean; references: readonly Reference[]
}>
export type Candidate = StdioPreview | RemotePreview
export type McpInstallPreview =
  | Readonly<{ status: 'rejected'; previewOnly: true; diagnostics: readonly Diagnostic[] }>
  | Readonly<{ status: 'review-required' | 'blocked'; previewOnly: true
      candidates: readonly Candidate[]; diagnostics: readonly Diagnostic[] }>

const INPUT_LIMIT = 65_536
const FIELD_LIMIT = 4096
const MAX_SERVERS = 32
const MAX_ARGS = 64
const MAX_MAP = 32
const NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/
const ENV = /^[A-Za-z_][A-Za-z0-9_]{0,95}$/
const HEADER = /^[!#$%&'*+.^_\x60|~0-9A-Za-z-]{1,96}$/
const PROTOTYPE_KEYS = new Set(['__proto__', 'prototype', 'constructor'])
const SECRET_FIELD = /(?:^|[-_])(?:api[-_]?key|apikey|access[-_]?token|refresh[-_]?token|token|password|passwd|secret|auth(?:orization)?|cookie|credentials?|header|private[-_]?key|client[-_]?secret|key)(?:$|[-_])|^-[hH]$|^--env$/i
const SECRET_PREFIX = /^(?:sk-|ghp_|github_pat_|xox[baprs]-|AKIA)[A-Za-z0-9_-]{12,}$/
const SHELL = /[|;&\x60<>]|\$\(|\r|\n/
const CONTROL = /[\x00-\x1F\x7F]/
const GENERIC_PLACEHOLDER = /(?:<\w[\w .:-]{0,95}>|\{\{\s*[\w.:-]{1,96}\s*\}\}|\b(?:YOUR|REPLACE|INSERT)_[A-Z0-9_]+\b|\bCHANGEME\b)/i
const REFERENCE_ONLY = /^(?:\$\{(?:(?:env|input):)?[A-Za-z_][A-Za-z0-9_.-]{0,95}\}|\$[A-Za-z_][A-Za-z0-9_]{0,95}|%[A-Za-z_][A-Za-z0-9_]{0,95}%|<[A-Za-z_][A-Za-z0-9_.-]{0,95}>|\{\{\s*[A-Za-z_][A-Za-z0-9_.-]{0,95}\s*\}\}|(?:YOUR|REPLACE|INSERT)_[A-Z0-9_]+|CHANGEME)$/
const ACTION: Readonly<Record<DiagnosticCode, string>> = Object.freeze({
  'invalid-input': 'Provide one URL, command, or JSON configuration.',
  'input-limit': 'Reduce the configuration size, nesting, number of entries, or field length.',
  'invalid-json': 'Correct the JSON syntax. Use a server object or a named servers object.',
  'duplicate-key': 'Remove duplicate or reserved JSON keys.',
  'unknown-field': 'Remove unsupported configuration fields and use documented input fields.',
  'ambiguous-transport': 'Choose exactly one transport and remove fields from the other transport.',
  'invalid-field': 'Correct the field type, value or format.',
  'unsupported-form': 'Use an explicit executable with arguments or a supported package launcher.',
  'unsafe-shell': 'Remove shell syntax, shell wrappers, inline script evaluation or environment assignments. Use explicit argv.',
  'unsafe-url': 'Use an HTTPS endpoint without credentials, query or fragment; literal loopback HTTP requires separate review.',
  'literal-secret': 'Remove the literal credential and supply a reference for later authorized secret binding.',
  'unresolved-variable': 'Resolve this reference through a reviewed host or secret-binding flow before storing or using the configuration.',
  'package-unpinned': 'Pin an exact package version. Do not install a mutable tag or range.',
  'executable-review': 'Review the executable, arguments, working host and required permissions separately.',
  'package-review': 'Review package ownership, version, digest, source and dependencies before installation.',
  'destination-review': 'Review destination, redirects, authentication and DNS/egress policy before connecting.',
  'loopback-review': 'Confirm the enrolled host and local destination before connecting.'
})
function detail(code: DiagnosticCode, field: string): Diagnostic {
  return Object.freeze({ code, field, action: ACTION[code] })
}
class Invalid extends Error {
  readonly diagnostic: Diagnostic
  constructor(code: DiagnosticCode, field: string) {
    super(code)
    this.diagnostic = detail(code, field)
  }
}
function fail(code: DiagnosticCode, field: string): never { throw new Invalid(code, field) }
type Row = Record<string, unknown>
function object(value: unknown, field: string): Row {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype) {
    fail('invalid-field', field)
  }
  return value as Row
}
function fields(v: Row, allowed: readonly string[], field: string): void {
  if (Object.keys(v).some(k => !allowed.includes(k))) fail('unknown-field', field)
}
function str(v: unknown, field: string, allowEmpty = false): string {
  if (typeof v !== 'string' || (!allowEmpty && !v.length) || CONTROL.test(v)) fail('invalid-field', field)
  if (Buffer.byteLength(v, 'utf8') > FIELD_LIMIT) fail('input-limit', field)
  return v
}

/** JSON.parse validates syntax first. Walk the already valid JSON tokens so
 * escaped duplicate keys are rejected rather than silently using the last key.
 */
function parseJson(raw: string): unknown {
  let value: unknown
  try { value = JSON.parse(raw) } catch { fail('invalid-json', 'input') }
  let at = 0
  let nodes = 0
  const ws = () => { while (at < raw.length && /\s/.test(raw[at])) at++ }
  const stringToken = (): string => {
    const start = at++
    while (at < raw.length) {
      if (raw[at] === '\\') { at += 2; continue }
      if (raw[at++] === '"') return JSON.parse(raw.slice(start, at)) as string
    }
    return fail('invalid-json', 'input')
  }
  const visit = (depth: number): void => {
    if (++nodes > 4096 || depth > 16) fail('input-limit', 'input')
    ws()
    if (raw[at] === '{') {
      at++; ws()
      const keys = new Set<string>()
      while (raw[at] !== '}') {
        const key = stringToken()
        if (keys.has(key) || PROTOTYPE_KEYS.has(key)) fail('duplicate-key', 'input')
        keys.add(key)
        ws(); at++; visit(depth + 1); ws()
        if (raw[at] === '}') break
        at++; ws()
      }
      at++
    } else if (raw[at] === '[') {
      at++; ws()
      while (raw[at] !== ']') {
        visit(depth + 1); ws()
        if (raw[at] === ']') break
        at++; ws()
      }
      at++
    } else if (raw[at] === '"') stringToken()
    else while (at < raw.length && !/[\s,}\]]/.test(raw[at])) at++
  }
  visit(0)
  return value
}

function referencesIn(value: string): readonly string[] {
  const names = new Set<string>()
  for (const match of value.matchAll(/\$\{(?:(?:env|input):)?([A-Za-z_][A-Za-z0-9_.-]{0,95})\}|\$([A-Za-z_][A-Za-z0-9_]{0,95})|%([A-Za-z_][A-Za-z0-9_]{0,95})%/g)) {
    names.add(match[1] ?? match[2] ?? match[3])
  }
  return Object.freeze([...names].sort())
}
function unresolved(value: string): boolean {
  return referencesIn(value).length > 0 || GENERIC_PLACEHOLDER.test(value) || value.includes('\${') || value.includes('{{')
}
function secretReference(value: string, header = false): boolean {
  const actual = header ? value.replace(/^(?:Bearer|Basic) /i, '') : value
  return REFERENCE_ONLY.test(actual)
}
class Review {
  readonly diagnostics: Diagnostic[] = []
  readonly refs: Reference[] = []
  blocked = false
  note(code: DiagnosticCode, field: string): void {
    this.diagnostics.push(detail(code, field))
  }
  variable(value: string, field: string): void {
    if (!unresolved(value)) return
    this.blocked = true
    this.note('unresolved-variable', field)
    this.refs.push(Object.freeze({ field, names: referencesIn(value) }))
  }
  requirePin(field: string): void {
    this.blocked = true
    this.note('package-unpinned', field)
  }
  finishRefs(): readonly Reference[] { return Object.freeze([...this.refs]) }
}
function referenceMap(input: unknown, field: string, header: boolean, review: Review): Readonly<Record<string, string>> {
  if (input === undefined) return Object.freeze({})
  const row = object(input, field)
  const entries = Object.entries(row)
  if (entries.length > MAX_MAP) fail('input-limit', field)
  const seen = new Set<string>()
  const safe: Record<string, string> = Object.create(null) as Record<string, string>
  for (let i = 0; i < entries.length; i++) {
    const [key, raw] = entries[i]
    const location = field + '.' + i
    const canonical = header ? key.toLowerCase() : key.toUpperCase()
    if (!(header ? HEADER : ENV).test(key) || PROTOTYPE_KEYS.has(canonical.toLowerCase()) || seen.has(canonical)) {
      fail('invalid-field', field)
    }
    if (header && /^(?:host|content-length|transfer-encoding|connection|upgrade|origin|referer|forwarded|proxy|x-forwarded|mcp-session-id|mcp-protocol-version)(?:$|[-])/.test(canonical)) {
      fail('unsupported-form', location)
    }
    if (!header && /^(?:PATH|HOME|SHELL|COMSPEC|ENV|BASH_ENV|LD_.*|DYLD_.*|NODE_OPTIONS|PYTHONPATH|PYTHONHOME|GIT_SSH_COMMAND|GIT_CONFIG.*|NPM_CONFIG_.*|HTTPS?_PROXY|ALL_PROXY|NO_PROXY)$/.test(canonical)) {
      fail('unsupported-form', location)
    }
    seen.add(canonical)
    const value = str(raw, location, true)
    // Values are never populated from process.env or a URL. Even nonsecret
    // literal env/header values require a future, explicitly reviewed path.
    if (!value || !secretReference(value, header)) fail('literal-secret', location)
    review.variable(value, location)
    safe[key] = value
  }
  return Object.freeze(safe)
}

function tokens(raw: string): readonly string[] {
  if (SHELL.test(raw) || CONTROL.test(raw.replace(/\t/g, ' '))) fail('unsafe-shell', 'command')
  const args: string[] = []
  let at = 0
  while (at < raw.length) {
    while (at < raw.length && /\s/.test(raw[at])) at++
    if (at === raw.length) break
    let value: string
    if (raw[at] === '"' || raw[at] === "'") {
      const quote = raw[at++]
      const end = raw.indexOf(quote, at)
      if (end < 0) fail('invalid-field', 'command')
      value = raw.slice(at, end)
      at = end + 1
      if (at < raw.length && !/\s/.test(raw[at])) fail('unsafe-shell', 'command')
    } else {
      const start = at
      while (at < raw.length && !/\s/.test(raw[at])) at++
      value = raw.slice(start, at)
      if (/["']/.test(value) || value.endsWith('\\')) fail('unsafe-shell', 'command')
    }
    args.push(value)
    if (args.length > MAX_ARGS + 1) fail('input-limit', 'command')
  }
  if (!args.length) fail('invalid-input', 'command')
  return args
}
const WRAPPERS = new Set(['sh','bash','zsh','fish','dash','ksh','csh','tcsh','cmd','powershell','pwsh','wscript',
  'cscript','env','sudo','doas','su','ssh','curl','wget','docker','podman','kubectl','busybox','xargs'])
function basename(command: string): string {
  return command.split(/[\\/]/).at(-1)!.replace(/\.(exe|cmd|bat|ps1|sh)$/i, '').toLowerCase()
}
function checkExecutable(command: string, args: readonly string[], field: string, review: Review): string {
  const name = basename(command)
  if (SECRET_PREFIX.test(command)) fail('literal-secret', field)
  if (command !== command.trim() || (/\s/.test(command) && !/^(?:\/|[A-Za-z]:[\\/])/.test(command)) ||
      /^\\\\/.test(command)) fail('unsupported-form', field)
  if (!command.trim() || command.startsWith('-') || !name || command.includes('=') ||
      SHELL.test(command) || WRAPPERS.has(name) || /\.(bat|ps1|sh)$/i.test(command) ||
      (/\.cmd$/i.test(command) && !['npx','npm','pnpm','yarn','bunx'].includes(name))) fail('unsafe-shell', field)
  if (/(?:^|[/\\])\.\.(?:[/\\]|$)/.test(command)) fail('unsupported-form', field)
  if (/^(?:node(?:js)?|bun|deno|python|ruby|perl|php)(?:\d+(?:\.\d+)*)?$/.test(name) &&
      args.some(a => /^(?:-e|-c|-r|-p|--eval|eval|--require|--import|--preload)(?:$|=)/.test(a) ||
        /^(?:-e|-c|-r|-p)[^\s-]/.test(a))) fail('unsafe-shell', field)
  review.variable(command, field)
  review.note('executable-review', field)
  return name
}
function checkArgs(args: readonly string[], field: string, review: Review): void {
  let needsRef = false
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    const location = field + '.' + i
    // JSON argv is still only reviewed as literal arguments; reject common
    // shell syntax except an exact placeholder such as <TOKEN>.
    if (SHELL.test(arg) && !secretReference(arg) || /\$\(/.test(arg)) fail('unsafe-shell', location)
    if (needsRef) {
      if (!secretReference(arg, true)) fail('literal-secret', location)
      needsRef = false
    } else {
      const eq = arg.indexOf('=')
      const option = eq < 0 ? arg : arg.slice(0, eq)
      if (/^-H.+/.test(option)) fail('literal-secret', location)
      if ((option.startsWith('-') || eq >= 0 && ENV.test(option)) && SECRET_FIELD.test(option)) {
        if (eq < 0) needsRef = true
        else if (!secretReference(arg.slice(eq + 1), true)) fail('literal-secret', location)
      }
      if (SECRET_PREFIX.test(arg) || /^Bearer |^Basic /i.test(arg) && !secretReference(arg, true)) {
        fail('literal-secret', location)
      }
      if (/^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(arg)) {
        if (/[?#]/.test(arg) || /^[^:]+:\/\/[^/]*@/.test(arg)) fail('literal-secret', location)
        if (!/^https?:\/\//i.test(arg)) fail('unsafe-url', location)
        // The remote-server URL verifier covers transport endpoints. An argv
        // string is not a destination grant, regardless of its syntax.
      }
    }
    review.variable(arg, location)
  }
  if (needsRef) fail('literal-secret', field)
}

const NPM_NAME = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/
const NPM_VERSION = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-(?:0|[1-9]\d*|[0-9]*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|[0-9]*[A-Za-z-][0-9A-Za-z-]*))*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/
const PY_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/
const PY_VERSION = /^\d+(?:\.\d+){1,4}(?:(?:a|b|rc|post|dev)\d+)?$/
function inspectPackage(exe: string, args: readonly string[], field: string, review: Review): PackagePreview | null {
  let registry: 'npm' | 'pypi'
  let at = 0
  if (exe === 'npm') {
    if (args[0] !== 'exec' || args[1] !== '--') fail('unsupported-form', field)
    registry = 'npm'; at = 2
  } else if (exe === 'pnpm' || exe === 'yarn') {
    if (args[0] !== 'dlx') fail('unsupported-form', field)
    registry = 'npm'; at = 1
  } else if (exe === 'npx' || exe === 'bunx') registry = 'npm'
  else if (exe === 'uvx') registry = 'pypi'
  else if (exe === 'pipx') {
    if (args[0] !== 'run') fail('unsupported-form', field)
    registry = 'pypi'; at = 1
  } else return null
  if (registry === 'npm' && exe === 'npx' && (args[at] === '-y' || args[at] === '--yes')) at++
  if (args[at] === '--') at++
  const spec = args[at]
  if (!spec || spec.startsWith('-') || spec.length > 256) fail('unsupported-form', field)
  let name: string
  let version: string | null = null
  if (registry === 'npm') {
    const split = spec.lastIndexOf('@')
    name = split > 0 ? spec.slice(0, split) : spec
    const requested = split > 0 ? spec.slice(split + 1) : ''
    if (!NPM_NAME.test(name) || /[/\\:]/.test(requested)) fail('unsupported-form', field)
    if (NPM_VERSION.test(requested)) version = requested
  } else {
    const match = /^([A-Za-z0-9][A-Za-z0-9._-]*)(?:==([^=]+))?$/.exec(spec)
    if (!match || !PY_NAME.test(match[1]) || /[/\\:]/.test(match[2] ?? '')) fail('unsupported-form', field)
    name = match[1]
    if (PY_VERSION.test(match[2] ?? '')) version = match[2]
  }
  if (args.slice(at + 1).some(a => /^(?:--package|--registry|--index-url|--extra-index-url|--with|--from|--script-shell|--allow-scripts|--ignore-scripts|--allow-net|--allow-run)(?:$|=)/.test(a))) fail('unsupported-form', field)
  if (!version) review.requirePin(field)
  review.note('package-review', field)
  return Object.freeze({ registry, name, version })
}

function endpoint(value: unknown, field: string, review: Review): { url: string; loopback: boolean } {
  const raw = str(value, field)
  if (unresolved(raw)) fail('unresolved-variable', field)
  const authority = /^https?:\/\/([^/]+)(?:\/.*)?$/i.exec(raw)?.[1]
  if (!authority || /(?:^|\/)(?:\.|%2e){1,2}(?:\/|$)/i.test(raw.slice(raw.indexOf('://') + 3 + authority.length)) || /[\s\\@%?#]/.test(authority) || /[\s\\?#]/.test(raw) || raw.length > 2048) fail('unsafe-url', field)
  let url: URL
  try { url = new URL(raw) } catch { return fail('unsafe-url', field) }
  const host = url.hostname.toLowerCase()
  const loopback = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?$/i.test(authority)
  if (url.username || url.password || url.search || url.hash || url.port === '0' ||
      (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) ||
      (!loopback && (isIP(host.replace(/^\[|\]$/g, '')) !== 0 || !host.includes('.') ||
        host.endsWith('.') || /\.(local|internal|localhost|home|lan)$/i.test(host)))) fail('unsafe-url', field)
  try {
    const decoded = decodeURIComponent(url.pathname)
    if (CONTROL.test(decoded) || /[\\?#]/.test(decoded)) fail('unsafe-url', field)
  } catch { return fail('unsafe-url', field) }
  review.note(loopback ? 'loopback-review' : 'destination-review', field)
  return { url: url.href, loopback }
}
function candidate(name: string, input: unknown, field: string, review: Review): Candidate {
  const row = object(input, field)
  fields(row, ['type','transport','command','args','env','url','headers'], field)
  if (Object.hasOwn(row, 'type') && Object.hasOwn(row, 'transport')) fail('ambiguous-transport', field)
  const hasDeclared = Object.hasOwn(row, 'transport') || Object.hasOwn(row, 'type')
  const declared = Object.hasOwn(row, 'transport') ? row.transport : row.type
  if (hasDeclared && typeof declared !== 'string') fail('invalid-field', field)
  const transport = declared === 'http' ? 'streamable-http' : declared ??
    (Object.hasOwn(row, 'command') ? 'stdio' : Object.hasOwn(row, 'url') ? 'streamable-http' : undefined)
  if (transport === 'stdio') {
    if (Object.hasOwn(row, 'url') || Object.hasOwn(row, 'headers')) fail('ambiguous-transport', field)
    const command = str(row.command, field + '.command')
    const values = Object.hasOwn(row, 'args') ? row.args : []
    if (!Array.isArray(values)) fail('invalid-field', field + '.args')
    if (values.length > MAX_ARGS) fail('input-limit', field + '.args')
    const args = Object.freeze(values.map((v, i) => str(v, field + '.args.' + i, true)))
    const executable = checkExecutable(command, args, field + '.command', review)
    checkArgs(args, field + '.args', review)
    const env = referenceMap(row.env, field + '.env', false, review)
    const pkg = inspectPackage(executable, args, field + '.args', review)
    return Object.freeze({ transport, name, command, args, env, package: pkg, references: review.finishRefs() })
  }
  if (transport === 'streamable-http' || transport === 'sse') {
    if (['command','args','env'].some(k => Object.hasOwn(row, k))) fail('ambiguous-transport', field)
    const target = endpoint(row.url, field + '.url', review)
    const headers = referenceMap(row.headers, field + '.headers', true, review)
    return Object.freeze({ transport, name, ...target, headers, references: review.finishRefs() })
  }
  return fail('unsupported-form', field)
}
function inputRows(raw: string): readonly [string, unknown][] {
  if (raw.startsWith('{') || raw.startsWith('[')) {
    const row = object(parseJson(raw), 'input')
    if (Object.hasOwn(row, 'mcpServers') || Object.hasOwn(row, 'servers')) {
      if (Object.hasOwn(row, 'mcpServers') && Object.hasOwn(row, 'servers')) fail('ambiguous-transport', 'input')
      const key = Object.hasOwn(row, 'mcpServers') ? 'mcpServers' : 'servers'
      fields(row, [key], 'input')
      const entries = Object.entries(object(row[key], 'servers'))
      if (!entries.length) fail('invalid-field', 'servers')
      if (entries.length > MAX_SERVERS) fail('input-limit', 'servers')
      if (entries.some(([name]) => !NAME.test(name) || PROTOTYPE_KEYS.has(name))) fail('invalid-field', 'servers')
      return entries
    }
    return [['mcp', row]]
  }
  if (/^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(raw)) return [['mcp', { url: raw }]]
  if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(raw) && !/^[A-Za-z]:[\\/]/.test(raw)) fail('unsafe-url', 'input')
  const [command, ...args] = tokens(raw)
  return [['mcp', { command, args }]]
}

/** Pure parser: no host, filesystem, process, resolver, fetch or runtime calls.
 * Every result requires review. Raw input and unknown values are never echoed
 * in diagnostics. Arbitrary executable arguments can still contain sensitive
 * data; keep previews private and out of logs/model prompts.
 */
export function parseMcpInstallPreview(input: unknown): McpInstallPreview {
  try {
    if (typeof input !== 'string') fail('invalid-input', 'input')
    if (Buffer.byteLength(input, 'utf8') > INPUT_LIMIT) fail('input-limit', 'input')
    const raw = input.trim()
    if (!raw || /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/.test(raw)) fail('invalid-input', 'input')
    const diagnostics: Diagnostic[] = []
    let blocked = false
    const rows = inputRows(raw)
    const candidates = rows.map(([name, row], i) => {
      const review = new Review()
      const preview = candidate(name, row, 'servers.' + i, review)
      diagnostics.push(...review.diagnostics)
      blocked ||= review.blocked
      return preview
    })
    return Object.freeze({ status: blocked ? 'blocked' : 'review-required', previewOnly: true,
      candidates: Object.freeze(candidates), diagnostics: Object.freeze(diagnostics) })
  } catch (error) {
    return Object.freeze({ status: 'rejected', previewOnly: true,
      diagnostics: Object.freeze([error instanceof Invalid ? error.diagnostic : detail('invalid-input', 'input')]) })
  }
}
