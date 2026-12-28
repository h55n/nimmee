# Scoped mention picker

D-057 / partial A-039. A private reusable selection component for an independently authorized host, not a message sender or a roster service.

Supply `createMentionPicker({current})` with a synchronous snapshot reader. Each snapshot has exactly `scope: {viewer, workspace, thread, authorizationRevision}`, `rosterRevision` and `members: [{id,name,detail,mentionable}]`. IDs must be stable, opaque and never reassigned to another member. Names and distinguishing labels come from the current authorized roster. A duplicated normalized name/detail pair is rejected; provide distinct authorized labels for same-name people. Members not currently mentionable are excluded. Host authentication, roster retrieval, current membership and permission checking are external prerequisites.

`view()` returns freshly validated literal names and a local version. `setQuery`, `choose`, `remove`, `acknowledgeReset` and `project` require that exact version. Search does not select by name; activation selects a current visible row. A rename preserves the opaque ID and updates labels. Missing or revoked selected IDs block projection and the old labels are not exposed. Removing an unavailable selection requires an explicit action. Even if the member reappears, remove and select it again before projection. On scope change discard old search and selections. On same-conversation authorization changes or loss of the trusted snapshot after a selection, clear the prior data and require explicit confirmation of the reset before allowing another projection. Never silently replace a selected identity with another same-name member or fall back to a default route.

A successful projection returns immutable scope, roster revision and unique ordered IDs for the existing v1 append mention field. It is not a grant, receipt or actual append. It must be consumed by the same currently authorized conversation and reconciled draft. The host must independently revalidate every selected ID, scope and revision at append and apply current routing policy. Never reuse a previous projection across changes or send automatically on a reset.

`mountMentionPicker(container,model)` uses a labelled search input, live status, named result and selection lists, native action buttons and literal text. Use arrows to reach result buttons; Enter/Space on a result selects it. Enter in the search field does not select or send. Tab remains native. Escape clears the field or returns focus to it. During input method composition, the field does not search or activate results; stale composed input is discarded if the snapshot changes. Call the returned `refresh()` synchronously on every host snapshot/authority change, call `model.disconnect()` on access loss, refresh immediately, and call `resume()` only after confirming current access. Dispose when unmounting. This control does not persist draft state or modify existing composers.

Bounds: 128 roster entries; 24 displayed results with total matches; 32 selected IDs; 160 UTF-16 query units; 120 name and 160 detail units; 256 Unicode scalar ID limit. NFC case-insensitive search with bounded whitespace-separated terms; no network or general-purpose fuzzy computation.

## Verify

```sh
npm ci --ignore-scripts
node --test packages/ui/mentions/*.test.ts
node packages/ui/mentions/benchmark.ts
node packages/ui/mentions/preview.mjs
```

The preview binds only to loopback, serves a fixed file allowlist, rejects writes and uses synthetic names. It uses the existing palette. With an already installed Playwright and Chromium, run `node packages/ui/mentions/browser.mjs` (optional `PLAYWRIGHT_MODULE` and `CHROMIUM_PATH`). The included DOM fixtures exercise actual component event handlers, focus, stale actions and composition, not actual browser rendering or assistive technology. The browser run is pending until the necessary local binaries are available. No device UX, production route, real users or live append acceptance is claimed.
