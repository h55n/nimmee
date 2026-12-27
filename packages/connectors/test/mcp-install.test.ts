import assert from 'node:assert/strict'
import test from 'node:test'
import { parseMcpInstallPreview as parse, type DiagnosticCode, type McpInstallPreview, type StdioPreview } from '../src/mcp-install.ts'

function valid(input: string, status: 'review-required' | 'blocked' = 'review-required') {
  const result = parse(input)
  assert.equal(result.status, status)
  assert.equal(result.previewOnly, true)
  return result
}
function reject(input: unknown, code?: DiagnosticCode): McpInstallPreview {
  const result = parse(input)
  assert.equal(result.status, 'rejected')
  assert.equal(result.previewOnly, true)
  assert.equal('candidates' in result, false)
  if (code) assert.equal(result.diagnostics[0].code, code)
  return result
}
function blocked(input: string, code: DiagnosticCode) {
  const result = valid(input, 'blocked')
  assert.ok(result.diagnostics.some(d => d.code === code))
  return result
}
const ref = '$' + '{env:EXAMPLE_TOKEN}'
const plainRef = '$' + '{EXAMPLE_TOKEN}'

test('I-047 direct HTTPS URL and explicitly reviewed literal loopback HTTP', () => {
  const result = valid('https://Example.invalid:443/mcp')
  assert.deepEqual(result.candidates[0], {
    name: 'mcp', transport: 'streamable-http', url: 'https://example.invalid/mcp',
    loopback: false, headers: {}, references: []
  })
  assert.ok(result.diagnostics.some(d => d.code === 'destination-review'))
  for (const url of ['http://localhost:9999/mcp', 'http://127.0.0.1:9000/mcp', 'http://[::1]:8000/mcp']) {
    const result = valid(url)
    const c = result.candidates[0]
    assert.ok(c.transport !== 'stdio' && c.loopback)
    assert.ok(result.diagnostics.some(d => d.code === 'loopback-review'))
  }
})
test('I-047 bare command, quoted argv and valid Windows path are inert', () => {
  const c = valid('node "a folder/server.js" --flag').candidates[0]
  assert.deepEqual(c, { transport: 'stdio', name: 'mcp', command: 'node',
    args: ['a folder/server.js', '--flag'], env: {}, package: null, references: [] })
  const win = valid('"C:\\Program Files\\nodejs\\node.exe" "C:\\Users\\Example\\my server.js"').candidates[0]
  assert.ok(win.transport === 'stdio')
  assert.equal(win.command, 'C:\\Program Files\\nodejs\\node.exe')
  assert.deepEqual(win.args, ['C:\\Users\\Example\\my server.js'])
  const literal = valid(JSON.stringify({ command: 'node', args: ['script.js', ''] })).candidates[0]
  assert.ok(literal.transport === 'stdio' && literal.args[1] === '')
  assert.ok(Object.isFrozen(literal) && Object.isFrozen(literal.args))
})
test('I-047 direct and multiple named JSON alternatives; declare legacy SSE explicitly', () => {
  const s = JSON.stringify({ mcpServers: {
    local: { type: 'stdio', command: 'python', args: ['server.py'] },
    remote: { type: 'http', url: 'https://service.invalid/mcp' },
    legacy: { transport: 'sse', url: 'https://service.invalid/sse' }
  } })
  const result = valid(s)
  assert.deepEqual(result.candidates.map(c => [c.name, c.transport]), [
    ['local','stdio'],['remote','streamable-http'],['legacy','sse']
  ])
  assert.equal(valid(JSON.stringify({servers: { test: { command: 'node' } }})).candidates[0].name, 'test')
  assert.equal(valid(JSON.stringify({url: 'https://example.invalid/mcp', transport: 'streamable-http'})).candidates[0].transport, 'streamable-http')
})
test('I-047 package launchers pin exact versions; no installer runs', () => {
  for (const [input, registry, name, version] of [
    ['npx -y @test/mcp@1.2.3 --mode local','npm','@test/mcp','1.2.3'],
    ['npm exec -- test-mcp@1.2.3','npm','test-mcp','1.2.3'],
    ['pnpm dlx test-mcp@2.0.1-beta.1','npm','test-mcp','2.0.1-beta.1'],
    ['yarn dlx test-mcp@1.2.3','npm','test-mcp','1.2.3'],
    ['bunx test-mcp@1.2.3','npm','test-mcp','1.2.3'],
    ['uvx test-mcp==1.2.3','pypi','test-mcp','1.2.3'],
    ['pipx run test-mcp==1.2.3','pypi','test-mcp','1.2.3'],
  ]) {
    const r = valid(input)
    assert.deepEqual((r.candidates[0] as StdioPreview).package, { registry, name, version })
    assert.ok(r.diagnostics.some(d => d.code === 'package-review'))
  }
  for (const input of ['npx @test/mcp','npm exec -- test-mcp@latest','pnpm dlx test-mcp@^1.2.3','uvx test-mcp']) {
    const r = blocked(input, 'package-unpinned')
    assert.equal((r.candidates[0] as StdioPreview).package?.version, null)
  }
})
test('unresolved references are flagged, not substituted or exposed via diagnostic values', () => {
  const json = JSON.stringify({ command: 'node', args: ['--token', ref, './server.js'], env: { EXAMPLE_TOKEN: plainRef } })
  const result = blocked(json, 'unresolved-variable')
  const c = result.candidates[0]
  assert.ok(c.transport === 'stdio')
  assert.deepEqual(c.references.map(ref => ref.names), [['EXAMPLE_TOKEN'],['EXAMPLE_TOKEN']])
  assert.equal(c.env.EXAMPLE_TOKEN, plainRef)
  assert.equal(typeof c.env.EXAMPLE_TOKEN, 'string')
  assert.ok(Object.isFrozen(c.env) && Object.isFrozen(c.references))
  const remote = blocked(JSON.stringify({url:'https://api.invalid/mcp', headers: { Authorization: 'Bearer ' + ref }}), 'unresolved-variable').candidates[0]
  assert.ok(remote.transport !== 'stdio' && remote.headers.Authorization === 'Bearer ' + ref)
  for (const value of ['%EXAMPLE_TOKEN%', '$EXAMPLE_TOKEN', '<EXAMPLE_TOKEN>', '{{ EXAMPLE_TOKEN }}', 'YOUR_API_KEY', 'CHANGEME']) {
    blocked(JSON.stringify({command:'node', env:{EXAMPLE_TOKEN: value}}), 'unresolved-variable')
  }
  reject('https://' + plainRef + '.invalid/mcp', 'unresolved-variable')
})
test('bad URL destinations, codes and credentials are refused without echoing raw input', () => {
  for (const url of [
    'http://public.invalid/mcp',
    'https://user:synthetic@example.invalid/mcp',
    'https://@example.invalid/mcp',
    'https://example.invalid/mcp?opaque=synthetic',
    'https://example.invalid/mcp#secret',
    'https://example.invalid/mcp?',
    'https://example.invalid/encoded%0a',
    'https://example.invalid/encoded%3f',
    'https://example.invalid\\mcp',
    'https://example.invalid:0/mcp',
    'https://192.168.1.2/mcp',
    'https://[fc00::9]/mcp',
    'http://127.1:8080/mcp',
    'http://0x7f000001:8080/mcp',
    'https://localhost./mcp',
    'https://my-server/mcp',
    'https://secret.internal/mcp',
    'file:///tmp/mcp',
    'ftp://example.invalid/mcp',
    'javascript:alert(1)',
  ]) reject(url, 'unsafe-url')
})
test('known literal credentials and unexpected config fields never become a preview', () => {
  const literal = 'synthetic-sensitive-value'
  const inputs = [
    JSON.stringify({command:'node',env:{TOKEN:literal}}),
    JSON.stringify({url:'https://example.invalid/mcp',headers:{Authorization:'Bearer ' + literal}}),
    JSON.stringify({url:'https://example.invalid/mcp',headers:{Accept:'application/json'}}),
    'node --token ' + literal,
    'node --api-key=' + literal,
    'node --clientSecret ' + literal,
    'node -HAuthorization:' + literal,
    'node TOKEN=' + literal,
    JSON.stringify({command:'node',args:['--url','https://example.invalid/mcp?key=' + literal]}),
  ]
  for (const input of inputs) {
    const result = reject(input)
    assert.ok(!JSON.stringify(result).includes(literal))
  }
  reject(JSON.stringify({command:'node',env:{example_var:plainRef,EXAMPLE_VAR:plainRef}}), 'invalid-field')
  reject(JSON.stringify({url:'https://example.invalid/mcp',headers:{Authorization:ref,authorization:ref}}), 'invalid-field')
  reject('node --token', 'literal-secret')
  reject(JSON.stringify({command:'node',credentials:{value:literal}}), 'unknown-field')
  reject('node --env VAR=' + literal, 'literal-secret')
})
test('shell evaluation, wrappers and package installation override forms are rejected', () => {
  for (const input of [
    'node safe.js; echo ignored', 'node safe.js | another', 'node $(echo nope)', 'node safe.js > outfile',
    'bash -c "something"', 'cmd.exe /c nope', 'pwsh -Command something', 'env NAME=value node',
    'node -e code', 'node --eval=code', 'node --require hook.js', 'node -einline', 'node -pinline',
    'python3.12 -c code', 'docker run image', 'node bad"split"', 'node "unterminated',
    'node "arg"&next', 'node one\\ two', 'npm run anything', 'npx --package test@1.2.3 cmd',
    'npx test@1.2.3 --registry=https://repo.invalid', 'uvx --from test tool',
    'npx https://example.invalid/some-package', 'uvx git+https://example.invalid/server',
  ]) reject(input)
  reject(JSON.stringify({command:'node',args:['$(bad)']}), 'unsafe-shell')
  reject(JSON.stringify({command:'../outside/node',args:[]}), 'unsupported-form')
})
test('transport ambiguity, strict field validation, and invalid JSON are rejected', () => {
  for (const input of [
    '{"type":"stdio","transport":"stdio","command":"node"}',
    '{"command":"node","url":"https://example.invalid/mcp"}',
    '{"transport":"sse","url":"https://example.invalid/sse","args":[]}',
    '{"command":"node","headers":{}}',
    '{"mcpServers":{},"servers":{}}',
  ]) reject(input, 'ambiguous-transport')
  reject('{"command":"node","args":null}', 'invalid-field')
  reject('{"command":"node","transport":null}', 'invalid-field')
  reject('{"command":"node","args":[1]}', 'invalid-field')
  reject('{"command":"node","env":null}', 'invalid-field')
  reject('{"command":"node","cwd":"/tmp"}', 'unknown-field')
  reject('{"mcpServers":{},"inputs":[]}', 'unknown-field')
  reject('{"mcpServers":{"unsafe/name":{"command":"node"}}}', 'invalid-field')
  reject('{"type":"unknown","command":"node"}', 'unsupported-form')
  reject('{"command":"node",}', 'invalid-json')
  reject('[]', 'invalid-field')
})
test('duplicate keys (including escaped duplicates) and prototype-pollution keys rejected', () => {
  for (const input of [
    '{"command":"node","command":"python"}',
    '{"command":"node","\\u0063ommand":"python"}',
    '{"command":"node","env":{"x":"$REF","x":"$REF"}}',
    '{"mcpServers":{"test":{"command":"node"},"test":{"command":"python"}}}',
    '{"command":"node","env":{"__proto__":"$REF"}}',
    '{"mcpServers":{"constructor":{"command":"node"}}}',
    '{"mcpServers":{"prototype":{"command":"node"}}}',
  ]) reject(input, 'duplicate-key')
})
test('bounded input, nesting, args, map count and server count; reject nonstring inputs', () => {
  reject(null, 'invalid-input')
  reject({}, 'invalid-input')
  reject('', 'invalid-input')
  reject('node\u0000 evil', 'invalid-input')
  reject('x'.repeat(65_537), 'input-limit')
  reject(JSON.stringify({command:'node',args:['ü'.repeat(3000)]}), 'input-limit')
  reject(JSON.stringify({command:'node',args:Array.from({length:65}, ()=>'x')}), 'input-limit')
  reject(JSON.stringify({command:'node',env:Object.fromEntries(Array.from({length:33}, (_, i)=>['X'+i, plainRef]))}), 'input-limit')
  reject(JSON.stringify({mcpServers:Object.fromEntries(Array.from({length:33}, (_, i)=>['s'+i,{command:'node'}]))}), 'input-limit')
  reject('{"command":"node","x":' + '['.repeat(18) + '0' + ']'.repeat(18) + '}', 'input-limit')
})
test('a malformed second server rejects the whole preview and never partially stores the first', () => {
  const result = reject(JSON.stringify({mcpServers:{
    first:{command:'node',args:['server.js']},
    second:{url:'https://example.invalid/mcp',headers:{Authorization:'synthetic-literal'}}
  }}), 'literal-secret')
  assert.ok(!JSON.stringify(result).includes('server.js'))
})
test('preview is deterministic and immutable; no configuration grants authority', () => {
  const input = 'npx test@1.2.3'
  const first = valid(input), second = valid(input)
  assert.deepEqual(first, second)
  assert.equal(first.previewOnly, true)
  assert.ok(Object.isFrozen(first) && Object.isFrozen(first.candidates) && Object.isFrozen(first.diagnostics))
  assert.ok(Object.isFrozen(first.diagnostics[0]))
  assert.ok(Object.isFrozen((first.candidates[0] as StdioPreview).package))
  assert.equal('approved' in first, false)
  assert.equal('installed' in first, false)
})

