# Public repository safety

Never commit or paste credentials, cookies, bearer tokens, signing material, customer data, private URLs containing keys, session databases, real transcripts or unredacted provider errors. This applies to screenshots, generated bundles, issue text, PRs, Git history, recordings, CI output and prompts. Only use synthetic examples. Use OS credential storage locally and managed secrets in hosted environments. Public clients receive scoped short-lived grants. Never embed master secrets in shipped binaries, client environment variables or desktop preload bridges.

Install [Gitleaks 8.30.1](https://github.com/gitleaks/gitleaks/releases/tag/v8.30.1) on PATH and run `git config --local core.hooksPath .githooks` in every clone. Inspect staged files before committing. Run `gitleaks git --redact --log-opts=--all .` before pushing. Stop on any finding. Never whitelist a directory or bypass a hook. A maintainer must review any fingerprint exception. CI repeats detection after push. Review workflow and scanner changes manually. Never run untrusted PR code with privileged tokens or secrets.

Report suspected exposure privately via GitHub's Security tab if available, or directly to a maintainer through a verified private channel. Supply file location, commit and impact only. Never post the value. Immediately revoke and rotate at the issuer, stop affected jobs, investigate usage and affected artifacts, notify owners, then coordinate history cleanup and rescanning. Removing a line cannot invalidate a leaked credential.

Traffic metrics are aggregate. Staff may review public interactions and authorized access lists. Never fingerprint readers or attempt to identify anonymous visitors. Keep operational monitoring reports private.
