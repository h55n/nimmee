import {admit, estimateMicroUsd, weeklyWindow} from '../../packages/core/src/budget.ts'
import {selectContext} from '../../packages/core/src/context.ts'

const cost = estimateMicroUsd([
  {units:5000, microUsdPerMillionUnits:300000},
  {units:500, microUsdPerMillionUnits:1200000},
])
const context = selectContext([
  {id:'current_request',score:100,tokens:300},
  {id:'project_notes',score:80,tokens:750},
  {id:'old_transcript',score:20,tokens:9000},
], 2000)
console.log({
  mode:'offline simulation',
  context,
  estimatedMicroUsd:cost,
  fresh:admit({plan:'free',weeklyUsed:0,monthlyUsed:0},cost),
  nearLimit:admit({plan:'free',weeklyUsed:49000,monthlyUsed:49000},cost),
  weeklyReset:new Date(weeklyWindow(Date.now()).endMs).toISOString(),
})
