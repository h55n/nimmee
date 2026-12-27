/**
 * I-056 local note attachment preview. No file, vault, network, Markdown
 * renderer, plugin runtime, authority or send operation is implemented here.
 */
import { createHash } from 'node:crypto'

export const MAX_NOTE_PREVIEW_BYTES = 1_048_576
export type AttachmentMode = 'selection' | 'whole-note'
export type EditorPosition = Readonly<{ line: number; ch: number }>
export type EditorSelection = Readonly<{ anchor: EditorPosition; head: EditorPosition }>
/** Trusted active-editor adapter only. No workspace, file or vault APIs. */
export interface NoteEditorPort {
  listSelections(): readonly EditorSelection[]
  getSelection(): string
  getValue(): string
}
type Choice = Readonly<{
  workspaceId: string; agentId: string; mode: AttachmentMode; maxBytes: number
}>
export type NotePreviewError =
  | 'invalid-intent' | 'invalid-capture' | 'mode-mismatch' | 'selection-empty'
  | 'selection-ambiguous' | 'selection-changed' | 'selection-shape-mismatch'
  | 'empty-note' | 'content-limit' | 'invalid-text' | 'editor-read-failed'
export type NoteAttachment = Readonly<{
  contentKind: 'markdown-text'; mediaType: 'text/markdown;charset=utf-8'; untrusted: true
  text: string; byteLength: number; sha256: string
}>
export type NotePreview = Readonly<{
  status: 'review-required'; previewOnly: true; mode: AttachmentMode
  target: Readonly<{ workspaceId: string; agentId: string }>
  attachment: NoteAttachment; reviewDigest: string
}>
export type PreviewResult = NotePreview | Readonly<{
  status: 'rejected'; previewOnly: true; code: NotePreviewError; action: string
}>

const ACTION: Readonly<Record<NotePreviewError, string>> = Object.freeze({
  'invalid-intent': 'Choose a workspace, agent, attachment mode and allowed byte limit.',
  'invalid-capture': 'Capture only the data for the chosen attachment mode.',
  'mode-mismatch': 'Capture the chosen mode again. Never fall back to the whole note.',
  'selection-empty': 'Select nonempty text, or explicitly choose the whole-note action.',
  'selection-ambiguous': 'Make exactly one nonempty selection in the active editor.',
  'selection-changed': 'The selection changed during capture. Preview it again.',
  'selection-shape-mismatch': 'The selected text does not fit the reported range. Capture it again.',
  'empty-note': 'The note is empty.',
  'content-limit': 'Select less text or use a separately reviewed large-file attachment flow.',
  'invalid-text': 'Use well-formed Unicode text without unsupported control characters.',
  'editor-read-failed': 'The editor could not provide the requested text. Retry after checking the active note.'
})

class Rejection extends Error {
  readonly code: NotePreviewError
  constructor(code: NotePreviewError) { super(code); this.code = code }
}
function fail(code: NotePreviewError): never { throw new Rejection(code) }
function rejected(error: unknown, fallback: NotePreviewError): PreviewResult {
  const code = error instanceof Rejection ? error.code : fallback
  return Object.freeze({ status: 'rejected', previewOnly: true, code, action: ACTION[code] })
}
type Row = Record<string, unknown>
/** Reject extra data outright; selection callers cannot pass a full note,
 * filename, title, path, or revision as incidental metadata. Inspect keys
 * before values, and refuse accessors to avoid hidden reads.
 */
