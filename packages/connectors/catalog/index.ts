import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from 'node:fs'

export interface IndexedPlugin {
  readonly testId: string
  readonly manifestId: string
  readonly displayName: string
}

export interface IndexedPage {
  readonly source: 'indexed-only'
  readonly matches: readonly IndexedPlugin[]
  readonly nextCursor: string | null
}

export interface IndexedDetail {
  readonly source: 'indexed-only'
  readonly entry: IndexedPlugin
}

export class InvalidCatalogQuery extends Error {}
export class InvalidCatalogIndex extends Error {}

const MAX_BYTES = 256 * 1024
const BASE_INDEX_SIZE = 269
const MAX_INDEX_SIZE = 999
const MAX_QUERY_LENGTH = 120
const MAX_PAGE_SIZE = 100
const HEADER = '| Test ID | Manifest ID | Display name |'
const RULE = '| --- | --- | --- |'
const ROW = /^\| (I-002-[0-9]{3}) \| `([a-z0-9][a-z0-9-]{0,95})` \| ([^|]{1,128}) \|(?![\s\S])/
const EXACT_ID = /^(?:I-002-[0-9]{3}|[a-z0-9][a-z0-9-]{0,95})(?![\s\S])/
const CONTROL = /\p{C}/u

function indexError(): never { throw new InvalidCatalogIndex('Public connector index is unavailable') }
function queryError(): never { throw new InvalidCatalogQuery('Invalid catalog query or cursor') }

const fold = (value: string): string => value.normalize('NFKC').toLowerCase()

export function parseIndexedCatalog(markdown: string) {
  if (typeof markdown !== 'string' || Buffer.byteLength(markdown, 'utf8') > MAX_BYTES) indexError()
  const lines = markdown.split(/\r?\n/)
  const start = lines.indexOf(HEADER)
  if (start === -1 || lines.lastIndexOf(HEADER) !== start || lines[start + 1] !== RULE) indexError()
  const manifest = new Map<string, IndexedPlugin>()
  const test = new Map<string, number>()
  let i = start + 2
  for (; i < lines.length && lines[i] !== ''; i++) {
    const match = ROW.exec(lines[i])
    if (!match || manifest.size >= MAX_INDEX_SIZE) indexError()
    const [, testId, manifestId, displayName] = match
    const expected = 'I-002-' + String(manifest.size + 1).padStart(3, '0')
    if (testId !== expected || manifest.has(manifestId) ||
      displayName !== displayName.trim() || CONTROL.test(displayName)) indexError()
    test.set(testId, manifest.size)
    manifest.set(manifestId, Object.freeze({ testId, manifestId, displayName }))
  }
  if (manifest.size < BASE_INDEX_SIZE ||
    lines.some((line, row) => (row < start || row >= i) && /^\|\s*I-002-/.test(line))) indexError()
  const rows = Array.from(manifest.values(), row => ({
    row, searchKey: fold([row.testId, row.manifestId, row.displayName].join(' ')),
  }))

  function search(query = '', limit = 20, after?: string): IndexedPage {
    if (typeof query !== 'string' || query.length > MAX_QUERY_LENGTH || CONTROL.test(query) ||
      !Number.isInteger(limit) || limit < 1 || limit > MAX_PAGE_SIZE) queryError()
    const offset = after === undefined ? -1 : test.get(after)
    if (offset === undefined) queryError()
    const words = fold(query).trim().split(/\s+/).filter(Boolean)
    const matches: IndexedPlugin[] = []
    let nextCursor: string | null = null
    for (let j = offset + 1; j < rows.length; j++) {
      const { row, searchKey } = rows[j]
      if (!words.every(word => searchKey.includes(word))) continue
      if (matches.length === limit) {
        nextCursor = matches[matches.length - 1].testId
        break
      }
      matches.push(row)
    }
    return { source: 'indexed-only', matches: Object.freeze(matches), nextCursor }
  }

  function inspect(id: string): IndexedDetail | undefined {
    if (typeof id !== 'string' || !EXACT_ID.test(id)) queryError()
    const ordinal = test.get(id)
    const entry = ordinal === undefined ? manifest.get(id) : rows[ordinal].row
    return entry && { source: 'indexed-only', entry }
  }

  return { search, inspect }
}

export function loadIndexedCatalog() {
  const location = new URL('../../../docs/catalog.md', import.meta.url)
  const metadata = lstatSync(location)
  if (!metadata.isFile() || metadata.size > MAX_BYTES) indexError()
  const fd = openSync(location, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  let bytes: Buffer
  try {
    const opened = fstatSync(fd)
    if (!opened.isFile() || opened.dev !== metadata.dev || opened.ino !== metadata.ino ||
      opened.size !== metadata.size) indexError()
    const buffer = Buffer.alloc(MAX_BYTES + 1)
    let read = 0
    while (read < buffer.length) {
      const n = readSync(fd, buffer, read, buffer.length - read, null)
      if (!n) break
      read += n
    }
    if (read !== opened.size || read > MAX_BYTES) indexError()
    bytes = buffer.subarray(0, read)
  } finally { closeSync(fd) }
  return parseIndexedCatalog(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
}
