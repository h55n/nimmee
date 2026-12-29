# Explicit calendar preview

D-148 and A-066/A-067 scoped preview: render an accessible explicit recurrence form, named IANA zone, exclusive UTC cursor and next up to three local/UTC timestamp pairs with their signed UTC offsets. Support merged core helper's once, interval, weekly, monthly, last-day, and annual rules only. Display gap skipped/fold earlier policy, missing calendar days, and elapsed interval behavior. Do not convert through device timezone or invent occurrences. A zero-result preview is distinct from invalid input. Clear prior results on every effective form change, and do not silently substitute timezone or rule values.

Use the merged `packages/core/src/calendar-occurrences.ts` pure helper directly for preview and validation. UI adapts explicit text/number fields into its typed inputs and formats returned offsets without duplicating any calendar calculation. No external services, provider, account, natural-language parser, cron, routine persistence, schedule fire, ACL, mutation, or real destination. Synthetic local preview only.

Codex owns the production host integration, architecture and merge. No shared schema/dependency changes or production acceptance claim. The component may be mounted by the approved host using explicit initial values; it never derives a timezone from the device unless the host independently selected one.

## Run and mount

After the standard Node 24 dependency install:

- node packages/ui/calendar-preview/preview.mjs prints the synthetic localhost URL.
- node --test packages/ui/calendar-preview/model.test.ts checks the adapter against merged core output.

Mount createCalendarPreview and mountCalendarPreview with explicit host-selected initial rule, zone and UTC cursor. Changing any input removes old results until a fresh calculation. Zone aliases can resolve to a canonical name; the result shows both entered and resolved names when different. The UTC cursor is exclusive and must be an exact ISO timestamp with millisecond precision and Z. The local timestamp has no offset suffix; a separate signed UTC offset preserves non-hour and historic seconds. The component is a pure preview and provides no save, run, approve or transport method.

The isolated static allowlist includes the exact core helper transpiled in memory, not another calendar engine. The prepared browser.mjs requires a separately available verified Playwright/Chromium and explicit resource permission. Set absolute PLAYWRIGHT_MODULE and CHROMIUM_PATH, and optionally SCREENSHOT_DIR for synthetic evidence.
