# Explicit calendar preview

D-148 and A-066/A-067 scoped preview: render an accessible explicit recurrence form, named IANA zone, exclusive UTC cursor and next up to three local/UTC timestamp pairs with their signed UTC offsets. Support merged core helper's once, interval, weekly, monthly, last-day, and annual rules only. Display gap skipped/fold earlier policy, missing calendar days, and elapsed interval behavior. Do not convert through device timezone or invent occurrences. A zero-result preview is distinct from invalid input. Clear prior results on every effective form change, and do not silently substitute timezone or rule values.

Use the merged `packages/core/src/calendar-occurrences.ts` pure helper directly for preview and validation. UI adapts explicit text/number fields into its typed inputs and formats returned offsets without duplicating any calendar calculation. No external services, provider, account, natural-language parser, cron, routine persistence, schedule fire, ACL, mutation, or real destination. Synthetic local preview only.

Codex owns the production host integration, architecture and merge. No shared schema/dependency changes or production acceptance claim. The component may be mounted by the approved host using explicit initial values; it never derives a timezone from the device unless the host independently selected one.
