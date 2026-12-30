# Local selected skill version edit

This isolated synthetic integration covers a subset of D-048, A-063 and A-064. It uses a real disposable SQLite SkillRegistry, one fixed private inert skill and an existing pin. It does not expose a production route, sign-in, live skill, installation, distribution, agent execution, tool permission or provider connection.

The browser shows the saved version and exact candidate as literal text. The candidate contains a bounded nonempty title, LF-only instructions and an empty declared-tool list. An independent host reviewer checks the exact native preview. The explicit Save uses the native receipt and expected revision. Existing pinned revisions remain immutable. An admitted Save is terminal unless a verified precommit stale conflict permits a fresh review. The result endpoint only reads the current saved version; it never retries Save. A denied or uncertain response conceals all private content. A typed stale result retains only the candidate after an independent authorized read of the prior version.

Run from the repository root:

- `node --test apps/local/skill-version-edit-integration/integration.test.ts`
- `PLAYWRIGHT_MODULE=/absolute/module.mjs CHROMIUM_PATH=/absolute/chromium node apps/local/skill-version-edit-integration/browser.mjs`

The second command requires an independently installed Playwright module and sandbox-capable Chromium. The fixture restricts communication to its loopback origin. Explicit current-result observation is not durable mutation recovery across a browser or host restart; native receipt replay is independently tested at the storage boundary.
