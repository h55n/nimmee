# Private routine question review fixture

A-076, issue [#495](https://github.com/h55n/nimmee/issues/495). Choose or enter an answer, review the exact value and selected workspace, task, question and revision, and confirm explicitly. An exited synthetic run's question stays visible. Recording a fixture answer does not resume a task or grant tool access.

The preview uses local fictional questions and memory only. It never calls a service, persists an answer, queues offline work, retries after an uncertain result, or automatically resumes. Choice labels must remain distinguishable after compatibility normalization, ignoring invisible formatting, whitespace and case; ambiguous choice payloads are rejected. Escape cancels review from the review heading or an action without submitting. A different scope, disconnected session or newer question clears the review. A late response cannot replace a newer view. Each attempted revision remains blocked for the lifetime of this fixture, including after reconnect; reload resets fixture memory, not production state. Private answer kinds and actual pending-question persistence and resume authority are outside scope.

From a checkout with the root dependencies installed:

```sh
node --test packages/ui/routine-question-review/model.test.ts
node packages/ui/routine-question-review/preview.mjs
```

The browser proof requires a local Playwright installation and a Chromium executable with sandboxing available:

```sh
PLAYWRIGHT_MODULE=/absolute/path/to/playwright/index.mjs \
CHROMIUM_PATH=/absolute/path/to/chromium \
node packages/ui/routine-question-review/browser.mjs
```

Set `QUESTION_SCREENSHOT_PATH` to capture the reviewed fictional answer at mobile width. The proof uses sandboxed Chromium and covers 320, 390 and 1440 CSS px at 200% text. Do not use a real user session.
