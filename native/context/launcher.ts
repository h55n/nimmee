import { createHash } from 'node:crypto'
import { closeSync, constants, existsSync, fstatSync, mkdtempSync, openSync, readSync, rmSync, writeFileSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { MAX_REQUEST, MAX_RESPONSE, TIMEOUT_MS, type NativeTransport } from './selector.ts'

const MAX_BINARY = 32 * 1024 * 1024

/**
 * For a host-provisioned, certified Linux x64 sandbox only. artifact/sha256 must originate
 * in the host's trusted release configuration, never an agent or workspace. No direct fallback
 * to an unsandboxed executable. The ordinary selector has no transport by default.
 */
export function linuxSandboxedTransport(artifact: string, sha256: string): NativeTransport {
  return (request) => {
    if (process.platform !== 'linux' || process.arch !== 'x64') return { ok: false, reason: 'unsupported' }
    if (!isAbsolute(artifact) || !/^[0-9a-f]{64}$/.test(sha256) || request.byteLength >= MAX_REQUEST) {
      return { ok: false, reason: 'integrity' }
    }
    if (!existsSync('/usr/bin/bwrap') || !existsSync('/usr/bin/prlimit')) {
      return { ok: false, reason: 'unavailable' }
    }

    let binary: Buffer
    let fd: number | undefined
    try {
      fd = openSync(artifact, constants.O_RDONLY | constants.O_NOFOLLOW)
      const info = fstatSync(fd)
      if (!info.isFile() || info.size <= 0 || info.size > MAX_BINARY) return { ok: false, reason: 'integrity' }
      binary = Buffer.alloc(info.size)
      let offset = 0
      while (offset < binary.length) {
        const n = readSync(fd, binary, offset, binary.length - offset, offset)
        if (n === 0) return { ok: false, reason: 'integrity' }
        offset += n
      }
      const tail = Buffer.alloc(1)
      if (readSync(fd, tail, 0, 1, binary.length) !== 0 ||
          createHash('sha256').update(binary).digest('hex') !== sha256) return { ok: false, reason: 'integrity' }
    } catch {
      return { ok: false, reason: 'integrity' }
    } finally {
      if (fd !== undefined) closeSync(fd)
    }

    let directory: string | undefined
    try {
      directory = mkdtempSync('/tmp/nimmee-context-')
      const file = join(directory, 'selector')
      writeFileSync(file, binary, { mode: 0o500, flag: 'wx' })
      const libs = ['/lib', '/lib64', '/usr/lib', '/usr/lib64'].filter(existsSync)
      const args = [
        '--as=536870912', '--cpu=2', '--fsize=0', '--nofile=64', '--nproc=64', '--core=0', '--',
        '/usr/bin/bwrap', '--unshare-all', '--unshare-user', '--disable-userns', '--unshare-net',
        '--cap-drop', 'ALL', '--die-with-parent', '--new-session', '--clearenv',
        ...libs.flatMap(path => ['--ro-bind', path, path]),
        '--ro-bind', file, '/selector', '--remount-ro', '/', '--chdir', '/', '--', '/selector',
      ]
      const child = spawnSync('/usr/bin/prlimit', args, {
        env: {}, cwd: '/', input: request, stdio: ['pipe', 'pipe', 'pipe'],
        timeout: TIMEOUT_MS, killSignal: 'SIGKILL', maxBuffer: MAX_RESPONSE, shell: false,
      })
      if (child.error) {
        const code = (child.error as NodeJS.ErrnoException).code
        return { ok: false, reason: code === 'ETIMEDOUT' ? 'timeout' : code === 'ENOBUFS' ? 'output-limit' : 'exit' }
      }
      if (child.status !== 0 || child.signal !== null) return { ok: false, reason: 'exit' }
      return { ok: true, output: child.stdout }
    } catch {
      return { ok: false, reason: 'exit' }
    } finally {
      // Contains only this invocation's verified executable, never user data.
      if (directory !== undefined) rmSync(directory, { recursive: true, force: true })
    }
  }
}
