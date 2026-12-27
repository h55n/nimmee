import {readFileSync} from 'node:fs'
const ids = new Set()
for (const [area,prefix] of Object.entries({desktop:'D',agents:'A',integrations:'I'})) {
  const spec = readFileSync('docs/features-'+area+'.md','utf8')
  const checks = spec.split(/\r?\n/).filter(line=>/^- \[[ xX]\]/.test(line))
  if (!checks.length) throw Error('Empty catalog: '+area)
  for (const check of checks) {
    const id = check.match(/^- \[[ xX]\] (?:\*\*)?([ADI]-\d{3})\b/)?.[1]
    if (!id || !id.startsWith(prefix) || ids.has(id)) throw Error('Invalid or duplicate ID: '+check)
    ids.add(id)
  }
  console.log(area,checks.length)
}
console.log(ids.size,'catalog checks indexed')
const catalog = readFileSync('docs/catalog.md','utf8')
const plugins = [...catalog.matchAll(/^\| (I-002-\d{3}) \| `([^`]+)` \|/gm)]
if (plugins.length !== 269 || [1,2].some(i=>new Set(plugins.map(row=>row[i])).size !== plugins.length)) {
  throw Error('Missing or duplicate plugin identifiers')
}
console.log(plugins.length,'plugin records indexed')
