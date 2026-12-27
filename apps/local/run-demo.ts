import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LocalJournal } from './src/journal.ts';
import { FakeNoteProvider } from './src/fake-provider.ts';
const dir = mkdtempSync(join(tmpdir(), 'nimmee-local-fixture-'));
let journal: LocalJournal | undefined, provider: FakeNoteProvider | undefined;
try {
    const journalFile = join(dir, 'journal.sqlite');
    provider = new FakeNoteProvider(join(dir, 'fixture.sqlite'));
    journal = new LocalJournal(journalFile, 'demo-workspace', 'demo-owner');
    const run = journal.create('examples', 'create-note', { id: 'demo-message', parts: [{ kind: 'text', text: 'A synthetic note.' }], mentions: ['fixture-writer'] });
    const waiting = journal.advance(run.id, provider, d => process.stdout.write(d.text));
    console.log('\nOffline preview:', waiting.approval?.intent);
    journal.close();
    journal = new LocalJournal(journalFile, 'demo-workspace', 'demo-owner');
    const recovered = journal.get(run.id), approval = recovered.approval!;
    // This demonstration approves only its newly created disposable fixture.
    journal.decide(run.id, 'fixture-approve', recovered.version, approval.id, approval.digest, true);
    const final = journal.advance(run.id, provider);
    console.log(JSON.stringify({ run: final.id, state: final.state, receipt: final.receipt, providerNotes: provider.countNotes(), events: journal.events().map(e => e.type) }));
    if (final.state !== 'succeeded' || provider.countNotes() !== 1)
        throw new Error('fixture failed');
}
finally {
    journal?.close();
    provider?.close();
    rmSync(dir, { recursive: true, force: true });
}
