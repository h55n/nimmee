# Local provider candidate inventory (partial A-022)

Run on a Linux Node 24 host as a local, deliberate settings operation. Provide one host label (not a machine identifier), explicitly consent to the named roots and select the providers to inspect.

```sh
node packages/connectors/provider-inventory/cli.ts --consent --host local --root /usr/bin --root /usr/local/bin --provider codex --provider claude --provider gemini --provider opencode --provider ollama
```

A custom path replaces discovery for its selected provider. It is a direct child of a named root. For example, an operator can supply `--root /opt/selected-bin --provider codex --custom codex '/opt/selected-bin/custom-codex'`. The example paths are not scanned by default. Select up to eight absolute, non-symlink directory roots; up to five distinct providers; full paths up to 1,024 UTF-8 bytes and sixteen components, each up to 255 bytes. Directory aliases, symlinks, traversal, duplicate roots, unknown providers and nested custom paths outside the selected root fail closed. A custom path cannot fall back to other directories.

The JSON result includes the provided host label, ordered provider IDs, each attempted root's zero-based index, documented/custom source, and one of candidate, missing, not-executable, unsafe-file, inaccessible, or root-unavailable. A provider's summary is candidate-found, no-candidate (only missing/non-executable) or indeterminate. Candidate is a regular file with an execute mode bit, not a verified installation or permission to launch it. Version is unverified and connection untested even when a candidate exists. No raw paths or filesystem exceptions enter results. A normal inventory exits 0; denied, invalid-request, unsupported-host or inventory-unavailable exit 2. There is no implicit PATH discovery, shell, executable content reading, execution, version query, update, provider call, authentication, account or entitlement lookup. A symlinked package-manager launcher is unsafe-file, not verified missing or installed.

The internal host API is `inspectProviders(context, selection)`; context supplies consent, host label and roots from the trusted local caller. Selection contains provider IDs and an optional provider-to-custom-path map. Do not expose the context parameter to model, remote client or tool input. This module does not issue scopes or prove ownership. The UI/desktop service must establish consent separately. It does not implement version retention, updates, provider installation, account readiness or the Windows/macOS adapters.

The Linux directory implementation anchors each opened directory with procfs and checks matching directory identity. It opens no symlink directory components and inspects no symlink target. Root directory handles remain pinned if a path is renamed or replaced after opening. Explicit root consent includes directory objects reached through mount points. File metadata remains a snapshot and may become stale as installations change. Do not use it to launch a file or authorize a model route.

## Evidence for the documented command names

These sources establish command names only. They do not establish support, current account entitlements, installed versions or permission to operate a provider.

- [Codex README](https://github.com/openai/codex/blob/main/README.md): codex.
- [Claude Code quickstart](https://code.claude.com/docs/en/quickstart): claude.
- [Gemini CLI installation](https://geminicli.com/docs/get-started/installation/): gemini. Its lifecycle/availability can change; this checks the name only.
- [OpenCode documentation](https://opencode.ai/docs/): opencode.
- [Ollama CLI reference](https://docs.ollama.com/cli): ollama.
- [Linux open flags](https://man7.org/linux/man-pages/man2/open.2.html), [proc file descriptors](https://man7.org/linux/man-pages/man5/proc_pid_fd.5.html), [Linux filesystem magic constants](https://github.com/torvalds/linux/blob/master/include/uapi/linux/magic.h) and [Node filesystem API](https://nodejs.org/api/fs.html) underpin the metadata-only host path policy.

## Verification

```sh
node --test packages/connectors/provider-inventory/test/*.test.ts
node packages/connectors/provider-inventory/test/bench.ts
```

Run against disposable local test directories only. No provider executable runs in these tests. No provider connectivity or cross-platform product acceptance claim. The CLI and its API can be removed together, with no stored configuration or provider state migration.
