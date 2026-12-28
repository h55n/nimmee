// Wait until both processes have read the same initial state. Then race the command.
import { join } from 'node:path';
import { LocalJournal } from '../src/journal.ts';
import { FakeNoteProvider } from '../src/fake-provider.ts';
import { JournalError } from '../src/database.ts';
const [dir, id, mode, key, fixedTime] = process.argv.slice(2);
const j = new LocalJournal(join(dir, 'journal.sqlite'), 'w1', 'owner',
    fixedTime === undefined ? {} : { now: () => Number(fixedTime) });
const p = new FakeNoteProvider(join(dir, 'provider.sqlite'));
const before = j.get(id);
process.once('message', () => {
    let result;
    try {
        if (mode === 'approve')
            result = j.decideCommand(id, key, before.version, before.approval!.id, { decision: 'approve_once', intentDigest: before.approval!.digest }).state;
        else if (mode === 'advance')
            result = j.advance(id, p).state;
        else
            throw new Error('Unknown fixture');
    }
    catch (e) {
        if (e instanceof JournalError)
            result = e.code;
        else
            throw e;
    }
    finally {
        j.close();
        p.close();
    }
    process.send!({ result }, () => process.disconnect!());
});
process.send!({ ready: true });