test('host-controlled headers and executable-loading variables cannot enter a preview', () => {
  for (const name of ['Host','Content-Length','Transfer-Encoding','Connection','Origin','X-Forwarded-Host','Proxy-Authorization','MCP-Session-Id','MCP-Protocol-Version']) {
    reject(JSON.stringify({url:'https://example.invalid/mcp',headers:{[name]:ref}}), 'unsupported-form')
  }
  for (const name of ['PATH','HOME','NODE_OPTIONS','LD_PRELOAD','DYLD_INSERT_LIBRARIES','PYTHONPATH','GIT_SSH_COMMAND','NPM_CONFIG_REGISTRY','HTTPS_PROXY','BASH_ENV']) {
    reject(JSON.stringify({command:'node',env:{[name]:ref}}), 'unsupported-form')
  }
  reject(JSON.stringify({command:'node -e encoded-script'}), 'unsupported-form')
  reject(JSON.stringify({command:'\\\\network\\share\\tool.exe'}), 'unsupported-form')
  reject('https://example.invalid/safe/../other', 'unsafe-url')
  reject('https://example.invalid/safe/%2e%2e/other', 'unsafe-url')
})
test('malformed semver and ambiguous package source cannot be treated as pinned', () => {
  for (const spec of ['test@1.2.3-...','test@1.2.3-01','test@1.2.3+...','test@01.2.3','test@latest']) {
    blocked('npx ' + spec, 'package-unpinned')
  }
  for (const input of ['npx @test/mcp@1.2.3 --package other','npx https://example.invalid/package','npx ./local-package']) reject(input)
})

test('bounded malformed and valid-shape inputs always produce an inert outcome', () => {
  // Deterministic perturbations of known test inputs; no external fuzz service.
  const seed = '{"mcpServers":{"sample":{"command":"node","args":["server.js"]}}}'
  for (let i = 0; i < seed.length; i++) {
    for (const char of ['"', '\\', ',', '{', '}', '[', ']', ':', '\u0000']) {
      const candidate = seed.slice(0, i) + char + seed.slice(i + 1)
      const result = parse(candidate)
      assert.equal(result.previewOnly, true)
      assert.ok(['review-required','blocked','rejected'].includes(result.status))
      if (result.status === 'rejected') assert.equal('candidates' in result, false)
    }
  }
})
