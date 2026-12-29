import { InvalidCatalogQuery, loadIndexedCatalog } from './index.ts'

type Command =
  | { readonly kind: 'help' }
  | { readonly kind: 'inspect'; readonly id: string }
  | { readonly kind: 'search'; readonly query: string; readonly limit: number; readonly after?: string }

const USAGE = 'catalog search [query] [--limit 1–100] [--after I-002-NNN] | catalog inspect <manifest-id-or-test-id>'
const LIMIT = /^(?:[1-9][0-9]?|100)(?![\s\S])/

function parse(args: readonly string[]): Command {
  if (args.length === 1 && args[0] === '--help') return { kind: 'help' }
  if (args.length === 2 && args[0] === 'inspect') return { kind: 'inspect', id: args[1] }
  if (args[0] !== 'search' || args.length > 6) throw new InvalidCatalogQuery()
  let current = 1
  const query = args[current] !== undefined && !args[current].startsWith('--') ? args[current++] : ''
  let limit = 20
  let after: string | undefined
  const seen = new Set<string>()
  while (current < args.length) {
    const option = args[current++]
    const value = args[current++]
    if (!value || seen.has(option)) throw new InvalidCatalogQuery()
    seen.add(option)
    if (option === '--limit' && LIMIT.test(value)) limit = Number(value)
    else if (option === '--after') after = value
    else throw new InvalidCatalogQuery()
  }
  return { kind: 'search', query, limit, after }
}

function write(value: object): void {
  process.stdout.write(JSON.stringify(value) + '\n')
}

function fail(code: number, error: string): void {
  process.exitCode = code
  process.stderr.write(JSON.stringify(code === 2 ? { error, usage: USAGE } : { error }) + '\n')
}

function main(): void {
  try {
    const command = parse(process.argv.slice(2))
    if (command.kind === 'help') return write({ usage: USAGE })
    const catalog = loadIndexedCatalog()
    if (command.kind === 'search') return write(catalog.search(command.query, command.limit, command.after))
    const entry = catalog.inspect(command.id)
    if (!entry) return fail(1, 'not-found')
    write(entry)
  } catch (error) {
    if (error instanceof InvalidCatalogQuery) return fail(2, 'invalid-input')
    fail(3, 'index-unavailable')
  }
}

main()
