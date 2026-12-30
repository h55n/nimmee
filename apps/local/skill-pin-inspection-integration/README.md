# Selected skill pin inspection fixture

A fixed synthetic test parent lends the reviewed SkillRegistry, one frozen selected workspace/member/agent/skill binding, and a current host proof callback. The private fixture does not open or close the borrowed registry. It binds an ephemeral IPv4 loopback port, admits the shell and exact selected bodyless read with a random per-listener header, and sends neither the session nor selection in a URL. The exact static assets contain no private data. There is no endpoint for selecting identifiers, editing the registry or minting access.

Open or Refresh checks the selected pin through the unchanged native inspectPinnedSkill adapter and independent current registry broker. The response is a bounded exact shape: pin revision, enabled configuration, title, literal Markdown source and declared tool names. It does not return the digest, raw binding or registry head. The pin revision identifies the selected association, not the latest registry version. Enabled does not mean runnable; tool declarations confer no access.

Old contents are removed before refresh and on closure, navigation or backgrounding. Newer UI actions invalidate late responses, and a displayed result expires after a minute. Denied, stale, malformed and failed reads do not fall back to a cached copy. A previously disclosed result cannot be recalled, and open views are not continuously authorized by a production revocation stream.

Run the native and HTTP tests from the repository root under Node 24:

    node --test --test-concurrency=1 apps/local/skill-pin-inspection/inspection.test.ts apps/local/skill-pin-inspection-integration/integration.test.ts

For real browser verification, point PLAYWRIGHT_MODULE and CHROMIUM_PATH at an independently installed Playwright module and sandbox-capable Chromium Headless Shell, then run:

    node apps/local/skill-pin-inspection-integration/browser.mjs

Optional SCREENSHOT_DIR stores sanitized synthetic desktop and mobile screenshots in an existing directory. The browser test supplies its own ephemeral session. No account, provider, real skill, shared schema or production runtime is involved.
