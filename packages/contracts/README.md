# First v1 wire slice (proposed)

Use Node.js 24. No provider, runtime dependency or remote service is required. The focused suite uses disposable SQLite for restart witnesses. The separate independent schema verifier uses pinned Python packages only in the test environment. These contracts are for a trusted authority adapter; do not expose the policy functions directly to unauthenticated inputs.

```sh
node --test "packages/contracts/test/*.test.ts"
```

- `v1/wire.ts` exports structural parsers and inferred types. `v1/schemas.json` contains JSON Schema 2020-12 definitions; select a definition, and enable date-time format checking. The TS parser only accepts UTC RFC 3339 instants with milliseconds. Unknown command fields fail; additive response fields are ignored after validation. Unsupported event/operation types stop this slice instead of being silently applied.
- `v1/examples.json` contains a text-message append, one decision, one synthetic effect and one replay page. Message shape and sample queued event match the architecture document. No real people, grants or connected accounts.
- `v1/policy.ts`: `checkMutation` distinguishes a new command, an exact authorized retry, a changed key body and a stale decision version. Resolve the principal, workspace, resource visibility, permission and strong If-Match in the authority. Select the receipt using workspace, subject, epoch, operation, resource and key. A returned replay result must still be within current read access. A new decision requires a trusted DecisionAuthority (current clock, immutable current grant, private pending preview, exact effect). Match approval ID, version, phase, subject, epoch, authorization revision, digest and expiry; a replaced grant with the same numeric revision does not match. The host must atomically bind/consume that decision. `checkApprovalBinding` verifies an already approved synthetic effect against the exact current intent/grant; it does **not** authorize posting to an arbitrary connector, reserve funds, acquire a lease, consume the approval or send anything.
- `v1/replay.ts`: `decodeReplayPage` validates authorized page order and deduplicates persisted identities; it does not decide aggregate application. `planProjection` independently checks current aggregate versions, ignores stale versions while keeping seen identities, and returns `refresh_required` without a next checkpoint for missing aggregate versions. The host is responsible for a verified resource refresh, retry and atomic application of events/seen identities/checkpoint. Authority revision drift requires a new snapshot.
- First-slice limits: opaque IDs of 1–256 Unicode scalar values without C0/DEL or lone surrogates, separate opaque cursors of 1–512 scalar values, nonnegative canonical counters up to 18 decimal digits, message text up to 32,768 Unicode code points per part, 32 parts, 128 unique mentions, 32 distinct attachment digests and 256 events/page. Only text appends, once decisions, an offline demonstration effect and `run.queued` events are implemented. Future variants require Codex review. No root dependency or lockfile change.

The inferred types and exported schema derive from the same declarations. To regenerate the schema from the repository root:

```sh
node --input-type=module -e "import {wireSchemas} from './packages/contracts/v1/wire.ts'; process.stdout.write(JSON.stringify(wireSchemas(),null,2)+'\\n')" > packages/contracts/v1/schemas.json
```

At a transport entry point cap the total command at **1,048,576 raw UTF-8 bytes before decode** and call `parseCommandBytes` on the owned bytes. A direct structural parser is for already bounded internal input. This aggregate cap includes whitespace, escapes and field overhead; the per-field maxima do not guarantee that every combination fits.

Run the independent schema check on Ubuntu x86_64/CPython 3.12 in an isolated virtual environment:

```sh
python3 -m venv /tmp/nimmee-schema-check
/tmp/nimmee-schema-check/bin/python -m pip install --require-hashes --only-binary=:all: -r packages/contracts/test/schema-requirements-linux.txt
/tmp/nimmee-schema-check/bin/python -B packages/contracts/test/schema-check.py
```

The wheel hashes come from official PyPI release metadata. These are test-only packages (jsonschema/jsonschema-specifications/referencing/rpds-py MIT; attrs MIT; typing-extensions PSF), not a new product dependency or vendored code. The independent Draft 2020-12 validator enables the UTC date-time check and verifies examples plus negative bounds. The shared CI integration is tracked separately in #43; do not infer external conformance from structural tests alone.
