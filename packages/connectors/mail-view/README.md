# Authorized already-parsed plain-text mail view

Partial I-033. This private service renders a bounded already-parsed normalized mail text/plain part as literal text. It is not a raw MIME parser or HTML sanitizer and does not fetch mail, attachments, images, remote resources or tracking pixels. It does not use tokens, provider accounts, network, file paths, sending, grant issuance or real user mail.

## Trusted view source

`renderPlainMailView(verifiedScope, trustedMailSource)` receives a verified exact workspaceId, hostId, installationId, actorId, provider, accountId, messageId, accountRevision, authorityRevision, visibilityRevision and messageRevision. The trusted source resolves the current authorized normalized record. It supplies scope, audience, envelope, explicit text/plain transfer bytes and already authorized attachment metadata, not raw mailbox credentials or provider response. The model/caller cannot supply these records or private owner proof. This narrow helper trusts the host to authenticate, authorize and parse the part before projection. It rechecks exact scope, private/shared proof and a fingerprint of normalized metadata plus detached raw byte hash before decode and immediately before exposure. Changed bytes/metadata/audience even with reused scope revision, revoked visibility or loss of source after initial authorization produces stale-view and no data. Initial denied/unavailable likewise returns no content.

A private-owner broker classification must bind the owner actor exactly to the current scope, with private surface already established by the host. Only that record may include the Bcc array. Shared envelopes must omit Bcc; if supplied, reject without displaying it. Never infer ownership from a sender address or account state. The renderer cannot verify remote grants or prove actor identity itself. Future client/host must use current authorization and not re-share private projection.

Envelope is normalized from mailbox (one address and nullable display name), To/Cc and for private only Bcc, subject and exact UTC millisecond sentAt. This slice accepts conservative bare ASCII dot-atom mailbox addresses at dotted domains, domain lowercase; no raw RFC header parser, folded headers, comments, quoted local parts, internationalized addresses or group syntax. At most 64 recipients total, 128 UTF-8 display name bytes, 512 subject bytes. Header/display strings are literal, well-formed, without control, newline or bidi formatting marks. At most 32 distinct inert attachment metadata records: opaque attachmentId, safe filename (255 UTF-8 bytes, no slash, colon or path), lower-case media type and sizeBytes 0–1 GiB. No location, URL, content bytes, preview or inline image. Attachment ID is not a read grant. Future retrieval requires an authorized file flow.

## Transfer and rendering limits

The trusted broker chooses explicit normalized lower-case contentType text/plain, charset utf-8 or us-ascii and transferEncoding 7bit, 8bit, base64 or quoted-printable. Other content types (including HTML/multipart), charsets and transfer encodings fail closed. Only transfer body bytes from an already parsed part, never general message/MIME parsing. Bound transferred bytes to 131,072 before copying, decoded bytes 65,536 and physical/decoded line count 4,096.

- Canonical CRLF physical line framing, no bare CR/LF. Identity 7bit ASCII or 8bit byte transport line max 998 excluding CRLF.
- Base64 canonical standard alphabet/padding, <=76 chars per nonempty physical line, no alternate alphabet/space/padded noncanonical bits. Check predicted decoded size and exact re-encoding. No lenient malformed recovery.
- Quoted-printable <=76 chars physical lines, uppercase hex pairs, soft = CRLF continues only with next physical line, hard CRLF survives. Reject invalid/truncated escapes, raw non-ASCII, trailing unescaped whitespace and encoded CR/LF in this canonical text subset.
- Decoded body must have canonical CRLF and strict fatal UTF-8 or explicit ASCII, with no disallowed controls/NUL. CRLF converts to LF for display; other text remains literal, UTF-8 BOM retained literally. Do not parse HTML or linkify, even if an explicit text/plain part looks like HTML or an external URL. The output explicitly says renderAs textContent. Client must use textContent for every displayed string, never innerHTML. Literal content may depict links or markup, but this service does not attach actions or network fetches.
- Quote ranges are UTF-16 offsets grouping consecutive visible lines starting with >. Decoded LF, U+2028 LINE SEPARATOR and U+2029 PARAGRAPH SEPARATOR are hard boundaries for these styling hints ([Unicode UAX #14](https://www.unicode.org/reports/tr14/tr14-56.html)). Literal text and separators remain unchanged; this does not change the canonical CRLF transfer framing or transport limits. These ranges are only styling hints, not verified authorship or hidden history. Max128 disjoint ranges, quoteRangesLimited true if more; complete text retained. No automatic omission of long content; oversize/unsupported result typed, not a fake rendering.

Primary references: [RFC 2045](https://www.rfc-editor.org/rfc/rfc2045) transfer encodings, [RFC 2046](https://www.rfc-editor.org/rfc/rfc2046) media types, [RFC 5322](https://www.rfc-editor.org/rfc/rfc5322) Internet mail format. This restricted subset is intentionally less permissive than a general MIME client; incompatible data is not treated as rendered.

## Verification

```sh
node --test packages/connectors/mail-view/test/*.test.ts
node packages/connectors/mail-view/test/bench.ts
```

Actual synthetic bytes for each supported transfer and Unicode, malformed/strict boundaries, literal text/quote/remote-looking references, inert metadata, current private-owner Bcc, shared Bcc rejection, source/visibility/revision/digest race, no actual mail or file/provider/network access. No UI/DOM rendering or full I-033 acceptance. A vetted full MIME parser, HTML sanitizer and browser resource isolation, authorized attachment retrieval and actual provider integration remain separate architecture decisions. No dependencies, state, migration or costs; revert isolated additions after review.
