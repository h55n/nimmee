import test from 'node:test'
import assert from 'node:assert/strict'
import {selectContext} from '../src/context.ts'

const a = {id:'a', score:3, tokens:2}
const b = {...a, id:'B'}
test('context selection skips oversize items and resolves ties by ASCII id', () => {
  const items = [a,b,{id:'c',score:4,tokens:10}]
  assert.deepEqual(selectContext(items,3),['B'])
  assert.deepEqual(selectContext([...items].reverse(),4),['B','a'])
  assert.deepEqual(selectContext(items,0),[])
})
test('reject ambiguous identifiers, overflow and invalid costs', () => {
  assert.throws(()=>selectContext([a,a],1))
  assert.throws(()=>selectContext([{...b,id:'é'}],1))
  assert.throws(()=>selectContext([a],2**31))
  assert.throws(()=>selectContext([{...a,tokens:-1}],1))
  assert.throws(()=>selectContext(Array(4097).fill(a),1))
})
