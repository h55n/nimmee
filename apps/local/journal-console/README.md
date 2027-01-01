# Offline journal console

D-093–D-095 conceptual presentation and supporting A-038/A-040/A-042/A-044/A-075 evidence only. This is a private operator terminal over the merged v1 command validators, LocalJournal and its fixed FakeNoteProvider. It is not the production client or a real model/provider.

## Start and reopen

Use Node 24. A trusted host must create a new empty private fixture directory, owned by the executing user, and select it as the process working directory. On POSIX use mode 0700; on Windows the host must supply a private ACL. Do not use a real workspace, database directory or user profile. Run the absolute path to this module:

```sh
node /absolute/path/to/nimmee/apps/local/journal-console/cli.ts new
```

Enter one UTF-8 line of synthetic note text. Maximum 8,192 input bytes. The terminal creates host-issued run, message and append request IDs and prints bounded private journal page metadata. Its review record contains the exact v1 effect, synthetic scope, waiting version, approval ID, effect identity, intent digest, expiry, stable proof token and decision request ID. All control/format characters in output are escaped literal JSON data. Enter exactly the displayed `approve_once <proof>` or `deny <proof>` line. No other form, arbitrary JSON, path, identity, extra scope or tool is accepted. Decision lines are limited to 96 bytes; input is bounded before copying each chunk. Both lines require LF or CRLF termination. EOF, partial line, invalid or over-limit input do not approve anything.

Leave the fixture directory intact. To reopen the known run, start a new process in the same directory:

```sh
node /absolute/path/to/nimmee/apps/local/journal-console/cli.ts resume <runID>
```

The marker and two existing private synthetic databases must be present. Unknown/foreign entries, symbolic or hard-linked fixture files, missing/empty databases and mismatched provider identity are refused. The marker is a fixture safeguard, not an authentication credential or operating system containment mechanism. The host supplies trusted directory isolation. No path or authority is selected by terminal input.

The console reads the current named run and reconstructs its original waiting proof from the bounded private journal. It displays the independent synthetic provider receipt lookup and current journal status. Nothing is applied on inspection or EOF. After an explicit decision, re-read the proof and use the same existing validated decision command/key. Altered proof or changed decision fails. On an already committed decision, an exact replay keeps one receipt. A dispatching run is reconciled only after explicit replay and a matching existing provider receipt. A dispatching run without a receipt is left unresolved; the console refuses even explicit resubmission. There is no automatic retry, polling, live effect or other run scan. If the process dies before the known run ID is emitted, leave the fixture intact for host inspection; this console cannot discover unrelated runs.

## Evidence

```sh
node --test apps/local/journal-console/console.test.ts
npm test
node scripts/test-focused.mjs
npm run demo
```

Actual child processes drive the terminal through stdin/stdout and independently read each disposable SQLite provider record. Test-only crash entrypoints exercise the core journal's existing fault hooks before and after provider commit; they are not configurable operator commands. For controlled local verification, the trusted test host can set `NIMMEE_CONSOLE_TEST_ROOT` to a private test directory. Tests retain only new disposable synthetic fixtures; no cleanup/deletion is requested. Actual provider, user account, authenticated UI and native execution remain disabled. No product acceptance or production capability is claimed.

Windows startup checks the directory, inheritance and each existing file through a read-only Windows PowerShell ACL query. Unavailable or inconclusive checks stop startup. Resume opens both databases read-only to verify the application, version, provider identity and recorded message before using the normal journal constructors. The trusted host must ensure exclusive storage throughout the session.