function exact(value: unknown, keys: readonly string[], code: NotePreviewError): Row {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(value))) fail(code)
  const actual = Reflect.ownKeys(value)
  if (actual.length !== keys.length || actual.some(k => typeof k !== 'string' || !keys.includes(k))) fail(code)
  // Inspect only declared fields after checking the complete shape. Never
  // retrieve descriptors or values for an unexpected full-note property.
  return Object.fromEntries(keys.map(k => {
    const descriptor = Object.getOwnPropertyDescriptor(value, k)
    if (!descriptor || !Object.hasOwn(descriptor, 'value') || !descriptor.enumerable) fail(code)
    return [k, descriptor.value]
  }))
}
function wellFormed(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i)
    if (c >= 0xD800 && c <= 0xDBFF) {
      const next = text.charCodeAt(i + 1)
      if (!(next >= 0xDC00 && next <= 0xDFFF)) return false
      i++
    } else if (c >= 0xDC00 && c <= 0xDFFF) return false
  }
  return true
}
function targetId(value: unknown): string {
  if (typeof value !== 'string' || !value.length || value.length > 256 ||
      /[\s\x00-\x1F\x7F]/u.test(value) || !wellFormed(value) ||
      Buffer.byteLength(value, 'utf8') > 256) fail('invalid-intent')
  return value
}
function parseChoice(input: unknown): Choice {
  const row = exact(input, ['workspaceId','agentId','mode','maxBytes'], 'invalid-intent')
  if (row.mode !== 'selection' && row.mode !== 'whole-note') fail('invalid-intent')
  if (typeof row.maxBytes !== 'number' || !Number.isSafeInteger(row.maxBytes) ||
      row.maxBytes < 1 || row.maxBytes > MAX_NOTE_PREVIEW_BYTES) fail('invalid-intent')
  return {
    workspaceId: targetId(row.workspaceId), agentId: targetId(row.agentId),
    mode: row.mode, maxBytes: row.maxBytes
  }
}
function position(value: unknown): EditorPosition {
  const row = exact(value, ['line','ch'], 'selection-ambiguous')
  if (typeof row.line !== 'number' || typeof row.ch !== 'number' ||
      !Number.isInteger(row.line) || !Number.isInteger(row.ch) ||
      row.line < 0 || row.ch < 0 || row.line > 2_147_483_647 || row.ch > 2_147_483_647) fail('selection-ambiguous')
  return { line: row.line, ch: row.ch }
}
function compare(a: EditorPosition, b: EditorPosition): number { return a.line - b.line || a.ch - b.ch }
function range(input: unknown): EditorSelection {
  const row = exact(input, ['anchor','head'], 'selection-ambiguous')
  const anchor = position(row.anchor), head = position(row.head)
  if (!compare(anchor, head)) fail('selection-empty')
  return { anchor, head }
}
function sameRange(a: EditorSelection, b: EditorSelection): boolean {
  return compare(a.anchor, b.anchor) === 0 && compare(a.head, b.head) === 0
}
function onlyRange(input: unknown): EditorSelection {
  if (!Array.isArray(input) || input.length !== 1) fail('selection-ambiguous')
  return range(input[0])
}
function readText(value: unknown, choice: Choice): { text: string; byteLength: number } {
  if (typeof value !== 'string') fail('invalid-capture')
  if (value.length === 0) fail(choice.mode === 'selection' ? 'selection-empty' : 'empty-note')
  if (value.length > choice.maxBytes) fail('content-limit')
  if (!wellFormed(value) || /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/u.test(value)) fail('invalid-text')
  const byteLength = Buffer.byteLength(value, 'utf8')
  if (byteLength > choice.maxBytes) fail('content-limit')
  // Preserve explicit whitespace, CRLF, Unicode normalization and Markdown.
  return { text: value, byteLength }
}
/** Positions are UTF-16 code-unit coordinates from the trusted editor.
 * Detect inconsistent ranges without reading any additional document text.
 * An editor's selected-text API remains the authority for the captured text.
 */
function checkShape(text: string, selected: EditorSelection): void {
  const [from, to] = compare(selected.anchor, selected.head) < 0
    ? [selected.anchor, selected.head] : [selected.head, selected.anchor]
  const lines = text.split(/\r\n|\n|\r/)
  if (lines.length - 1 !== to.line - from.line ||
      (from.line === to.line ? text.length !== to.ch - from.ch : lines.at(-1)!.length !== to.ch)) {
    fail('selection-shape-mismatch')
  }
}
function sha256(value: string): string { return createHash('sha256').update(value, 'utf8').digest('hex') }

