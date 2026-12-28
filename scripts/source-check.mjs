import ts from 'typescript'
import { globSync, readFileSync } from 'node:fs'

const files = globSync('{apps,packages,scripts,native}/**/*.{ts,tsx,js,jsx,mts,cts,mjs,cjs}', {
  exclude: ['**/node_modules/**', '**/dist/**', '**/coverage/**']
})
for (const file of files) {
  const source = readFileSync(file, 'utf8')
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true)
  const ranges = new Map()
  function visit(node) {
    for (const range of [...ts.getLeadingCommentRanges(source, node.pos) ?? [],
                         ...ts.getTrailingCommentRanges(source, node.end) ?? []]) {
      ranges.set(range.pos, range.end)
    }
    for (const child of node.getChildren(tree)) visit(child)
  }
  visit(tree)
  for (const [start,end] of ranges) {
    const comment = source.slice(start,end)
    const suppression = /@ts-(?:ignore|expect-error|nocheck)\b|\b(?:eslint|tslint)-disable\b|\bbiome-ignore\b|\b(?:istanbul|c8|v8|node:coverage)\s+ignore\b/i.test(comment)
    const notice = /^\/(?:\/|\*+!?)\s*(?:copyright\b|SPDX-License-Identifier:|@license\b)/i.test(comment)
    if (!suppression && (/https?:\/\/[^\s*]+/i.test(comment) || notice)) continue
    const line = tree.getLineAndCharacterOfPosition(start).line + 1
    console.error(file + ':' + line + ' Remove the comment or cite the external constraint.')
    process.exitCode = 1
  }
}
