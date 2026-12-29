# Bounded private MCP tool boundary

Partial I-051 only. This is a local Node 24 validation service for the restricted structured-output shape described below. It does not connect to a live MCP server, list/install/authorize a connector, provide JSON-RPC transport, invoke unknown/write tools, dereference resources, or establish production tool readiness.

The host/router supplies an already verified scope (workspaceId, memberId, agentId, hostId, serverId, grantRevision, manifestRevision), a trusted current binding resolver and an injected trusted transport. No model or remote payload sets those authority values, schemas or transport identities. The resolver returns exact matching current scope, case-sensitive tool name, transport ID, independent read-only classification, and raw input/output schema byte snapshots. Server-provided tool annotations do not grant authority. The actual future dispatcher must enforce current grants and the same reviewed manifest at dispatch, not merely trust this local result. Do not expose the resolver or transport as user-controlled arguments.

`executeMcpTool(verifiedScope, rawRequestBytes, trustedDependencies)` receives only a private JSON payload with `name` and `arguments`, not a public MCP JSON-RPC wire method. It copies bounded bytes, parses and validates against the reviewed schemas, rechecks current authority and exact schema hashes immediately before one injected transport invocation, checks again on return and before release. The invocation contains only reviewed identities, schema digests and a frozen validated argument object. The synthetic transport returns raw result bytes. If scope, grant, manifest, schema bytes or transport ID change, the result is discarded, even if the revision was incorrectly reused. It does not grant or extend authority.

## Limits and supported JSON

- Schema bytes 16,384 each; request 32,768; response 65,536. Limits applied before UTF-8 decoding or parsing.
- Maximum depth 12, 1,024 value nodes, 64 members per object, 128 items per array, 96 UTF-8 bytes per property name, 8,192 UTF-8 bytes per string.
- Strict UTF-8, duplicate decoded object keys rejected, NUL/malformed surrogate strings rejected. Conservative ASCII property-name grammar: initial A–Z/a–z/underscore/dollar; then those characters, digits, dot or hyphen. Reject prototype, constructor and __proto__. Actual transport values are detached, frozen parsed JSON. Numeric lexemes are safe canonical integers only; decimal/exponent, negative zero and unsafe integers fail closed. This narrower representation intentionally rejects some valid general JSON.

## Restricted 2020-12 schema

Both reviewed input and output schemas must be explicit closed object schemas. The supported dialect is implicit or the exact root `https://json-schema.org/draft/2020-12/schema`. Supported keywords, and no others:

- `type: "object"`, `additionalProperties:false`, optional `properties` with recursively supported schemas, optional unique `required` names present in properties. Empty closed objects are supported.
- `type: "array"`, required homogeneous `items`, optional inclusive `minItems` / `maxItems`.
- `type: "string"`, optional `minLength` / `maxLength` measured in Unicode code points.
- `type: "integer"`, optional inclusive `minimum` / `maximum` within safe integers.
- `type: "boolean"` or `"null"`.
- String `title` and `description` are recognized annotations without validation semantics.

Unsupported definitions fail before dispatch, including refs, open objects, unknown keywords, other dialects, patterns, enum, format, unions, boolean schemas, float/number type, implicit types and tuple schemas. Real MCP tools often use broader schemas: do not advertise compatibility based on this slice. Integrate a vetted full-schema implementation only after Codex reviews licensing, dependencies, numeric representation and resource/reference policy.

## Response policy

The successful response must be an object with `content` (array of exact plain text blocks only), `structuredContent` (object conforming to the reviewed output schema), and optional boolean `isError`. Plain-text compatibility blocks are discarded, not returned as validated output. Rich image, audio, resource link, embedded resource, annotations or any other block are unsupported and rejected without decoding or fetching. A tool error is returned as typed tool-error status, with no raw server message or contents. Missing/malformed/invalid structured output is not success. Oversized content is discarded, never misleadingly truncated. Structured string data are untrusted data, not trusted instructions or a content moderation result.

One invocation at most, no automatic retries. The default local transport wait is 5 seconds, configurable by trusted host in 1–30,000 ms. Expiration requests abort, discards late results and includes elapsed monotonic time even if a transport blocks before returning. A synchronous blocking callback cannot be forcibly interrupted by this module; the future dispatch service must isolate, enforce timeout and reconcile uncertain outcomes. No claim that a synthetic abort cancels an external operation.

## Primary references and verification

[MCP Tools, 2025-11-25](https://modelcontextprotocol.io/specification/2025-11-25/server/tools), [JSON Schema 2020-12 validation vocabulary](https://json-schema.org/draft/2020-12/json-schema-validation) and [core](https://json-schema.org/draft/2020-12/json-schema-core). The implemented restricted contract is deliberately narrower than these specifications.

```sh
node --test packages/connectors/mcp-tool-boundary/test/*.test.ts
node packages/connectors/mcp-tool-boundary/test/bench.ts
```

Actual local raw-byte parser, strict closed validation, injected synthetic one-shot transport, authority/revision/schema change race, bounded output, timeout and negative tests. No real provider, network, credentials, user data, resource retrieval, full JSON Schema, live JSON-RPC, rich content, elicitation, streaming or full I-051 acceptance. No dependencies or state migration. Revert isolated module/docs.
