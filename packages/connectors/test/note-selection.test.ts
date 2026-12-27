import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'
import {
  MAX_NOTE_PREVIEW_BYTES, matchesReviewedNote, previewFromNoteEditor, previewNoteAttachment,
  type EditorPosition, type EditorSelection, type NoteEditorPort, type NotePreview, type NotePreviewError, type PreviewResult
} from '../src/note-selection.ts'

const selected = { workspaceId: 'workspace-1', agentId: 'agent-1', mode: 'selection', maxBytes: 4096 } as const
const whole = { ...selected, mode: 'whole-note' } as const
const capture = (text: string, anchor: EditorPosition = {line:0,ch:0},
  head: EditorPosition = {line:anchor.line,ch:anchor.ch+text.length}) =>
  ({ kind: 'selection', selectedText: text, anchor, head })
function ready(result: PreviewResult): NotePreview {
  assert.equal(result.status, 'review-required')
  assert.equal(result.previewOnly, true)
  return result
}
function reject(result: PreviewResult, code: NotePreviewError) {
  assert.equal(result.status, 'rejected')
  assert.equal(result.code, code)
  assert.equal('attachment' in result, false)
  assert.equal(result.previewOnly, true)
  return result
}
/** Representative synthetic editor: its private document is never supplied
 * to the helper. Obsidian's Editor exposes the same three retrieval methods.
 */
