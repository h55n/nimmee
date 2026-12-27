# Browse Nimmee's public connector index

With Node 24, run from the repository root:

```sh
node packages/connectors/catalog/cli.ts search 'google drive'
node packages/connectors/catalog/cli.ts search --limit 100
node packages/connectors/catalog/cli.ts search --limit 100 --after I-002-100
node packages/connectors/catalog/cli.ts inspect airtable
node packages/connectors/catalog/cli.ts inspect I-002-010
```

Search matches every normalized term against the public name, manifest ID and test ID. Results follow ascending test ID. An empty query browses the inventory. Supply the previous page's `nextCursor` as `--after`; a null cursor ends pagination. Inspect accepts an exact manifest ID or test ID. A valid search with no matches succeeds and returns an empty array.

The CLI emits JSON with `source: "indexed-only"`. It reads the canonical public inventory, not vendor manifests or account information. Entries provide three fields only: `testId`, `manifestId` and `displayName`. A match does not indicate access, supported tools, terms, installation, account setup or compatibility. A missing record means only that this public index does not contain it. Verified categories, authors, capabilities, installed state and account filters remain separate integration work.

Exit codes: 0 for success; 1 for a missing exact record; 2 for invalid input; 3 for an unavailable or corrupt index. On failure the command writes a small JSON error to standard error, without catalog content or filesystem paths. It makes no network calls and cannot install a connector or create a grant. The current index has 269 entries. Existing numbered records stay in place when new entries are appended.

```sh
node --test packages/connectors/catalog/test/catalog.test.ts
node packages/connectors/catalog/test/bench.ts
```

These checks exercise the real CLI and real catalog. The separate issue #3 harness tests synthetic lifecycle behavior; this tool does not automatically import or execute those fixtures. Runtime verification here is Linux Node 24; no live vendor or desktop UI acceptance is implied.
