import assert from 'node:assert/strict'
import { test } from 'node:test'
import { copyVisibleMessages, unseenVisibleMessages } from './model.ts'

const rows = (...ids: string[]) => ids.map(id => ({id, text:id}))

test('visible snapshot is bounded, copied and exactly unique', () => {
  const initial = rows('one')
  const copy = copyVisibleMessages(initial)
  initial[0].text = 'changed'
  assert.deepEqual(copy, rows('one'))
  assert.equal(copyVisibleMessages(rows('one','one')), null)
  assert.equal(copyVisibleMessages(rows('')), null)
  assert.equal(copyVisibleMessages(Array.from({length: 501}, (_, i) => ({id:String(i), text:''}))), null)
  assert.equal(copyVisibleMessages([{id:'one', text:'a'.repeat(32_769)}]), null)
})

test('only trailing arrivals and still-visible unseen rows count', () => {
  const previous = rows('a', 'b', 'c')
  const next = rows('older','a','b','c','new')
  const result = unseenVisibleMessages(previous, next, new Set(['c','removed']))
  assert.deepEqual([...result], ['c','new'])
  assert.deepEqual([...unseenVisibleMessages(next, next, result)], ['c','new'])
  assert.deepEqual([...unseenVisibleMessages(next, rows('a','b'), result)], [])
})

test('edits and replacement without overlap do not invent an unseen count', () => {
  const previous = rows('a','b')
  assert.equal(unseenVisibleMessages(previous, [{id:'a',text:'expanded'},...rows('b')],new Set()).size, 0)
  assert.equal(unseenVisibleMessages(previous, rows('c','d'), new Set()).size, 0)
})

test('malformed snapshot accessors are never evaluated', () => {
  let calls = 0
  const row = { id: 'sample', get text() { calls++; return 'synthetic' } }
  assert.equal(copyVisibleMessages([row]), null)
  assert.equal(calls, 0)
  const array = rows('sample')
  Object.defineProperty(array, 0, { get() { calls++; return row } })
  assert.equal(copyVisibleMessages(array), null)
  assert.equal(calls, 0)
  const broken = new Proxy(rows('broken'), {
    getOwnPropertyDescriptor() { throw new Error('malformed descriptor') },
  })
  assert.equal(copyVisibleMessages(broken), null)
})
