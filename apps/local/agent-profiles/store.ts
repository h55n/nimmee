import { isAbsolute } from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';

const application = 0x4e505246;
const version = 1;
const schema = {
  agent: `CREATE TABLE agent (
    workspace TEXT NOT NULL,id TEXT NOT NULL,owner TEXT NOT NULL,current INTEGER NOT NULL CHECK (current>0),
    PRIMARY KEY (workspace,id), FOREIGN KEY (workspace,id,current) REFERENCES version(workspace,id,revision)
    DEFERRABLE INITIALLY DEFERRED
  ) STRICT`,
  version: `CREATE TABLE version (
    workspace TEXT NOT NULL,id TEXT NOT NULL,revision INTEGER NOT NULL CHECK (revision>0),profile TEXT NOT NULL,
    at TEXT NOT NULL,policy_revision INTEGER NOT NULL CHECK(policy_revision>=0),
    PRIMARY KEY (workspace,id,revision), FOREIGN KEY (workspace,id) REFERENCES agent(workspace,id)
    DEFERRABLE INITIALLY DEFERRED
  ) STRICT`,
  receipt: `CREATE TABLE receipt (
    workspace TEXT NOT NULL,owner TEXT NOT NULL,route TEXT NOT NULL,key TEXT NOT NULL,request TEXT NOT NULL,
    result_id TEXT NOT NULL,result_revision INTEGER NOT NULL,review_id TEXT NOT NULL,
    PRIMARY KEY (workspace,owner,route,key), UNIQUE (workspace,owner,review_id),
    FOREIGN KEY (workspace,result_id,result_revision) REFERENCES version(workspace,id,revision)
  ) STRICT`,
  version_no_update: `CREATE TRIGGER version_no_update BEFORE UPDATE ON version BEGIN SELECT RAISE(ABORT,'immutable_revision'); END`,
  version_no_delete: `CREATE TRIGGER version_no_delete BEFORE DELETE ON version BEGIN SELECT RAISE(ABORT,'immutable_revision'); END`,
} as const;

export class ProfileDatabase {
  readonly #db: DatabaseSync;

  constructor(path: string) {
    if (typeof path !== 'string' || !isAbsolute(path) || path.includes('\0')) throw new TypeError('invalid_database');
    const db = new DatabaseSync(path);
    this.#db = db;
    try {
      db.exec('PRAGMA busy_timeout=3000; PRAGMA foreign_keys=ON; PRAGMA trusted_schema=OFF');
      this.write(() => {
        const rows = db.prepare('SELECT name,sql FROM main.sqlite_schema').all();
        const app = db.prepare('PRAGMA application_id').get()?.application_id;
        const currentVersion = db.prepare('PRAGMA user_version').get()?.user_version;
        if (rows.length === 0 && app === 0 && currentVersion === 0) {
          for (const sql of Object.values(schema)) db.exec(sql);
          db.exec(`PRAGMA application_id=${application}; PRAGMA user_version=${version}`);
          return;
        }
        const actual = new Map(rows.filter(r => r.sql !== null).map(r => [r.name, r.sql]));
        if (app !== application || currentVersion !== version || actual.size !== Object.keys(schema).length ||
          Object.entries(schema).some(([name, sql]) => actual.get(name) !== sql)) throw new Error('unrecognized_database');
      });
      if (db.prepare('PRAGMA journal_mode=WAL').get()?.journal_mode !== 'wal') throw new Error('wal_unavailable');
      db.exec('PRAGMA synchronous=FULL');
    } catch (e) {
      db.close();
      throw e;
    }
  }

  close(): void { this.#db.close(); }
  read<T>(f: () => T): T { return this.#within('BEGIN',f); }
  write<T>(f: () => T): T { return this.#within('BEGIN IMMEDIATE',f); }
  #within<T>(sql: 'BEGIN' | 'BEGIN IMMEDIATE', f: () => T): T {
    this.#db.exec(sql);
    try {
      const item = f();
      this.#db.exec('COMMIT');
      return item;
    } catch (e) {
      if (this.#db.isTransaction) this.#db.exec('ROLLBACK');
      throw e;
    }
  }

  get(sql: string, ...params: SQLInputValue[]) { return this.#db.prepare(sql).get(...params); }
  all(sql: string, ...params: SQLInputValue[]) { return this.#db.prepare(sql).all(...params); }
  run(sql: string, ...params: SQLInputValue[]) { return this.#db.prepare(sql).run(...params).changes; }
}
