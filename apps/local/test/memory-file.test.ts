import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, open, readFile, rm, writeFile, type FileHandle } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { inspectMemoryFile, MAX_NOTE_BYTES, MemoryPreviewError, previewMemoryEdit, type MemoryPreviewFailure } from '../memory-file.ts';

const hash = (s: string | Buffer) => createHash('sha256').update(s).digest('hex');
async function fixture(t: TestContext, original: string | Buffer) {
  const dir = await mkdtemp(join(tmpdir(), 'nimmee-note-'));
  const file = join(dir, 'note.md');
  await writeFile(file, original, { mode: 0o600 });
  const handle = await open(file, 'r');
  t.after(async () => {
    await handle.close();
    await rm(dir, { recursive: true, force: true });
  });
  return { file, dir, handle };
}
const fails = (code: MemoryPreviewFailure) => (e: unknown) => {
  // No path, original cause, note content or proposed text in error messages.
  assert.ok(e instanceof MemoryPreviewError);
  assert.equal(e.code, code);
  assert.equal(e.message, 'Memory note preview failed: ' + code);
  assert.equal(e.cause, undefined);
  return true;
};

test('inspect exact UTF-8 note content, BOM, multiline CRLF and byte revision', async t => {
  const text = '\uFEFF# Synthetic topic\r\nप्रयोग café 🍃\r\n';
  const { handle } = await fixture(t, text);
  const result = await inspectMemoryFile(handle, 4096);
  assert.deepEqual(result,{text, bytes:Buffer.byteLength(text), contentSha256:hash(text)});
  assert.ok(Object.isFrozen(result));
});

test('inspect an empty file and exact-byte upper bound', async t => {
  const {handle,file} = await fixture(t,'');
  assert.deepEqual(await inspectMemoryFile(handle,1),{text:'',bytes:0,contentSha256:hash('')});
  await writeFile(file, 'é');
  assert.equal((await inspectMemoryFile(handle,2)).bytes,2);
  await assert.rejects(inspectMemoryFile(handle,1), fails('too-large'));
});

test('inspection does not move the current descriptor offset or close it', async t => {
  const {handle} = await fixture(t,'ABCDE');
  const bytes=Buffer.alloc(1);
  await handle.read(bytes,0,1,null);
  assert.equal(bytes.toString(),'A');
  assert.equal((await inspectMemoryFile(handle,5)).text,'ABCDE');
  await handle.read(bytes,0,1,null);
  assert.equal(bytes.toString(),'B');
  assert.equal((await handle.stat()).size,5);
});

test('invalid limits fail before attempting to read; actual large sparse file is rejected', async t => {
  const {handle,file} = await fixture(t,'synthetic');
  for (const limit of [0,-1,NaN,1.5,Infinity,MAX_NOTE_BYTES+1]) {
    await assert.rejects(inspectMemoryFile(handle,limit), fails('invalid-limit'));
  }
  const writer = await open(file,'r+');
  try {
    await writer.truncate(MAX_NOTE_BYTES+1);
    await assert.rejects(inspectMemoryFile(handle,MAX_NOTE_BYTES),fails('too-large'));
  } finally { await writer.close(); }
});

test('non-regular descriptors and closed handles fail safely', async t => {
  const {handle,dir} = await fixture(t,'sample');
  let directory: FileHandle | undefined;
  try { directory = await open(dir,'r'); } catch (error) {
    // Some platforms refuse open on directories before stat is possible.
    if (process.platform !== 'win32') throw error;
  }
  if (directory) {
    try { await assert.rejects(inspectMemoryFile(directory,1024),fails('not-regular')); }
    finally { await directory.close(); }
  }
  await handle.close();
  await assert.rejects(inspectMemoryFile(handle,1024),fails('read-failed'));
});

test('malformed UTF-8 fails rather than replacing bytes', async t => {
  const {handle,file}=await fixture(t,Buffer.from([0xc3,0x28]));
  await assert.rejects(inspectMemoryFile(handle,20),fails('invalid-utf8'));
  await writeFile(file,Buffer.from([0xef,0xbb,0xbf,0xe2,0x82]));
  await assert.rejects(inspectMemoryFile(handle,20),fails('invalid-utf8'));
});

test('stable edit preview does not write; unchanged is not a conflict', async t => {
  const {handle,file}=await fixture(t,'first revision\n');
  const original = await inspectMemoryFile(handle,128);
  const noChange = await previewMemoryEdit(handle,original.contentSha256,original.text,128);
  assert.equal(noChange.kind,'unchanged');
  const plan = await previewMemoryEdit(handle,original.contentSha256,'updated\n',128);
  assert.equal(plan.kind,'ready');
  assert.deepEqual(plan.current,original);
  assert.deepEqual(plan.proposed,{text:'updated\n', bytes:8,contentSha256:hash('updated\n')});
  assert.equal(await readFile(file,'utf8'),original.text);
});

