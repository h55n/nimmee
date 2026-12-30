import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

test('discover nested sources and reject suppressions even with a URL or license', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'nimmee-source-'))
  const run = () => spawnSync(process.execPath, [fileURLToPath(new URL('./source-check.mjs', import.meta.url))], { cwd, encoding: 'utf8' })
  const put = (name, text) => {
    mkdirSync(join(cwd, name, '..'), { recursive: true })
    writeFileSync(join(cwd, name), text)
  }
  put('apps/x/safe.ts', 'const s = "// @ts-ignore"\n// https://nodejs.org/api/fs.html\n')
  put('packages/x/license.js', '/* SPDX-License-Identifier: MIT */')
  put('apps/x/node_modules/x/third.js', '// ignored dependency')
  put('apps/x/count.ts', 'server.maxHeadersCount = 0; if (req.rawHeaders.length > 48) deny()')
  put('apps/x/sentinel.ts', 'server.maxHeadersCount = limit + 1; if (req.rawHeaders.length > 2 * limit) deny()')
  assert.equal(run().status, 0)
  put('apps/x/truncated.ts', 'server.maxHeadersCount = 24; if (req.rawHeaders.length > 48) deny()')
  put('apps/x/unbounded.ts', 'server.maxHeadersCount = 0; const decoy = "req.rawHeaders.length > 48"')
  put('apps/x/a.ts', '// @ts-ignore https://example.org\nlet a = 0')
  put('packages/x/b.tsx', '/* @ts-expect-error @license */\nlet b = 0')
  put('native/x/c.mjs', 'let c = 0 // eslint-disable-line https://example.org')
  put('scripts/x/d.cts', '// ordinary unreferenced comment')
  const result = run()
  assert.equal(result.status, 1)
  for (const name of ['a.ts','b.tsx','c.mjs','d.cts','truncated.ts','unbounded.ts']) assert.ok(result.stderr.includes(name + ':1 '), result.stderr)
})
