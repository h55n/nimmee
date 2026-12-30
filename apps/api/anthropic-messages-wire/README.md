# Anthropic Messages text-only codec

`prepareMessagesRequest({model,userText,systemText,maxOutputTokens})` produces immutable exact Messages JSON and a SHA-256 byte digest, or an opaque invalid result. Inputs must come from a separately reviewed trusted route and text source; `systemText` is either null or separately trusted text. The digest does not grant authority, reserve money or certify a provider request. No URL, key, network transport, tool, model selection, fallback or retry is included.

`createMessagesStream(expectedModel,expectedMessageId,maxOutputTokens)` accepts already-supplied native SSE bytes. The expected IDs and cap must be supplied independently by a trusted transport/fixture. It accepts only the bounded text subset and complete `end_turn` + `message_stop` + clean EOF. Call `finish()` only after the transport independently confirms a normal complete EOF; on body truncation or read/socket failure call `cancel()` and discard, even if the terminal SSE frame was already received. It never returns provisional text or usage on malformed, incomplete, refused, failed, unsupported, overflow or cancelled outcomes. Distinct Anthropic uncached, cache-read and cache-creation input observations are preserved; missing observations remain unknown, not zero or billed. No usage is a charge or receipt.

The loopback-only test sends one isolated synthetic request, asserts the exact wire format, and fragments independently constructed Messages events. No live provider access or credentials. Current API reference and intentional limitations are in [ADR 362](../../../docs/decisions/362.md).

Node 24.24.0:

```sh
node --test 'apps/api/anthropic-messages-wire/*.test.ts'
```
