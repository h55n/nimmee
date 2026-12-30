# Blood context selection v1 (#6)

The native lane implements only the deterministic operation defined in [contracts](../../docs/contracts.md#adapter-contracts). The TypeScript reference stays authoritative. The host must filter candidates by current tenant, ACL and freshness before calling this module.

## Boundary

One JSON request on stdin: `{"v":1,"capacity":4,"items":[{"id":"b","score":9,"tokens":3}]}`. One JSON response on stdout: `{"v":1,"ok":true,"ids":["b"]}`. IDs are case-sensitive ASCII, distinct and 1–96 bytes. Scores and capacity are nonnegative signed-32-bit-range integers; tokens are positive. The native algorithm checks bounds, sorts descending score then ascending bytewise ID, and skips items that do not fit.

The TypeScript wrapper checks the reference first and projects only the numeric metadata and opaque IDs. It validates the response schema, UTF-8, limit and exact ordered reference result. Any failure returns the reference result and opens a circuit for that wrapper instance; invalid inputs still throw. Startup is TypeScript-only. No production service is wired to the launcher.

The optional Linux x64 launcher verifies the digest of a host-configured executable, copies only those verified bytes into a private directory, and runs it through system prlimit and Bubblewrap. Explicit user, network and PID namespaces, no ambient environment, read-only executable and system libraries, no host sockets, no credentials, no workspace or runtime filesystem are granted. Its CPU bound is 2 seconds, wall deadline 1.5 seconds, address-space limit 512 MiB, process limit 64, response limit 410,000 bytes. It never launches directly on failure. OS confinement has not been certified, so it remains disabled for deployed workspaces. Other targets use the TypeScript implementation.

## Reproduction

Pinned compiler candidate: [Blood 0.0.24](https://github.com/anomalyco/blood/releases/tag/v0.0.24), MIT. The [official release asset page](https://github.com/anomalyco/blood/releases/expanded_assets/v0.0.24) supplies the checksums in `compiler-pin.json`. Verify the release provenance and checksum before extracting a local toolchain into a private directory. Do not run an installer or download/execute a mutable branch. Windows is experimental; Linux arm64 and macOS ARM require independent runtime certification. Compiler target support is not evidence of Nimmee parity. See Blood's [security policy](https://github.com/anomalyco/blood/blob/v0.0.24/.github/SECURITY.md). Pre-alpha ownership/effects are not a sandbox and crypto/TLS are not for production.

From repo root, on Node 24:

```sh
npm ci --ignore-scripts
npm test
npm run demo
./node_modules/.bin/tsc -p native/context/tsconfig.json
node --test native/context/test/selector.test.ts
```

The focused checks use synthetic transport fixtures and validate rejection paths. They do not prove a native executable exists. After a separately verified Blood compiler and supported Clang are installed, an isolated build operator can run:

```sh
cd native/context
blood check .
blood lint .
blood test .
blood build nimmee_context.main --target linux-x64 -o /absolute/private/path/selector
sha256sum /absolute/private/path/selector
```

Record the resulting binary SHA-256 from the controlled build; a verifier receives that pinned digest from its trusted evidence. Do not substitute a fixture executable. From repo root, after the host sandbox has been certified:

```sh
node native/context/verify-native.ts /absolute/private/path/selector <approved-sha256>
node native/context/verify-native.ts /absolute/private/path/selector <approved-sha256> --bench
```

The verifier fails if any actual native call falls back. It compares seven valid and seven invalid fixtures, including maximum bounds. Benchmark mode reports five end-to-end cold subprocess+shadow checks and TypeScript timings. It does not infer a warm native speedup from process timings. The default runtime remains TypeScript unless Codex reviews measured evidence and approves activation. No release binary, production network, auth, crypto or authority is part of this prototype.

## Issue-specific CI

PR #9's public standard Ubuntu runner uses the exact official Blood archive and preinstalled Clang 18.1.3, whose version and executable digest it records. No compiler package installation or downloaded installer is necessary. This is independent of the preserved local Debian toolchain plan. The workflow checks compiler and kernel tests first, then exercises the real launcher with a harmless C fixture checking access to a synthetic host file, root write, an active host loopback listener, a synthetic environment variable and a wrong digest. The actual parity/benchmark step starts only if that gate passes. A skipped or failed step does not certify the runtime; no direct execution fallback is allowed.
