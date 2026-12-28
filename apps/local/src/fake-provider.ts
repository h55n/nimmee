import { createHash, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { JournalError, openDatabase, transaction } from './database.ts';
export interface NoteIntent {
    accountId: 'demo-account';
    operation: 'demo.deliver';
    destination: string;
    payload: {
        text: string;
    };
    attachmentDigests: [
    ];
    maxChargeMicroUsd: '0';
    preconditions: {
        resourceId: string;
        resourceVersion: '1';
    };
}
export function digest(parts: readonly (string | boolean | string[])[]): string {
    return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}
export function intentDigest(intent: NoteIntent): string {
    // Explicit v1 field order: never hash an arbitrary object's insertion order.
    const canonical = {
        accountId: intent.accountId, operation: intent.operation, destination: intent.destination,
        payload: { text: intent.payload.text }, attachmentDigests: intent.attachmentDigests,
        maxChargeMicroUsd: intent.maxChargeMicroUsd,
        preconditions: { resourceId: intent.preconditions.resourceId, resourceVersion: intent.preconditions.resourceVersion },
    };
    return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}
// This is deliberately a separate durable service simulator. No network or paid provider.
export class FakeNoteProvider {
    readonly #db: DatabaseSync;
    readonly id: string;
    constructor(file: string) {
        this.#db = openDatabase(file, 0x4e4d5046, `
      CREATE TABLE identity(singleton INTEGER PRIMARY KEY CHECK(singleton=1),id TEXT NOT NULL) STRICT;
      CREATE TABLE notes(effect_key TEXT PRIMARY KEY,digest TEXT NOT NULL,target TEXT NOT NULL,text TEXT NOT NULL,receipt TEXT NOT NULL UNIQUE) STRICT;`);
        this.#db.prepare("INSERT OR IGNORE INTO identity VALUES(1,?)").run(randomUUID());
        this.id = String(this.#db.prepare("SELECT id FROM identity WHERE singleton=1").get()!.id);
    }
    lookup(key: string, expectedDigest: string): string | undefined {
        const row = this.#db.prepare('SELECT digest,receipt FROM notes WHERE effect_key=?').get(key);
        if (!row)
            return undefined;
        if (row.digest !== expectedDigest)
            throw new JournalError('provider_key_conflict');
        return String(row.receipt);
    }
    applyOnce(key: string, intent: NoteIntent): string {
        const hash = intentDigest(intent);
        return transaction(this.#db, () => {
            const prior = this.lookup(key, hash);
            if (prior)
                return prior;
            const receipt = randomUUID();
            this.#db.prepare('INSERT INTO notes VALUES(?,?,?,?,?)').run(key, hash, intent.destination, intent.payload.text, receipt);
            return receipt;
        });
    }
    countNotes(): number { return Number(this.#db.prepare('SELECT count(*) AS n FROM notes').get()!.n); }
    close(): void { this.#db.close(); }
}
