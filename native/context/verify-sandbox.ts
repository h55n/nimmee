import assert from 'node:assert/strict'
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises'
import { createConnection, createServer, type AddressInfo } from 'node:net'
import { join } from 'node:path'
import { linuxSandboxedTransport } from './launcher.ts'

const [binary, digest] = process.argv.slice(2)
assert.ok(binary && digest && /^[0-9a-f]{64}$/.test(digest), 'Usage: node verify-sandbox.ts /absolute/probe sha256')

const directory = await mkdtemp('/tmp/nimmee-sandbox-fixture-')
const marker = join(directory, 'marker')
const server = createServer(socket => socket.end())
try {
  await writeFile(marker, 'synthetic-marker', { mode: 0o600 })
  assert.equal(await readFile(marker, 'utf8'), 'synthetic-marker')
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const port = (server.address() as AddressInfo).port
  await new Promise<void>((resolve, reject) => {
    const socket = createConnection({ host: '127.0.0.1', port })
    socket.once('error', reject)
    socket.once('connect', () => { socket.end(); resolve() })
  })
  process.env.NIMMEE_SANDBOX_SYNTHETIC_MARKER = 'fixture-only'
  const request = Buffer.from(port + ' ' + marker + '\n')
  const result = linuxSandboxedTransport(binary, digest)(request)
  assert.ok(result.ok, 'Actual restricted probe did not execute: ' + (!result.ok ? result.reason : 'unknown'))
  assert.deepEqual(JSON.parse(Buffer.from(result.output).toString('utf8')), {
    hostFileDenied: true, rootWriteDenied: true, hostLoopbackDenied: true, ambientEnvDenied: true
  })
  const rejected = linuxSandboxedTransport(binary, '0'.repeat(64))(request)
  assert.deepEqual(rejected, { ok: false, reason: 'integrity' })
  console.log(JSON.stringify({ restrictedProbe: 'passed', syntheticDenials: 4, wrongDigestDenied: true, digest }))
} finally {
  delete process.env.NIMMEE_SANDBOX_SYNTHETIC_MARKER
  await new Promise<void>(resolve => server.close(() => resolve()))
  await rm(directory, { recursive: true, force: true })
}
