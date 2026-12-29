# Nimmee workspace interaction preview (#5)

Run from the repository root:

```sh
node apps/web/server.mjs
```

Visit http://127.0.0.1:4175/ on that computer. The server binds only to loopback, validates the Host header, and serves an explicit allowlist of eight assets and one fixed read-only public connector catalog page. Use `PORT` to choose another unprivileged port. No login or secrets required.

This is the isolated **fixture-backed** lane requested by #5, not the authenticated web app or production UI framework. Local, cloud and existing-server setup paths are navigable, but connect to nothing. Room messages, the approval and its decision, and the usage bars are synthetic; no provider call, execution, payment, message delivery or credential collection occurs. The only persistent value is the device's appearance preference. Refreshing resets fixture state.

The appearance picker supports System, Light and Dark. At narrow widths the navigation opens as a full screen and usage opens as a dialog. On wide screens usage is an inline inspector. Select a different state in Usage & activity to inspect loading, empty, error, restricted and offline behavior. Preview sends and decisions are disabled in those states. A draft remains available. A decision cannot be queued offline. In the ready state, the first valid matching preview decision wins.

## Verify

```sh
npm ci --ignore-scripts
npm test
npm run demo
node --test packages/ui/test/shell-state.test.mjs
```

The optional full browser harness requires independently installed Playwright and Chromium. It does not use a paid service or contact external pages. It starts the preview server and closes it and the browser on exit. Use the environment's absolute Playwright module path and Chromium path if not installed globally:

```sh
PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs CHROMIUM_PATH=/path/to/chromium node apps/web/test/browser.mjs
```

Optionally set `SCREENSHOT_DIR` to an existing directory to capture four sanitized proof images. The checked-in mobile screenshot shows the literal text injection test and an unsent draft; all names and messages are synthetic.

The setup screen links to the public indexed connector catalog at `/connectors/catalog`. This reads the canonical three-field index using the existing parser. It does not connect or install an account, verify capabilities or grant access. Proposed route acceptance remains owned by Codex (ADR 252).

```sh
node --test packages/connectors/catalog/test/catalog-page.test.mjs
PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs CHROMIUM_PATH=/path/to/chromium node apps/web/test/catalog-browser.mjs
```

The pure catalog presentation tests are included in the tracked connector test gate; the optional actual browser test verifies canonical inventory, responsive focus, search and detail.

## Integration boundary

The architecture specifies React/Vite and a shared UI package. This dependency-free preview tests layout and interaction without changing the integrator-owned root lockfile. It does not introduce a production framework or substitute for the reviewed contract. After #4 lands, the integrator should add the approved React/Vite dependencies and convert the view to shared React components. Keep theme tokens and isolated interaction fixtures; replace preview state with the v1 authority-backed model. Do not expose this test server or use it as an authentication/approval authority. Local bundled DM Sans and IBM Plex Mono font artifacts need separate license review and packaging; this preview uses the documented system fallback without fetching fonts.
