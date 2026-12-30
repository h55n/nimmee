# Disposable supervised ACP worker lifecycle

`createAcpWorkerSupervisor(enrolled, current, deadlines)` is a synthetic parent-only supervisor for one or two fixed independent worker identities. Parent current lookup supplies the exact worker scope/generation and one checked-in fixture scenario. Only `start(scope)` creates a fresh realpath disposable directory and launches the fixed benign Node peer; arbitrary executable, arguments, environment, paths and provider connections are not accepted. Each handle has one actual ACP v1 session and one prompt. The existing AcpTextClient performs native negotiation, session, visible text and cancel validation. Current parent scope and generation are checked at lifecycle, callback and result boundaries and polled during startup/idle/in-flight work.

`cancel()` fences visible output and requests native cancellation; only actual native stop reason is returned, including end_turn if cancellation was not acknowledged as cancelled. `close()` fences immediately and is not a cancellation acknowledgement. Timeouts, early exit, revoked dispatched authority and missing acknowledgement remain unknown. A higher explicitly approved generation can start only after previous child exit/close and owned directory cleanup. Old handles cannot control a new process. No automatic restart or retry.

The fixture parent can inspect actual process PID, disposable cwd, exit/close and bounded termination evidence. Grace, TERM and hard-kill waits are bounded; no cleanup or slot reuse before actual close/exit. If termination/cleanup cannot be confirmed the record stays blocked. Windows may terminate on the first signal; exact observed reap is the invariant. This is a fixed benign child with no descendants, not an OS sandbox, general executable supervisor or real provider isolation. Parent lookups/display callbacks must be synchronous and finite. Stderr is bounded and discarded, no external network, credentials, tools or durable task success.

Node 24.24.0:

```sh
node --test apps/local/acp-worker-lifecycle-fixture/integration.test.ts
node --test 'apps/local/acp-transport/*.test.ts'
```

See [ADR 392](../../../docs/decisions/392.md). Production process, provider/journal and permission integration remain separate and no acceptance is awarded.
