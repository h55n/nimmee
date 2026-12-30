# Synthetic MCP configuration review

`startMcpReviewFixture()` opens a disposable loopback server on an ephemeral port. A test parent admits a browser by supplying the server's per-run `x-nimmee-fixture-session` header. Requests with the wrong host, a missing or wrong admission, or a review POST from a different origin cannot reach the parser. A parent can revoke access or close the fixture. There is no public login or deployment entry point.

The browser accepts only synthetic examples. The existing native parser handles them without executing an executable or installing a package, opening any candidate destination, resolving a reference or storing a candidate. Review responses contain only a status, bounded transport counts and enumerated codes. The browser rejects unexpected responses and clears previous reviews, raw input and in-flight work on selection changes or closing. No approval or installation is offered.

Run with Node 24.24.0:

```sh
node --test apps/local/mcp-install-preview-integration/integration.test.ts
PLAYWRIGHT_MODULE=/absolute/path/to/playwright/index.mjs CHROMIUM_PATH=/absolute/path/to/chromium node apps/local/mcp-install-preview-integration/browser.mjs
```

Browser verification requires installed Chromium with its sandbox enabled. For screenshots of synthetic examples only, optionally set `SCREENSHOT_PATH` to a disposable output path. This is not production acceptance or proof of MCP connectivity.
