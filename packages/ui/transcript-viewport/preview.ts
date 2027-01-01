import { mountTranscriptViewport } from './view.ts'
import type { VisibleMessage } from './model.ts'

function select(id: string) {
  const element = document.getElementById(id)
  if (!element) throw new Error('Missing local preview element.')
  return element
}
const widget = mountTranscriptViewport(select('transcript'))
let thread = 'A'
let snapshot: VisibleMessage[] = []
let publish = widget.activate()
let retired: ((rows: VisibleMessage[]) => boolean) | undefined

function load() {
  snapshot = Array.from({ length: 26 }, (_, i) => ({
    id: String(i + 1),
    text: `${thread} · Sample ${i + 1}: A fictional conversation note for layout and reading tests.`,
  }))
  publish(snapshot)
}
load()
select('append').addEventListener('click', () => {
  const n = snapshot.length + 1
  snapshot = [...snapshot, { id: String(n), text: `${thread} · New sample ${n}: <img src="/not-an-image"> remains literal.` }]
  publish(snapshot)
})
select('expand').addEventListener('click', () => {
  snapshot = snapshot.map((row, i) => i === 2 ? { ...row, text: row.text + '\nExtra sample detail.'.repeat(10) } : row)
  publish(snapshot)
})
select('switch').addEventListener('click', () => {
  retired = publish
  publish = widget.activate()
  thread = thread === 'A' ? 'B' : 'A'
  load()
})
select('stale').addEventListener('click', () => {
  retired?.([{ id: 'retired', text: 'Retired scope sample must never appear.' }])
})
