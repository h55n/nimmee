# A-076 local question workflow

Test-only host for the existing reviewed question model (dependency: #496, exact head 21bb77aef3a90bddf32e2d156c8ecad3c1c17f2e). Do not mount this fixture in a service or use it for real conversations. Model input is reviewed via select, edit, review and explicit confirm. Synthetic provisioner pre-binds actor, workspace, task and question revision; commands cannot appoint a new actor. SQLite records an immutable typed answer and stable receipt ID together in one short transaction. A competing command with the same answer gets the canonical receipt; a divergent answer fails closed. Exact current revision and active actor are rechecked at receipt display, including after held responses. When the response is lost, the current authorized host must explicitly refresh or reselect and read the recorded receipt. Offline drafts and automatic replay/resume are absent.

Use a caller-created disposable in-memory or temporary SQLite fixture. No production database, network calls, credentials, task runner, tool access, billing, approval authority or execution resume are present. The fixture's provisioner and actor are synthetic test data, not a real authentication issuer or storage migration. The production question command, task resumption and authorized durable storage remain separate contracts.

```sh
node --experimental-strip-types --test apps/local/routine-question-workflow/host.test.ts
```

The suite includes new process restart and two independent processes starting with a reviewed pending answer. Their competing divergent confirmations serialize through SQLite. No exact-once external action is asserted: the durable receipt records only a synthetic question answer.
