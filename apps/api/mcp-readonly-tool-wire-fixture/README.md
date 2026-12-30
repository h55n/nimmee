# Disposable read-only MCP tool wire

`createReadOnlyWireFixture(enrollment, currentBindingResolver, timeoutMs)` pins a parent-selected arbitrary ephemeral **local** port, test-only admission, server name/version, scope, transport identity and raw reviewed schemas. The caller cannot select a URL, method, provider, member, schema or role through the raw request. Pass a synthetic native private `{name,arguments}` payload to `execute` once. The existing native boundary validates scope, read-only classification and exact schema snapshots and arguments before any HTTP. Its trusted transport uses literal IPv4 loopback, four exact legacy JSON-RPC exchanges including one tools/call, and revalidates the parent binding before every step and on return. Discovery can only verify an already-reviewed exact tool and schema, never authorize it.

Pinned 2025-11-25 handshake, only JSON HTTP replies, initialized notification 202 empty, no protocol session, SSE, retries, redirect, cookies, paging, arbitrary methods, server-initiated RPC or live MCP. This is a narrow disposable test fixture, not a general client or support for the newer stateless protocol. HTTP errors and malformed replies are opaque native transport failure. Rich compatibility text and invalid structured output are refused by native rules; no partial data or raw server errors are released. An abort or timeout is not proof a real effect was cancelled. No write tool, credentials, installation, external network, persistence or production authority. See [ADR 387](../../../docs/decisions/387.md).

Node 24.24.0:

```sh
node --test apps/api/mcp-readonly-tool-wire-fixture/integration.test.ts
node --test 'packages/connectors/mcp-tool-boundary/test/*.test.ts'
```

The independent synthetic peer uses actual loopback HTTP; invalid authority, tool, argument and discovery/schema cases must not reach tools/call. No production acceptance or live compatibility is claimed.
