# ACP v1 text-only local transport

A private client for a trusted broker that has already selected, authorized and isolated a local ACP agent, opened its standard binary streams, and selected an allowed absolute working directory. It is not a process launcher, registered provider or permission broker. It does not read paths, invoke tools, request login, use credentials, access MCP, call the network or mutate a workspace. The host must enforce OS isolation and authority independently; an agent can perform its own actions regardless of denied client methods. Never activate this against a real provider without that boundary.

Pinned reviewed upstream source [507bb6e52d209f2e923ac27493478d4661b2fb1b](https://github.com/agentclientprotocol/agent-client-protocol/tree/507bb6e52d209f2e923ac27493478d4661b2fb1b), [official v1 transport](https://agentclientprotocol.com/protocol/v1/transports), [prompt turn](https://agentclientprotocol.com/protocol/v1/prompt-turn), [security considerations](https://agentclientprotocol.com/protocol/v1/security). No upstream code or SDK copied.

## Use the private entrypoint

- Construct `AcpTextClient(fromAgent, toAgent, {cwd, requestTimeoutMs, cancelTimeoutMs})` with broker-owned binary streams and an authorized absolute cwd. Use a bounded trusted deadline (1–120,000 ms) and cancellation acknowledgement cap (1–5,000 ms).
- Await `initialize()`, then `openSession()`. Exactly v1; only agents reporting empty `authMethods`; no fallback account. One new session, empty MCP list. Treat returned native session ID as session metadata, not a bearer credential.
- Await `prompt(text, onDelta)`. Only one text prompt per connection; no multipart files, tool bridges, prior sessions or multi-turn reuse. Only current session agent text chunks reach the trusted display callback. Render as untrusted text/Markdown with independent safe handling, never as an instruction/HTML or automatic action. Hidden thought/echo and raw error messages are never forwarded.
- `cancel()` sends the ACP session-cancel notification only for the active prompt and fences subsequent visible output. Report the actual acknowledged stop reason. On failure before a confirmed response, `AcpError.uncertain` identifies that a dispatched prompt may have acted. Close the connection and reconcile at the run authority; do not auto-retry. The host owns process termination and persistent journal.
- Any inbound file/tool/terminal method is denied, not forwarded to a local effect. Explicit permission request receives the cancelled outcome and active turn is cancelled. Unsupported notifications, unknown/wrong sessions or response IDs, malformed bytes, overlimits and unresponsive peers fail closed.

Per-frame 256 KiB; 4 MiB and 4,096 messages each direction per connection; at most 64 KiB prompt bytes and 1 MiB visible updates. Backpressure-buffer cap 512 KiB. These caps are intentionally smaller than general ACP; this is a verified subset, not a compatibility promise for named vendors.

## Reproduction

```sh
node --test apps/local/acp-transport/client.test.ts
node apps/local/acp-transport/benchmark.ts
npm ci --ignore-scripts
npm test
npm run demo
```

The tests start only the checked-in synthetic peer using the current Node binary in a private temp cwd. The runtime adapter has no spawn operation. Actual child pipes exercise fragmentation, exact handshake, denied requests, cancellation, process loss, unknown/late messages, frame/text limits and hidden-output flood. A deterministic one-byte-at-a-time stream test also exercises fragmentation independently of pipe buffering. Benchmark is a small in-process stream-adapter timing, not subprocess/model/API latency. No production provider, actual cost, login, permission grant, OS integration or acceptance claim.
