import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { InvalidCatalogIndex, InvalidCatalogQuery, parseIndexedCatalog } from '../index.ts'

const cli = fileURLToPath(new URL('../cli.ts', import.meta.url))
const inventory = readFileSync(new URL('../../../../docs/catalog.md', import.meta.url), 'utf8')
const canonical = inventory.split(/\r?\n/).filter(row => row.startsWith('| I-002-')).map(row => {
  const [, testId, manifestId, displayName] = row.split('|').map(cell => cell.trim())
  return { testId, manifestId: manifestId.slice(1, -1), displayName }
})

function invoke(...args: string[]) {
  const result = spawnSync(process.execPath, [cli, ...args], {
    cwd: tmpdir(), encoding: 'utf8', timeout: 5000, maxBuffer: 64 * 1024,
  })
  assert.equal(result.error, undefined)
  return result
}

function success(...args: string[]) {
  const output = invoke(...args)
  assert.equal(output.status, 0, output.stderr)
  assert.equal(output.stderr, '')
  return JSON.parse(output.stdout)
}

test('real CLI walks all 269 canonical entries once with a bounded stable cursor', () => {
  assert.equal(canonical.length, 269)
  const pages = [success('search', '--limit', '100')]
  for (let i = 0; i < 2; i++) {
    assert.equal(pages[i].source, 'indexed-only')
    assert.equal(pages[i].matches.length, 100)
    assert.equal(pages[i].nextCursor, pages[i].matches[99].testId)
    pages.push(success('search', '--limit', '100', '--after', pages[i].nextCursor))
  }
  assert.equal(pages[2].source, 'indexed-only')
  assert.equal(pages[2].matches.length, 69)
  assert.equal(pages[2].nextCursor, null)
  assert.deepEqual(pages.flatMap(page => page.matches), canonical)
})

test('real CLI resolves exact identity and normalized terms without inventing state', () => {
  const expected = canonical[9]
  assert.deepEqual(success('inspect', 'airtable'), { source: 'indexed-only', entry: expected })
  assert.deepEqual(success('inspect', 'I-002-010'), { source: 'indexed-only', entry: expected })
  assert.deepEqual(success('search', 'ＡＩＲＴＡＢＬＥ'), { source: 'indexed-only', matches: [expected], nextCursor: null })
  assert.deepEqual(success('search', 'air table'), { source: 'indexed-only', matches: [expected], nextCursor: null })
  assert.deepEqual(success('search', 'thisisnotaportablecatalogentry'), {
    source: 'indexed-only', matches: [], nextCursor: null,
  })
  assert.deepEqual(success('search', 'airtable', '--after', 'I-002-010'), {
    source: 'indexed-only', matches: [], nextCursor: null,
  })
  assert.match(success('--help').usage, /catalog inspect/)
})

test('exact inspection uses each indexed manifest and acceptance ID', () => {
  const catalog = parseIndexedCatalog(inventory)
  for (const entry of canonical) {
    assert.deepEqual(catalog.inspect(entry.manifestId)?.entry, entry)
    assert.deepEqual(catalog.inspect(entry.testId)?.entry, entry)
  }
})

test('real CLI reports machine-readable invalid and missing cases with distinct exit scopes', () => {
  for (const args of [
    [], ['add', 'airtable'], ['search', '--limit', '0'], ['search', '--limit', '101'],
    ['search', '--limit', '1\n'], ['search', '--limit', '1', '--limit', '2'],
    ['search', '--after', 'I-002-999'], ['search', 'x'.repeat(121)],
    ['inspect', 'I-002-010\n'], ['inspect', 'airtable', 'extra'],
  ]) {
    const result = invoke(...args)
    assert.equal(result.status, 2, JSON.stringify(args))
    assert.equal(result.stdout, '')
    assert.equal(JSON.parse(result.stderr).error, 'invalid-input')
  }
  const missing = invoke('inspect', 'not-indexed')
  assert.equal(missing.status, 1)
  assert.equal(missing.stdout, '')
  assert.deepEqual(JSON.parse(missing.stderr), { error: 'not-found' })
})

test('loader rejects corrupt, reordered, duplicate, oversized or truncated canonical indexes', () => {
  const first = '| I-002-001 | `1inch` | 1inch |'
  const last = '| I-002-269 | `zoominfo` | ZoomInfo |'
  for (const source of [
    'x'.repeat(262145),
    inventory.replace(first, first.replace('001', '002')),
    inventory.replace(last, last.replace('`zoominfo`', '`1inch`')),
    inventory.replace(last, ''),
    inventory.replace(first, first.replace('| 1inch |', '| 1inch\u0000 |')),
    inventory + '\n| I-002-270 | `example` | Example |\n',
    inventory.replace('| Test ID |', '| Identifier |'),
  ]) assert.throws(() => parseIndexedCatalog(source), InvalidCatalogIndex)
  const index = parseIndexedCatalog(inventory.replace(/\r?\n/g, '\r\n'))
  assert.deepEqual(index.inspect('1inch')?.entry, canonical[0])
  assert.throws(() => index.search('x', -1), InvalidCatalogQuery)
  assert.throws(() => index.inspect('not-indexed\n'), InvalidCatalogQuery)
})