function build(choice: Choice, captured: unknown): NotePreview {
  if (!captured || typeof captured !== 'object' || Array.isArray(captured)) fail('invalid-capture')
  const kind = Object.getOwnPropertyDescriptor(captured, 'kind')
  if (!kind || !Object.hasOwn(kind, 'value') || (kind.value !== 'selection' && kind.value !== 'whole-note')) fail('invalid-capture')
  if (kind.value !== choice.mode) fail('mode-mismatch')
  let data: { text: string; byteLength: number }
  if (choice.mode === 'selection') {
    const selected = exact(captured, ['kind','selectedText','anchor','head'], 'invalid-capture')
    const selectedRange = range({ anchor: selected.anchor, head: selected.head })
    data = readText(selected.selectedText, choice)
    checkShape(data.text, selectedRange)
  } else {
    const whole = exact(captured, ['kind','noteText'], 'invalid-capture')
    data = readText(whole.noteText, choice)
  }
  const target = Object.freeze({ workspaceId: choice.workspaceId, agentId: choice.agentId })
  const attachment: NoteAttachment = Object.freeze({
    contentKind: 'markdown-text', mediaType: 'text/markdown;charset=utf-8', untrusted: true,
    text: data.text, byteLength: data.byteLength, sha256: sha256(data.text)
  })
  // Bind only the payload and chosen target/mode. Never hash a full note or
  // include positions/title/path in selection mode, even as preview metadata.
  const reviewDigest = sha256(JSON.stringify([
    'nimmee-note-review-v1', target.workspaceId, target.agentId, choice.mode,
    attachment.contentKind, attachment.mediaType, attachment.byteLength, attachment.sha256
  ]))
  return Object.freeze({
    status: 'review-required', previewOnly: true, mode: choice.mode, target, attachment, reviewDigest
  })
}

/** Pure entry point when the editor already captured the selected text or
 * when the user explicitly requested the whole note. No implicit fallback.
 */
export function previewNoteAttachment(choice: unknown, captured: unknown): PreviewResult {
  try { return build(parseChoice(choice), captured) } catch (error) { return rejected(error, 'invalid-capture') }
}

/** Representative Obsidian Editor adapter seam. In selected mode the whole
 * note method must never be called, even if selection validation/read fails.
 * The call is synchronous; check positions again before returning a preview.
 */
export function previewFromNoteEditor(intent: unknown, editor: NoteEditorPort): PreviewResult {
  let choice: Choice
  try { choice = parseChoice(intent) } catch (error) { return rejected(error, 'invalid-intent') }
  try {
    if (choice.mode === 'whole-note') return build(choice, { kind: 'whole-note', noteText: editor.getValue() })
    const before = onlyRange(editor.listSelections())
    const selectedText = editor.getSelection()
    let after: EditorSelection
    try { after = onlyRange(editor.listSelections()) } catch { return rejected(new Rejection('selection-changed'), 'selection-changed') }
    if (!sameRange(before, after)) fail('selection-changed')
    return build(choice, { kind: 'selection', selectedText, anchor: before.anchor, head: before.head })
  } catch (error) { return rejected(error, 'editor-read-failed') }
}

/** A private change detector, not proof of human approval or authorization.
 * Rebuild from a fresh capture and compare the exact candidate payload only.
 * The host still must verify the current agent/workspace and user intent.
 */
export function matchesReviewedNote(reviewedDigest: unknown, intent: unknown, freshCapture: unknown): boolean {
  if (typeof reviewedDigest !== 'string' || !/^[a-f0-9]{64}$/.test(reviewedDigest)) return false
  const fresh = previewNoteAttachment(intent, freshCapture)
  return fresh.status === 'review-required' && fresh.reviewDigest === reviewedDigest
}
