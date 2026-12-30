import ts from 'typescript'
import { globSync, readFileSync } from 'node:fs'

const files = globSync('{apps,packages,scripts,native}/**/*.{ts,tsx,js,jsx,mts,cts,mjs,cjs}', {
  exclude: ['**/node_modules/**', '**/dist/**', '**/coverage/**']
})
for (const file of files) {
  const source = readFileSync(file, 'utf8')
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true)
  const ranges = new Map()
  function checksHeaderCount(node) {
    if (ts.isBinaryExpression(node) && ts.isPropertyAccessExpression(node.left) &&
        node.left.name.text === 'length' && ts.isPropertyAccessExpression(node.left.expression) &&
        node.left.expression.name.text === 'rawHeaders' &&
        [ts.SyntaxKind.GreaterThanToken, ts.SyntaxKind.LessThanEqualsToken].includes(node.operatorToken.kind)) return true
    return ts.forEachChild(node, checksHeaderCount)
  }
  function visit(node) {
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
        ts.isPropertyAccessExpression(node.left) && node.left.name.text === 'maxHeadersCount') {
      const value = node.right
      const sentinel = ts.isBinaryExpression(value) && value.operatorToken.kind === ts.SyntaxKind.PlusToken &&
        ts.isNumericLiteral(value.right) && value.right.text === '1'
      if ((!sentinel && !(ts.isNumericLiteral(value) && value.text === '0')) || !checksHeaderCount(tree)) {
        const line = tree.getLineAndCharacterOfPosition(node.getStart(tree)).line + 1
        console.error(file + ':' + line + ' Check raw header count explicitly and preserve overflow with zero or limit + 1.')
        process.exitCode = 1
      }
    }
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
