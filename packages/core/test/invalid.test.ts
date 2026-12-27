import test from 'node:test'
import assert from 'node:assert/strict'
import {admit, type Plan} from '../src/budget.ts'

test('unknown plan from an untyped caller fails closed', () => {
  for (const plan of ['constructor', 'fake', '__proto__']) {
    assert.throws(() => admit({plan:plan as Plan, weeklyUsed:0, monthlyUsed:0}, 100), RangeError)
  }
})
