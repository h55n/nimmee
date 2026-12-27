// Test-only process. Exit without closing either SQLite connection.
import { join } from 'node:path';
import { LocalJournal } from '../src/journal.ts';
import { FakeNoteProvider } from '../src/fake-provider.ts';
const [dir, id, point] = process.argv.slice(2);
if (!dir || !id || !['before_accept_commit', 'before_decision_commit', 'after_decision_commit', 'after_prepare', 'after_dispatch_intent', 'after_provider_commit', 'after_receipt'].includes(point))
    throw new Error('Invalid fixture');
const journal = new LocalJournal(join(dir, 'journal.sqlite'), 'w1', 'owner', { fault: p => { if (p === point)
        process.exit(77); } });
const provider = new FakeNoteProvider(join(dir, 'provider.sqlite'));
if (point === 'before_accept_commit') {
    journal.create('c1', 'create', { id: 'm1', parts: [{ kind: 'text', text: 'A test note.' }], mentions: ['a1'] });
}
else if (point.endsWith('decision_commit')) {
    const r = journal.get(id), a = r.approval!;
    journal.decide(id, 'crash-decision', r.version, a.id, a.digest, true);
}
else
    journal.advance(id, provider);
process.exit(1);
