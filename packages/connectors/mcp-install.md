# MCP installation preview (I-047)

This module is a private, offline review helper. It neither installs nor connects a server. It does not read the host environment, resolve placeholders, invoke an executable, launch a shell, contact a URL, store credentials or issue grants.

The repository specifies STDIO, Streamable HTTP and legacy SSE. The parser uses the deployment-shape distinction described in the [MCP architecture overview](https://modelcontextprotocol.io/docs/2026-07-28/learn/architecture), [registry metadata overview](https://modelcontextprotocol.io/registry/about) and [legacy compatibility transport specification](https://modelcontextprotocol.io/specification/2025-06-18/basic/transports). It does not implement transport protocols or assert any protocol-version negotiation or provider support.

## Supported review input

- A single HTTPS URL, without user info, query or fragment. Literal localhost, 127.0.0.1 and ::1 may also use HTTP; these require review of the exact enrolled host. A DNS name is not a verified public destination.
- An explicit executable and arguments as a command string, with a simple entire-token quoting convention. Use the JSON argument array for unambiguous argument boundaries. The command string is not a shell program.
- A direct JSON server object, or one named server map under mcpServers or servers. Transport may be inferred from command/url, or explicitly set by transport or type. HTTP is normalized to streamable-http. Use sse explicitly, not URL heuristics.
- Recognized package launcher forms: npx [-y] [--] npm-package@exact-version; npm exec -- npm-package@exact-version; pnpm dlx, yarn dlx, bunx; uvx python-package==exact-version; pipx run python-package==exact-version. A mutable tag, missing pin or unsupported exact version format blocks the preview. No package managers run.

Example (synthetic, not an installation):

~~~json
{
  "mcpServers": {
    "sample": {
      "command": "npx",
      "args": ["@example/sample@1.2.3"],
      "env": {"EXAMPLE_TOKEN": "${env:EXAMPLE_TOKEN}"}
    },
    "remote": {
      "transport": "streamable-http",
      "url": "https://example.invalid/mcp"
    }
  }
}
~~~

The example is blocked until the reference is resolved by a separately reviewed host or vault flow. Even then, the package and destination require a review. A preview never grants install or execution authority.

## Validation and review boundaries

Return rejected (no candidates), blocked (unresolved references or missing package pins), or review-required. Every result is immutable and preview-only. Diagnostics use stable reason codes, bounded field locations and actionable instructions without echoing the rejected source.

Use conservative bounds for input, parsed depth, entry count, argument count and length. Refuse duplicate keys (including escape-equivalent keys), reserved prototype keys, unsupported fields, mixed transports, known literal credential fields, shell constructs, ambiguous executable forms, package source override forms, host-controlled headers and loader/exec environment keys. All environment/header values in this slice must be references. Reject URL userinfo, query, fragment, path dot-segments, encoded control delimiters, nonloopback HTTP, IP literals outside the literal loopback allowlist, obvious local/intranet names and invalid ports. No DNS lookup occurs.

Limitations: a parser cannot establish that a binary, script, package, hostname, redirect or argument is safe. Arbitrary argument/path text can contain private data; known-secret heuristics are not comprehensive. Keep the result in a private user review, not logs, telemetry or model prompts. Never persist raw inputs or use the preview as an executable command. Before actual install, the authority must check current user intent, recipient/host, executable and package provenance/digest, scoped env and credential references, runtime sandbox, network/DNS/redirect policy, budgets, grants and supported provider agreements. A changed input needs a new review. Raw credentials belong only in the protected vault path. Live MCP setup, identity, OAuth, tool listing/calls and durable state require later issues.

## Test

Run from repository root:

~~~sh
npm ci --ignore-scripts
npm test
node --test packages/connectors/test/mcp-install.test.ts
~~~

The focused suite exercises permitted input forms, package pinning, placeholder and unsupported-field diagnostics, malformed/oversized input, duplicate keys, unsafe shell/URL/credentials/host-variable cases, atomic multi-server rejection and deterministic perturbations. No OS-specific executable or remote endpoint is exercised. Do not mark I-047 verified end to end until integrated with the actual private review UI and authorized storage flow.
