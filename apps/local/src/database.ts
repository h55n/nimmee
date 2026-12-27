import { DatabaseSync } from 'node:sqlite';
import { closeSync, lstatSync, openSync } from 'node:fs';
export class JournalError extends Error {
    readonly code: string;
    constructor(code: string) { super(code); this.code = code; }
}
export function transaction<T>(db: DatabaseSync, fn: () => T): T {
    db.exec('BEGIN IMMEDIATE');
    try {
        const result = fn();
        db.exec('COMMIT');
        return result;
    }
    catch (e) {
        db.exec('ROLLBACK');
        throw e;
    }
}
// Paths come only from the trusted local host. Never accept a database path over IPC.
export function openDatabase(file: string, application: number, schema: string): DatabaseSync {
    try {
        closeSync(openSync(file, 'wx', 0o600));
    }
    catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST')
            throw e;
    }
    const s = lstatSync(file);
    if (!s.isFile() || (process.platform !== 'win32' && (s.mode & 0o077) !== 0))
        throw new JournalError('private_database_required');
    const db = new DatabaseSync(file, { timeout: 3000, enableForeignKeyConstraints: true, enableDoubleQuotedStringLiterals: false });
    try {
        transaction(db, () => {
            const app = db.prepare('PRAGMA application_id').get()!.application_id;
            const ver = db.prepare('PRAGMA user_version').get()!.user_version;
            if (app === application && ver === 1)
                return;
            const empty = db.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%'").get()!.n === 0;
            if (app !== 0 || ver !== 0 || !empty)
                throw new JournalError('incompatible_database');
            db.exec(schema);
            db.exec('PRAGMA application_id=' + application + '; PRAGMA user_version=1');
        });
        db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=ON');
        return db;
    }
    catch (e) {
        db.close();
        throw e;
    }
}
export const journalSchema = `
CREATE TABLE binding(singleton INTEGER PRIMARY KEY CHECK(singleton=1),workspace TEXT NOT NULL UNIQUE,owner TEXT NOT NULL) STRICT;
CREATE TABLE run(
 workspace TEXT NOT NULL REFERENCES binding(workspace),id TEXT NOT NULL, message TEXT NOT NULL,body_hash TEXT NOT NULL,
 conversation TEXT NOT NULL,agent TEXT NOT NULL,state TEXT NOT NULL CHECK(state IN ('queued','running','waiting','cancelling','succeeded','cancelled','failed')),
 version INTEGER NOT NULL CHECK(version>=1),generation INTEGER NOT NULL DEFAULT 0,
 target TEXT NOT NULL,payload TEXT NOT NULL, approval_id TEXT, approval_digest TEXT, approval_expiry TEXT,
 approval TEXT NOT NULL DEFAULT 'none' CHECK(approval IN ('none','pending','approved','consumed','denied','revoked')),
 effect TEXT NOT NULL DEFAULT 'none' CHECK(effect IN ('none','dispatching','applied')),provider_receipt TEXT,provider_id TEXT,
 PRIMARY KEY(workspace,id),UNIQUE(workspace,message),UNIQUE(workspace,approval_id)
) STRICT;
CREATE TABLE events(
 seq INTEGER PRIMARY KEY, workspace TEXT NOT NULL, run_id TEXT NOT NULL,id TEXT NOT NULL UNIQUE,at TEXT NOT NULL,
 kind TEXT NOT NULL,version INTEGER NOT NULL,cause TEXT NOT NULL,detail TEXT NOT NULL,
 FOREIGN KEY (workspace,run_id) REFERENCES run(workspace,id)
) STRICT;
CREATE INDEX events_scope_seq ON events(workspace,seq);
CREATE TABLE command_receipt(
 workspace TEXT NOT NULL REFERENCES binding(workspace),subject TEXT NOT NULL, route TEXT NOT NULL,key TEXT NOT NULL,digest TEXT NOT NULL,result TEXT NOT NULL,
 PRIMARY KEY(workspace,subject,route,key)
) STRICT;
`;
