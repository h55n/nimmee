# Local profile console

From the repository root with Node 24.24.0, run `node apps/local/profile-console/main.ts` in an interactive terminal on a private, unsynced account.

Choose `new` and enter a name and role. The role supplies the initial instructions verbatim. Choose a numbered setting to revise it, then choose `save` and type the displayed confirmation. Any other confirmation cancels. Use `view`, `edit` or `history` and the profile number shown in the list. Type `next` when offered to see more. Enter `quit` to close.

Profiles and earlier versions are stored unencrypted under `.nimmee-local-profiles/profiles.sqlite` in the OS account home. Keep this directory private. Windows relies on inherited account permissions. Never enter credentials or use a shared terminal. There is no remote account, provider, agent execution, notification delivery or automatic tool access. A role description is a starting point for manual editing.

Run `node --test apps/local/profile-console/console.test.ts` for disposable SQLite checks.
