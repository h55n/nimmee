# Private device pairing proof

An isolated proof service for a trusted local authenticated member/device broker. It does not create an enrolled device, session, account or authorization grant and must not be exposed directly to a prospective device. No credentials, candidate private key, real network endpoint, identity provider or QR/manual code UI. A caller-provided scope is not an authentication credential. The real broker must ensure each method is invoked by the authorized current role and bind current verified receipt and actual enrollment atomically in the designated identity authority.

The trusted host opens a dedicated private database and supplies its verified current authority clock. The store rejects foreign/attached/incompatible database schemas before schema creation and its own persistent settings. It does not open paths or establish OS file permissions. The broker must own the dedicated opening/lifecycle.

1. Mirror the trusted existing workspace, member, confirming device and current epoch/revision with `installScope`. Only a later monotone authorized revision or epoch can replace a revoked mirror. Keep authority current at each call; this private mirror is not a substitute for host authentication or cross-device revocation.
2. Begin a pairing preview using the exact proposed candidate ID and canonical Ed25519 SPKI public key. A 256-bit random token is created for the trusted challenge channel, valid for 120 seconds. Only its SHA-256 digest is stored. Owner preview via `inspectChallenge` contains no token. Bind the review digest to current scope, exact candidate/key fingerprint, challenge identity, token digest and expiry.
3. The verified existing person explicitly confirms that review digest. The candidate uses its locally held private key to sign the domain-separated canonical bytes returned by `signingBytes`. Never give the private key to the host or this service.
4. The trusted broker verifies current source and calls `consume` on exact scope/id/token/signature. Ed25519 verification succeeds only for the stored candidate identity, confirmed review and fresh unused token. A durable transaction records the non-credential receipt once. Reusing the token does not return a second verification; after a lost response only the current authorized confirmer can look up the receipt with `inspectReceipt`.
5. Revoke outstanding challenges explicitly; scope revocation or monotone revision/epoch advance fences old challenges and receipt reads. A verified receipt is not a token, live device or persisted session. The actual enrollment/revocation step remains outside this module.

At most 8 active challenges per current confirmer and 128 lifetime records per scope in this slice, with no evictions. An active or verified candidate device or key has one proof per workspace epoch; revoked/expired pending requests may be replaced under current authority. A verified device identity is not recycled here. Authoritative clock regression fails closed. Store errors become bounded generic private errors without tokens or keys. No production retention or migration policy is implied.

## Verify
```sh
node --test apps/local/device-pairing/proof.test.ts
node apps/local/device-pairing/benchmark.ts
npm ci --ignore-scripts
npm test
npm run demo
```
The tests generate only synthetic ephemeral Ed25519 key pairs, use disposable SQLite databases and actual child-process proof races/death, and preserve current authority and digest-only storage. The runtime verifier does not launch a process. No live device or actual authentication. See proposed ADR and rollback.
