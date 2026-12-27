import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fork } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LocalJournal } from '../src/journal.ts';
import { FakeNoteProvider } from '../src/fake-provider.ts';
async function race(dir: string, id: string, mode: string) {
    const filename = fileURLToPath(new URL('./race-child.ts', import.meta.url));
    const children = ['a', 'b'].map(key => fork(filename, [dir, id, mode, key], { stdio: ['ignore', 'ignore', 'pipe', 'ipc'], execArgv: [] }));
    let ready = 0;
    const timer = setTimeout(() => children.forEach(c => c.kill()), 12000);
    try {
        return await Promise.all(children.map(c => new Promise<string>((resolve, reject) => {
            let result: string | undefined, err = '';
            c.stderr?.on('data', b => { err += String(b).slice(0, 500); });
            c.on('message', (m: unknown) => {
                if (!m || typeof m !== 'object')
                    return;
                if ('result' in m)
                    result = String(m.result);
                if ('ready' in m && ++ready === children.length)
                    children.forEach(child => child.send('go'));
            });
            c.once('error', reject);
            c.once('exit', (status) => { if (status === 0 && result)
                resolve(result);
            else
                reject(new Error('Fixture exited ' + status + ': ' + err)); });
        })));
    }
    finally {
        clearTimeout(timer);
        children.forEach(c => { if (c.exitCode === null && !c.killed)
            c.kill(); });
    }
}
test('two independent desktop processes race decisions and dispatch; one approval and provider note', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nimmee-two-clients-'));
    const j = new LocalJournal(join(dir, 'journal.sqlite'), 'w1', 'owner');
    const p = new FakeNoteProvider(join(dir, 'provider.sqlite'));
    try {
        const v = j.create('c1', 'create', { id: 'm1', parts: [{ kind: 'text', text: 'Synthetic race' }], mentions: ['a1'] });
        assert.equal(j.advance(v.id, p).state, 'waiting');
        assert.deepEqual((await race(dir, v.id, 'approve')).sort(), ['queued', 'version_conflict']);
        assert.deepEqual(await race(dir, v.id, 'advance'), ['succeeded', 'succeeded']);
        assert.equal(j.get(v.id).state, 'succeeded');
        assert.equal(p.countNotes(), 1);
        const final = j.events().filter(e => e.type === 'run.succeeded');
        assert.equal(final.length, 1);
    }
    finally {
        j.close();
        p.close();
        rmSync(dir, { recursive: true, force: true });
    }
});