class FixtureEditor implements NoteEditorPort {
  readonly #note: string
  readonly #selection: EditorSelection
  reads = { selected: 0, whole: 0, ranges: 0 }
  constructor(note: string, selection: EditorSelection) { this.#note = note; this.#selection = selection }
  listSelections(): readonly EditorSelection[] { this.reads.ranges++; return [this.#selection] }
  getSelection(): string {
    this.reads.selected++
    // Fixture supports LF and CRLF Markdown, deriving exact UTF-16 offsets.
    const offset = (pos: EditorPosition): number => {
      const lines = [...this.#note.matchAll(/\r\n|\n|\r/g)]
      const beginning = pos.line === 0 ? 0 : lines[pos.line-1].index! + lines[pos.line-1][0].length
      return beginning + pos.ch
    }
    const [a, b] = [offset(this.#selection.anchor), offset(this.#selection.head)].sort((x,y)=>x-y)
    return this.#note.slice(a,b)
  }
  getValue(): string { this.reads.whole++; return this.#note }
}

test('I-056 selection adapter does not read the whole note; exact private payload only', () => {
  const markerA = 'UNSELECTED_BEFORE_17'
  const markerB = 'UNSELECTED_AFTER_42'
  const wanted = 'share only ये words 🙂'
  const source = markerA + wanted + markerB
  const editor = new FixtureEditor(source, {
    anchor:{line:0,ch:markerA.length}, head:{line:0,ch:markerA.length+wanted.length}
  })
  const r = ready(previewFromNoteEditor(selected, editor))
  assert.deepEqual(editor.reads, { selected:1, whole:0, ranges:2 })
  assert.deepEqual(Object.keys(r).sort(), ['attachment','mode','previewOnly','reviewDigest','status','target'])
  assert.deepEqual(r.target, {workspaceId:selected.workspaceId,agentId:selected.agentId})
  assert.equal(r.attachment.text,wanted)
  assert.equal(r.attachment.byteLength,Buffer.byteLength(wanted))
  assert.equal(r.attachment.sha256,createHash('sha256').update(wanted).digest('hex'))
  const serialized = JSON.stringify(r)
  assert.ok(!serialized.includes(markerA) && !serialized.includes(markerB))
  assert.ok(!serialized.includes(createHash('sha256').update(source).digest('hex')))
  assert.equal('anchor' in r, false)
  assert.equal('fullNote' in r.attachment, false)
  assert.equal('filename' in r.attachment, false)
})

test('selected digest cannot reveal or depend on data outside selected text', () => {
  const wanted = 'same exact selection'
  const a = new FixtureEditor('before ' + wanted + ' after', {
    anchor:{line:0,ch:7},head:{line:0,ch:7+wanted.length}
  })
  const b = new FixtureEditor('another note\r\n' + wanted + '\r\nprivate footer', {
    anchor:{line:1,ch:0},head:{line:1,ch:wanted.length}
  })
  assert.deepEqual(ready(previewFromNoteEditor(selected,a)),ready(previewFromNoteEditor(selected,b)))
  assert.equal(a.reads.whole+b.reads.whole,0)
})

test('backward range, CRLF and UTF-16 emoji positions preserve byte-exact selected text', () => {
  const one = 'ignore🙂 '; const two = 'selected e\u0301🙂'; const three = 'हिंदी selected'; const after = ' IGNORE_THIS'
  const source = one+two+'\r\n'+three+after
  const editor = new FixtureEditor(source, {
    anchor:{line:1,ch:three.length},head:{line:0,ch:one.length}
  })
  const r = ready(previewFromNoteEditor(selected,editor))
  assert.equal(r.attachment.text,two+'\r\n'+three)
  assert.equal(editor.reads.whole,0)
  assert.equal(r.attachment.byteLength,Buffer.byteLength(two+'\r\n'+three))
  assert.ok(!JSON.stringify(r).includes('IGNORE_THIS'))
})

test('explicit whole mode reads once and does not inspect selection', () => {
  const source = '# Whole note\r\nAll text including **markdown**.'
  const editor = new FixtureEditor(source, {anchor:{line:0,ch:0},head:{line:0,ch:0}})
  const preview = ready(previewFromNoteEditor(whole,editor))
  assert.deepEqual(editor.reads, {selected:0,whole:1,ranges:0})
  assert.equal(preview.mode,'whole-note')
  assert.equal(preview.attachment.text,source)
  assert.notEqual(preview.reviewDigest,ready(previewNoteAttachment(selected,capture(source,{line:0,ch:0},{line:1,ch:source.split('\r\n')[1].length}))).reviewDigest)
})

test('strict capture fields prohibit incidental full note, filepath, revision, or hidden getter', () => {
  let getterReads = 0
  const bad = {...capture('selected'), noteText:'PRIVATE_NOTE_CONTENT', filePath:'private/filename.md', noteRevision:'private-revision'}
  const r = reject(previewNoteAttachment(selected,bad),'invalid-capture')
  assert.ok(!JSON.stringify(r).includes('PRIVATE_NOTE_CONTENT'))
  const accessor = {kind:'selection',anchor:{line:0,ch:0},head:{line:0,ch:1},
    get selectedText(){ getterReads++; return 'x' }}
  reject(previewNoteAttachment(selected,accessor),'invalid-capture')
  assert.equal(getterReads,0)
  const hidden = Object.defineProperty(capture('selected'),'unexpected',{value:'hidden',enumerable:false})
  reject(previewNoteAttachment(selected,hidden),'invalid-capture')
  const symbol = {...capture('selected'), [Symbol('extra')]: 'hidden'}
  reject(previewNoteAttachment(selected,symbol),'invalid-capture')
})

test('empty and multiple selections are rejected before any text read', () => {
  let selectedReads = 0, wholeReads = 0
  const editor: NoteEditorPort = {
    listSelections:()=>[{anchor:{line:0,ch:0},head:{line:0,ch:0}}],
    getSelection:()=>{selectedReads++; return 'no'},
    getValue:()=>{wholeReads++; return 'unsafe'}
  }
  reject(previewFromNoteEditor(selected,editor),'selection-empty')
  editor.listSelections=()=>[]
  reject(previewFromNoteEditor(selected,editor),'selection-ambiguous')
  editor.listSelections=()=>[
    {anchor:{line:0,ch:0},head:{line:0,ch:1}},
    {anchor:{line:1,ch:0},head:{line:1,ch:1}}
  ]
  reject(previewFromNoteEditor(selected,editor),'selection-ambiguous')
  assert.equal(selectedReads,0)
  assert.equal(wholeReads,0)
})

test('selection movement and text/range mismatch fail closed, never a whole-note fallback', () => {
  let reads=0, wholeReads=0
  const editor: NoteEditorPort = {
    listSelections:()=>[{anchor:{line:0,ch:reads++},head:{line:0,ch:reads+2}}],
    getSelection:()=> 'abc',
    getValue:()=>{wholeReads++; return 'unselected'}
  }
  reject(previewFromNoteEditor(selected,editor),'selection-changed')
  assert.equal(wholeReads,0)
  reject(previewNoteAttachment(selected,capture('too much',{line:0,ch:3},{line:0,ch:4})),'selection-shape-mismatch')
  reject(previewNoteAttachment(selected,capture('one\nsecond',{line:0,ch:0},{line:0,ch:10})),'selection-shape-mismatch')
  reject(previewNoteAttachment(selected,capture('one\nsecond',{line:0,ch:0},{line:1,ch:5})),'selection-shape-mismatch')
  reject(previewNoteAttachment(selected,capture('x',{line:-1,ch:0},{line:0,ch:1})),'selection-ambiguous')
  reject(previewNoteAttachment(selected,capture('x',{line:0,ch:0.5},{line:0,ch:1})),'selection-ambiguous')
})

test('invalid mode, recipient, bytes or capture cannot trigger a read', () => {
  let called=0
  const editor: NoteEditorPort = {
    listSelections:()=>{called++; return []}, getSelection:()=>{called++; return 'x'},
    getValue:()=>{called++; return 'whole'}
  }
  for (const choice of [{...selected,mode:'auto'},{...selected,agentId:''},{...selected,workspaceId:'contains spaces'},
    {...selected,maxBytes:0},{...selected,maxBytes:4096.5},{...selected,maxBytes:MAX_NOTE_PREVIEW_BYTES+1},
    {...selected, unknown:true}, null]) reject(previewFromNoteEditor(choice,editor),'invalid-intent')
  assert.equal(called,0)
  reject(previewNoteAttachment(selected,{kind:'whole-note',noteText:'unselected'}),'mode-mismatch')
  reject(previewNoteAttachment(whole,capture('selected')),'mode-mismatch')
  reject(previewNoteAttachment(selected,null),'invalid-capture')
  reject(previewNoteAttachment(whole,{kind:'whole-note',noteText:''}),'empty-note')
})

test('invalid or oversized Unicode rejects without truncating, while exact limit and whitespace pass', () => {
  const wanted = '🙂हिंदी'
  const bytes = Buffer.byteLength(wanted)
  assert.equal(ready(previewNoteAttachment({...selected,maxBytes:bytes},capture(wanted))).attachment.byteLength,bytes)
  reject(previewNoteAttachment({...selected,maxBytes:bytes-1},capture(wanted)),'content-limit')
  reject(previewNoteAttachment({...whole,maxBytes:8},{kind:'whole-note',noteText:'x'.repeat(9)}),'content-limit')
  reject(previewNoteAttachment(selected,capture('\ud83d')),'invalid-text')
  reject(previewNoteAttachment(selected,capture('\ude42')),'invalid-text')
  reject(previewNoteAttachment(selected,capture('x\u0000y')),'invalid-text')
  assert.equal(ready(previewNoteAttachment(selected,capture(' \t '))).attachment.text,' \t ')
  const malformed = '\ud83d' + 'x'
  reject(previewNoteAttachment(whole,{kind:'whole-note',noteText:malformed}),'invalid-text')
})

test('exact recipient, content and mode changes require new review; comparison is not authorization', () => {
  const original=capture('same')
  const r=ready(previewNoteAttachment(selected,original))
  assert.ok(matchesReviewedNote(r.reviewDigest,selected,original))
  assert.ok(!matchesReviewedNote(r.reviewDigest,{...selected,agentId:'agent-2'},original))
  assert.ok(!matchesReviewedNote(r.reviewDigest,{...selected,workspaceId:'workspace-2'},original))
  assert.ok(!matchesReviewedNote(r.reviewDigest,selected,capture('diff')))
  assert.ok(!matchesReviewedNote(r.reviewDigest,whole,{kind:'whole-note',noteText:'same'}))
  assert.ok(!matchesReviewedNote('fake',selected,original))
  assert.ok(!matchesReviewedNote(r.reviewDigest,{...selected,maxBytes:3},original))
  assert.equal('authorized' in r,false)
  assert.equal('submitted' in r,false)
})

test('editor exceptions containing private values are redacted; no fallback after failed read', () => {
  let wholeReads=0
  const editor: NoteEditorPort = {
    listSelections:()=>[{anchor:{line:0,ch:0},head:{line:0,ch:1}}],
    getSelection:()=>{throw new Error('PRIVATE_NOTE_PATH_OR_CONTENT')},
    getValue:()=>{wholeReads++; return 'unselected'}
  }
  const r=reject(previewFromNoteEditor(selected,editor),'editor-read-failed')
  assert.ok(!JSON.stringify(r).includes('PRIVATE_NOTE_PATH_OR_CONTENT'))
  assert.equal(wholeReads,0)
  editor.listSelections=()=>{throw new Error('PRIVATE_CONTEXT')}
  const other=reject(previewFromNoteEditor(selected,editor),'editor-read-failed')
  assert.ok(!JSON.stringify(other).includes('PRIVATE_CONTEXT'))
  assert.equal(wholeReads,0)
})

test('selected Markdown remains inert untrusted content; no transclusion or HTML rendering', () => {
  const input = '<script>not-executed</script> ![[private-image.png]] [external](https://example.invalid)'
  const r=ready(previewNoteAttachment(selected,capture(input)))
  assert.deepEqual(r.attachment, {
    contentKind:'markdown-text',mediaType:'text/markdown;charset=utf-8',untrusted:true,text:input,
    byteLength:Buffer.byteLength(input),sha256:createHash('sha256').update(input).digest('hex')
  })
  assert.ok(Object.isFrozen(r)&&Object.isFrozen(r.attachment)&&Object.isFrozen(r.target))
})

test('an extra accessor for full-note content is not evaluated even on rejected capture', () => {
  let privateReads = 0
  const bad = { ...capture('selected'), get noteText() { privateReads++; throw new Error('private') } }
  reject(previewNoteAttachment(selected,bad),'invalid-capture')
  assert.equal(privateReads,0)
  const kind = { get kind() { privateReads++; return 'selection' }, selectedText:'selected',
    anchor:{line:0,ch:0},head:{line:0,ch:8} }
  reject(previewNoteAttachment(selected,kind),'invalid-capture')
  assert.equal(privateReads,0)
})
test('a selection becoming empty or unreadable during capture rejects its transient text', () => {
  let count=0, wholeReads=0
  const editor: NoteEditorPort = {
    listSelections:()=> count++ === 0 ? [{anchor:{line:0,ch:0},head:{line:0,ch:16}}] : [],
    getSelection:()=> 'TRANSIENT_MARKER',
    getValue:()=> { wholeReads++; return 'FULL_NOTE_MARKER' }
  }
  const result=reject(previewFromNoteEditor(selected,editor),'selection-changed')
  assert.equal(wholeReads,0)
  assert.ok(!JSON.stringify(result).includes('TRANSIENT_MARKER'))
})
test('hard private-preview ceiling is exact, never a silent truncation', () => {
  const boundary = 'x'.repeat(MAX_NOTE_PREVIEW_BYTES)
  const choice = {...whole,maxBytes:MAX_NOTE_PREVIEW_BYTES}
  assert.equal(ready(previewNoteAttachment(choice,{kind:'whole-note',noteText:boundary})).attachment.byteLength,MAX_NOTE_PREVIEW_BYTES)
  reject(previewNoteAttachment(choice,{kind:'whole-note',noteText:boundary+'x'}),'content-limit')
})
