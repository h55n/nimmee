import { isAbsolute } from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';

const application = 0x4e535243;
const version = 1;
const statements = {
  workspace_clock: 'CREATE TABLE workspace_clock (workspace TEXT PRIMARY KEY, floor_ms INTEGER NOT NULL CHECK (floor_ms >= 0)) STRICT',
  routine: `CREATE TABLE routine (
    workspace TEXT NOT NULL, id TEXT NOT NULL, owner TEXT NOT NULL,
    revision_no INTEGER NOT NULL CHECK (revision_no > 0), enabled INTEGER NOT NULL CHECK (enabled IN (0,1)),
    due_ms INTEGER CHECK (due_ms > 0), PRIMARY KEY (workspace,id),
    FOREIGN KEY (workspace,id,revision_no) REFERENCES revision(workspace,routine,number) DEFERRABLE INITIALLY DEFERRED,
    CHECK (enabled=1 OR due_ms IS NULL)
  ) STRICT`,
  revision: `CREATE TABLE revision (
    workspace TEXT NOT NULL, routine TEXT NOT NULL, number INTEGER NOT NULL CHECK (number > 0),
    owner_revision INTEGER NOT NULL CHECK (owner_revision >= 0), rule TEXT NOT NULL, zone TEXT NOT NULL, policy TEXT NOT NULL,
    PRIMARY KEY (workspace,routine,number),
    FOREIGN KEY (workspace,routine) REFERENCES routine(workspace,id) DEFERRABLE INITIALLY DEFERRED
  ) STRICT`,
  occurrence: `CREATE TABLE occurrence (
    number INTEGER PRIMARY KEY, workspace TEXT NOT NULL, routine TEXT NOT NULL, revision_no INTEGER NOT NULL,
    slot_ms INTEGER NOT NULL CHECK (slot_ms > 0), through_ms INTEGER, at_ms INTEGER NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('queue','skipped')),
    UNIQUE (workspace,routine,kind,slot_ms),
    FOREIGN KEY (workspace,routine,revision_no) REFERENCES revision(workspace,routine,number),
    CHECK (at_ms >= slot_ms), CHECK ((kind='queue' AND through_ms IS NULL) OR
      (kind='skipped' AND through_ms IS NOT NULL AND through_ms BETWEEN slot_ms AND at_ms))
  ) STRICT`,
  outbox: `CREATE TABLE outbox (
    number INTEGER PRIMARY KEY REFERENCES occurrence(number), workspace TEXT NOT NULL, routine TEXT NOT NULL, revision_no INTEGER NOT NULL
  ) STRICT`,
  occurrence_history: 'CREATE INDEX occurrence_history ON occurrence (workspace,routine,number)',
  outbox_ready: 'CREATE INDEX outbox_ready ON outbox (workspace,routine,revision_no,number)',
} as const;

export type Row = Record<string, string | number | bigint | Uint8Array | null>;

export class RoutineDatabase {
  readonly #db: DatabaseSync;

  constructor(path: string) {
    if (typeof path !== 'string' || !isAbsolute(path) || path.includes('\0')) throw new TypeError('invalid_database');
    const db = new DatabaseSync(path);
    this.#db = db;
    try {
      db.exec('PRAGMA busy_timeout=3000; PRAGMA foreign_keys=ON; PRAGMA trusted_schema=OFF');
      this.write(() => {
        const found = db.prepare('SELECT name, sql FROM main.sqlite_schema').all();
        const hasApplication = db.prepare('PRAGMA application_id').get()?.application_id;
        const hasVersion = db.prepare('PRAGMA user_version').get()?.user_version;
        if (found.length === 0 && hasApplication === 0 && hasVersion === 0) {
          for (const sql of Object.values(statements)) db.exec(sql);
          db.exec(`PRAGMA application_id=${application}; PRAGMA user_version=${version}`);
          return;
        }
        if (hasApplication !== application || hasVersion !== version) throw new Error('unrecognized_database');
        const actual = new Map(found.filter(r => r.sql !== null).map(r => [r.name, r.sql]));
        if (actual.size !== Object.keys(statements).length ||
          Object.entries(statements).some(([name, sql]) => actual.get(name) !== sql))
          throw new Error('unrecognized_database');
      });
      if (db.prepare('PRAGMA journal_mode=WAL').get()?.journal_mode !== 'wal') throw new Error('wal_unavailable');
      db.exec('PRAGMA synchronous=FULL');
    } catch (err) {
      db.close();
      throw err;
    }
  }

  close(): void { this.#db.close(); }
  read<T>(fn: () => T): T { return this.#transaction('BEGIN', fn); }
  write<T>(fn: () => T): T { return this.#transaction('BEGIN IMMEDIATE', fn); }
  #transaction<T>(begin: 'BEGIN' | 'BEGIN IMMEDIATE', fn: () => T): T {
    this.#db.exec(begin);
    try {
      const result = fn();
      this.#db.exec('COMMIT');
      return result;
    } catch (err) {
      if (this.#db.isTransaction) this.#db.exec('ROLLBACK');
      throw err;
    }
  }
  get(sql: string, ...params: SQLInputValue[]): Row | undefined { return this.#db.prepare(sql).get(...params); }
  all(sql: string, ...params: SQLInputValue[]): Row[] { return this.#db.prepare(sql).all(...params); }
  run(sql: string, ...params: SQLInputValue[]): number { return Number(this.#db.prepare(sql).run(...params).changes); }
}
