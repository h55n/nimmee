// Compatibility probe for a separate, reviewed local checkout of #4. No network.
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { LocalJournal } from '../src/journal.ts'
import { FakeNoteProvider } from '../src/fake-provider.ts'

const root=resolve(process.argv[2]??'packages/contracts')
const {v1,parseVersioned,parseCommand}=await import(pathToFileURL(join(root,'v1/wire.ts')))
const {intentDigest}=await import(pathToFileURL(join(root,'v1/policy.ts')))
const examples=JSON.parse(readFileSync(join(root,'v1/examples.json'),'utf8'))
const dir=mkdtempSync(join(tmpdir(),'nimmee-wire-fixture-'))
let journal,provider
try{
  journal=new LocalJournal(join(dir,'journal.sqlite'),'w1','human')
  provider=new FakeNoteProvider(join(dir,'provider.sqlite'))
  const run=journal.create('c1','append',parseCommand(1,'append',examples.message))
  const waiting=journal.advance(run.id,provider),preview=journal.effectPreview(run.id)
  parseVersioned(v1.effect,preview)
  assert.equal(preview.intentDigest,await intentDigest(preview.intent))
  assert.equal(waiting.approval.digest,preview.intentDigest)
  assert.throws(()=>journal.decideCommand(run.id,'decide',waiting.version,waiting.approval.id,parseCommand(1,'decision',examples.decision)),/intent_mismatch/)
  const decision=parseCommand(1,'decision',{...examples.decision,intentDigest:preview.intentDigest})
  journal.decideCommand(run.id,'decide',waiting.version,waiting.approval.id,decision)
  assert.equal(journal.advance(run.id,provider).state,'succeeded');assert.equal(provider.countNotes(),1)
  const queued=journal.events().filter(e=>e.type==='run.queued');assert.equal(queued.length,2)
  for(const event of queued)parseVersioned(v1.event,event)
  console.log('PASS: shared append, exact decision mismatch/rebind, effect digest and both run.queued envelopes. Other local event types remain private.')
}finally{journal?.close();provider?.close();rmSync(dir,{recursive:true,force:true})}