test('two independent editors retain both versions when the expected digest is stale', async t => {
  const {handle,file} = await fixture(t,'original');
  const a = await inspectMemoryFile(handle,64);
  // A second editor has already saved bytes. The helper must not overwrite them.
  await writeFile(file,'editor A');
  const conflict = await previewMemoryEdit(handle,a.contentSha256,'editor B',64);
  assert.equal(conflict.kind,'conflict');
  assert.deepEqual(conflict.current,{text:'editor A',bytes:8,contentSha256:hash('editor A')});
  assert.deepEqual(conflict.proposed,{text:'editor B',bytes:8,contentSha256:hash('editor B')});
  assert.equal(await readFile(file,'utf8'),'editor A');
  assert.equal((await previewMemoryEdit(handle,a.contentSha256,'editor A',64)).kind,'conflict');
});

test('preview rejects ill-formed revision, proposed surrogate and oversized multibyte text', async t => {
  const {handle} = await fixture(t,'note');
  for (const digest of ['','bad',hash('note').toUpperCase(),hash('note')+'\n']) {
    await assert.rejects(previewMemoryEdit(handle,digest,'text',20),fails('invalid-revision'));
  }
  await assert.rejects(previewMemoryEdit(handle,hash('note'),'\uD800',20),fails('invalid-text'));
  await assert.rejects(previewMemoryEdit(handle,hash('note'),'ééé',5),fails('too-large'));
  await assert.rejects(previewMemoryEdit(handle,hash('note'),'012345',5),fails('too-large'));
});

// Interleave real file I/O at the read boundary to reproduce an external edit
// deterministically. No mock metadata, hash, data content or filesystem.
function interleaveRead(t: TestContext, handle: FileHandle, change:()=>Promise<void>, afterDataReads=1) {
  const originalRead = handle.read.bind(handle);
  let dataReads = 0;
  t.mock.method(handle,'read',async (buffer:Buffer,offset:number,length:number,position:number) => {
    const result = await originalRead(buffer,offset,length,position);
    if (position===0 && result.bytesRead>0 && ++dataReads===afterDataReads) await change();
    return result;
  });
}
test('observed truncate during a read rejects rather than publishing incomplete content', async t => {
  const {handle,file} = await fixture(t,'original payload');
  interleaveRead(t,handle,async()=>writeFile(file,'x'));
  await assert.rejects(inspectMemoryFile(handle,64),fails('changed'));
});
test('observed append during read is caught by the end-of-file probe', async t => {
  const {handle,file} = await fixture(t,'base');
  interleaveRead(t,handle,async()=>writeFile(file,'base plus'));
  await assert.rejects(inspectMemoryFile(handle,4),fails('changed'));
});
test('observed same-size competing edit during the second read is rejected', async t => {
  const {handle,file} = await fixture(t,'ABCD');
  interleaveRead(t,handle,async()=>writeFile(file,'WXYZ!').then(()=>writeFile(file,'WXYZ')),2);
  await assert.rejects(inspectMemoryFile(handle,64),fails('changed'));
});
test('second-read same-size write is rejected even when coarse metadata stays unchanged', async t => {
  const {handle,file} = await fixture(t,'ABCD');
  const observed=await handle.stat({bigint:true});
  // Model the timestamps a filesystem may expose until the reader releases its handle.
  // File content, the writer, and all positioned data reads remain real.
  t.mock.method(handle,'stat',async()=>observed);
  let wrote=false;
  interleaveRead(t,handle,async()=>{await writeFile(file,'WXYZ');wrote=true;},2);
  await assert.rejects(inspectMemoryFile(handle,64),fails('changed'));
  assert.equal(wrote,true);
});
test('ordinary short reads preserve byte order and report exact revision', async t => {
  const {handle}=await fixture(t,'synthetic!');
  const read=handle.read.bind(handle);
  t.mock.method(handle,'read',(buffer:Buffer,offset:number,length:number,position:number)=>
    read(buffer,offset,Math.min(length,2),position));
  assert.deepEqual(await inspectMemoryFile(handle,64),{
    text:'synthetic!',bytes:10,contentSha256:hash('synthetic!'),
  });
});
test('pathological short reads cannot produce unbounded read attempts', async t => {
  const {handle}=await fixture(t,'x'.repeat(200));
  const read=handle.read.bind(handle);
  let reads=0;
  t.mock.method(handle,'read',(buffer:Buffer,offset:number,_length:number,position:number)=>{
    ++reads;
    return read(buffer,offset,1,position);
  });
  await assert.rejects(inspectMemoryFile(handle,400),fails('read-failed'));
  assert.equal(reads,128);
});
test('write-only broker handle yields an opaque read failure', async t => {
  const {file} = await fixture(t,'unreadable through this descriptor');
  const writer = await open(file,'a');
  try { await assert.rejects(inspectMemoryFile(writer,100),fails('read-failed')); }
  finally { await writer.close(); }
});
