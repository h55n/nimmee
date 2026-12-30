# Scoped cohort native benchmark

Run from repository root using Node 24.24.0 (native SQLite, no dependency install needed for this command):

```sh
node apps/local/history-query-bench/bench.mjs --selected=101 --unrelated=200 --samples=4 --writes=100 --scope-only=1
node apps/local/history-query-bench/bench.mjs --selected=4096 --unrelated=16384 --samples=4 --writes=2048
```

Default is 4096 selected, 16384 unrelated, 8 samples, 2048 write rows. Bounds: selected 101–4096, unrelated 0–32768, samples 4–32, writes 100–4096. The optional scope-only diagnostic is off by default; enable it only when selected × (selected + unrelated) ≤ 500,000. Without the per-run event index it can repeatedly scan the whole workspace for each selected run. The program emits JSON with exact source/candidate SHA-256, input dimensions, per-sample metrics and correctness witnesses; assertion or cleanup failure produces nonzero exit. It accepts no path, credential, remote destination, or live database. All data is newly generated and synthetic.

Three main read variants (plus the small opt-in scope-only diagnostic) use byte-identical checkpointed logical seeds and disposable clone files: baseline, index-only, scope-and-index, and scope-only when enabled. Candidate source is generated in owned scratch from the exact checked-in journal and dependencies, fail closed on source drift. Only the scoped cohort join and corresponding three bound-parameter lists change. No production code or migrations are modified. Optional indexes exist only in disposable databases. Before and after correctness reads, row evidence hashes must match; original and candidate first/second/mid/tail responses are exact serialized byte-equal. Current owner/workspace negatives, later append anchor exclusion, selected-cap refusal at 4097, off-page cancellation and stale continuation are exercised.

Connection-cold measures constructor plus first history/directory pair, not cold disk or OS cache. Warm timings measure individual actual native calls. Variants alternate forward/reverse per round; two warmups each. Write costs compare actual native creates/cancels with and without optional indexes in ABBA fresh files. The closed/checkpointed file size and verified run/event/receipt counts are recorded. No production latency/SLA, cross-platform, network, migration or user-data guarantee. See [ADR 331](../../../docs/decisions/331.md).
