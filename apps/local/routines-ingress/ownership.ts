import { DatabaseSync } from 'node:sqlite'

const APPLICATION_ID = 0x4e4d5237
const SCHEMA_VERSION = 1
const SCHEMA_INVENTORY = `
  SELECT type, name, tbl_name AS table_name,
    CASE WHEN sql IS NULL OR length(sql) <= 8192 THEN sql ELSE 'definition-too-large' END AS definition
  FROM main.sqlite_schema ORDER BY type, name LIMIT 32
`

function refuse(): never { throw Error('Dedicated routine event database required') }

function layout(db: DatabaseSync): string {
  return JSON.stringify(db.prepare(SCHEMA_INVENTORY).all())
}

function expectedLayout(schema: string): string {
  const model = new DatabaseSync(':memory:')
  try {
    model.exec(schema)
    return layout(model)
  } finally { model.close() }
}

function ownership(db: DatabaseSync, expected: string): 'empty' | 'owned' {
  const databases = db.prepare('PRAGMA database_list').all()
  if (databases.length !== 1 || databases[0].name !== 'main') refuse()
  const application = db.prepare('PRAGMA main.application_id').get()?.application_id
  const version = db.prepare('PRAGMA main.user_version').get()?.user_version
  const fingerprint = layout(db)
  if (application === 0 && version === 0 && fingerprint === '[]') return 'empty'
  if (application === APPLICATION_ID && version === SCHEMA_VERSION && fingerprint === expected) return 'owned'
  refuse()
}

export function write<T>(db: DatabaseSync, operation: () => T): T {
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

export function initializeRoutineStore(db: DatabaseSync, schema: string): void {
  const expected = expectedLayout(schema)
  if (db.isTransaction) refuse()
  const timeout = Number(db.prepare('PRAGMA busy_timeout').get()?.timeout)
  const foreignKeys = Number(db.prepare('PRAGMA foreign_keys').get()?.foreign_keys)
  if (!Number.isSafeInteger(timeout) || timeout < 0 || ![0, 1].includes(foreignKeys)) refuse()
  try {
    db.exec('PRAGMA busy_timeout=5000')
    initializeOwnedStore(db, schema, expected)
  } catch (error) {
    db.exec(`PRAGMA busy_timeout=${timeout}; PRAGMA foreign_keys=${foreignKeys}`)
    throw error
  }
}

function initializeOwnedStore(db: DatabaseSync, schema: string, expected: string): void {
  db.exec('BEGIN')
  try {
    ownership(db, expected)
    db.exec('COMMIT')
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK')
    throw error
  }
  db.exec('PRAGMA foreign_keys=ON')
  write(db, () => {
    if (ownership(db, expected) === 'empty') {
      db.exec(schema)
      db.exec(`PRAGMA main.application_id=${APPLICATION_ID}; PRAGMA main.user_version=${SCHEMA_VERSION}`)
      if (ownership(db, expected) !== 'owned') refuse()
    }
  })
  db.exec('PRAGMA main.journal_mode=WAL; PRAGMA main.synchronous=FULL')
}
