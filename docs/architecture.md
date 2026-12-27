# nimmee system architecture

This document specifies the production target. Component names describe responsibilities, including work that has yet to ship. [Contracts](contracts.md) defines the records, network protocol, transitions and recovery rules.

## Where a job runs

A workspace has **one authority** for writes, approvals, schedules and execution leases. An agent has a preferred executor and a set of required capabilities. The authority can assign an individual step to a different executor only within the user's placement and data-sharing rules.

| Workspace | Authority and storage | What happens when the laptop closes |
| --- | --- | --- |
| Local | Node 24 host, SQLite and a private directory on the device. No account required. | Jobs resume on wake. Show the next missed occurrence and the catch-up choice. |
| Managed cloud, including free | Workers API, PostgreSQL and private R2 objects. Registered devices maintain outbound connections. | Scheduling and inbound events continue 24/7. Eligible work starts on demand within the plan's compute and provider limits. |
| Self-hosted | Headless Node 24 service with SQLite on a single persistent host, or PostgreSQL and object storage for multiple replicas. | Work continues while that server and its dependencies are available. |

Cloud availability includes a durable inbox and scheduler even when no compute session is running. Start an isolated computer for work and suspend it when idle. Release CPU while waiting for approval. Never advertise an unlimited running VM. If allowance runs out, keep the request, explain the resource and next availability, and offer an already authorized device if one is suitable. Never incur an unapproved charge.

**Example.** A weekday routine reads a connected calendar and prepares a brief at 08:00. The cloud executor can complete that step and notify the owner's phone. If the next step must read a local spreadsheet, it checkpoints and shows the required device. On reconnect, the device reads only the granted range. The authority can then request approval to send the brief with the actual recipient and content attached. A missed deadline ends the job without sending.

## Runtime boundaries

```mermaid
flowchart TD
  Clients["Desktop · web · mobile · CLI · SDK"] --> Local["Local or self-hosted Node API"]
  Clients --> Edge["Workers API and channel ingress"]
  Local --> DB["SQLite or self-hosted PostgreSQL"]
  Edge --> PG["PostgreSQL · events and outbox"]
  Edge --> Live["Durable Objects · sockets and alarms"]
  PG --> Relay["Outbox dispatcher"]
  Relay --> Live
  Relay --> Q["Queues · work notifications"]
  Q --> Broker["Lease and policy service"]
  Broker --> PG
  Local --> Runner["Enrolled device executor"]
  Runner -->|outbound claims| Broker
  Broker --> Pool["Isolated cloud executors"]
  Pool --> Gateway["Tool and credential broker"]
  Runner --> Gateway
  Gateway --> Resources["Scoped APIs · models · private objects"]
```

In a local workspace, the host includes the scheduler, lease service, tool broker and filesystem adapter. None of the managed services are required. Using a remote model, visiting a website or connecting an app can still send data off-device. Show the destination and payload categories before connecting.

Use npm workspaces and strict TypeScript. Keep the dependency graph pointed inward.

| Boundary | Owns | Must never own |
| --- | --- | --- |
| Shared contracts and `packages/core` | Versioned wire schemas, pure reducers, placement, permissions, routing and budget decisions. Inject clock, identifiers and limits. | Network, subprocesses, SQL handles or mutable global tenant context |
| `apps/local` | Device identity, local API, SQLite migration, scanner for due work, local capability inventory and process supervision | Cloud administrator credentials or an open network listener by default |
| Desktop, web and mobile | React/Vite web and desktop views, Electron shell, mobile clients, optimistic drafts and encrypted device cache | Direct database access to authority tables, provider tokens or the power to declare a grant |
| Cloud API | Authentication, authorization, workspace commands, webhook verification, short-lived stream tickets and snapshots | A desktop process, long-lived model loop or arbitrary user code |
| Dispatch and execution | Assignments, budget reservations, step checkpoints, model adapters, isolation and lifecycle | Unrestricted connection credentials or a second scheduler for the same workspace |
| Adapters | Provider protocols, connector schemas, artifact streams, exact action previews and receipts | Deciding who is authorized to invoke an action |

The cloud API writes domain rows, change events and outbox rows in one PostgreSQL transaction. A dispatcher publishes wakeups to Cloudflare Queues. The consumer makes the run claimable and signals an executor pool. Only acknowledge a queue message after the database records the handoff or identifies a duplicate. The execution itself can outlive that message. [Queues can redeliver messages](https://developers.cloudflare.com/queues/reference/delivery-guarantees/). A periodic scan finds due work, stale assignments and unsent outbox rows even after a lost wakeup.

One Durable Object per active workspace coordinates live connections and sets its [single alarm](https://developers.cloudflare.com/durable-objects/api/alarms/) to the earliest deadline. On wake it asks the authority to advance due rows, then rearms. On eviction it reconstructs state from the authority. Clients recover from missed notifications by reading the event feed. Store files, screenshots, exports and encrypted browser volumes in private R2 namespaces. Commit file references only after integrity checks. Collect abandoned uploads independently.

### Native computing boundary

Blood handles deterministic CPU work such as scoring candidate agents, selecting context under a token budget and ranking memory matches. Start with one implementation and a reference TypeScript function per operation. Use stable integer scores, bytewise ID tie breaks, bounded arrays and explicit versions. Run the pinned native binary as a restricted child on supported hosts. A Wasm build can use the same vectors on compatible runtimes. The Worker can always use TypeScript.

The wrapper checks the binary digest, protocol version, bounds and output IDs. A timeout, crash, unsupported target or malformed response trips a circuit breaker and reruns the pure operation in TypeScript. Compare shadow results against reference fixtures before increasing rollout. No network, secrets, database handles, policy overrides or autonomous side effects cross this boundary. Use maintained platform libraries for TLS and credential protection, in keeping with the [Blood toolchain's maturity warning](https://github.com/anomalyco/blood#readme).

## Conversations, teams and memory

- **Agent profile.** A creation wizard turns a brief into a reviewable name, avatar, instructions, voice, model, reasoning level, skills and limits. Version edits. Duplicating a profile starts with a fresh session, workspace, browser and grants. Pin, mute, hide, unread and display settings belong to each viewer.
- **Rooms.** A context groups direct chats and rooms. A room owns its instructions, folder, members and responder rule. Route explicit mentions first, then configured lead or automatic selection. In automatic mode filter for membership, capability, availability and budget before optional classification. On low confidence choose the configured eligible lead or request assignment. Record the choice. A group mention creates bounded child assignments under one accountable owner.
- **Tasks.** A root task keeps its owner through threaded progress, replies, reactions, file handoffs and delegated subtasks. Serialize writes to each agent session. A child receives only a task brief, authorized room excerpts and copied artifact handles. Intersect parent and child grants. Limit fan-out, depth, cumulative spend and elapsed time at the root. Reject delegation cycles. The owner composes the final reply after the join condition or shows which children failed. Pause, reassign, stop, archive and restore preserve the audit trail.
- **Context.** Maintain separate sessions per agent and conversation. Build input from pinned instructions, explicit memory, approved references, a versioned summary with source message IDs and a recent window. Reserve room for tool output and completion. Compact before exceeding the model context. Keep the original transcript readable. A model change starts a compatible session from the same history. Avoid sending hidden provider state across providers.
- **Memory.** A note has an owner, visibility, provenance, version and optional expiry. Users can inspect, edit, pin, forget and disable learning. A proposed note from a document or conversation remains untrusted. Filter by current access before retrieval and again before inclusion. Forgetting invalidates derived summaries, embeddings and caches. Never inject private direct-chat memory into a shared room without an explicit share.

## Models, apps and extensions

The provider registry records authentication method, support for streaming, tool control, vision, context size, cost, region and allowed execution locations. Probe installed providers with consent and display the reason a model is unavailable. Test a connection before marking it ready. A per-agent selection can override the workspace default.

| Interface | Intended integrations | Enforcement |
| --- | --- | --- |
| Provider-managed clients and ACP | Codex, Claude Code, Gemini, Grok, Copilot, Cursor, OpenCode, Cline, Kimi, Qwen, Hermes, Devin, Mistral Vibe, Droid, Antigravity and compatible custom agents | Use each provider's supported login and orchestration mechanism only where permitted. Keep device-bound subscriptions on that device. Disable adapters that cannot enforce the selected policy or run them in an appropriately restricted sandbox. |
| Model APIs | OpenAI, Anthropic, xAI, Gemini, Mistral, DeepSeek, Groq, Cerebras, MiniMax, OpenRouter, Workers AI and configured compatible endpoints | The host owns the turn loop, rate limits, accounting, tool calls and cancellation. Fail over only to an opted-in model with equivalent privacy and capability. |
| Local inference | Ollama, LM Studio and approved local endpoints | Bind to the enrolled host. Never silently redirect local prompts to a cloud model. |
| Connected apps | Gmail, Calendar, Drive, Slack, GitHub, Notion, Linear, Airtable, Todoist, Trello, ClickUp, HubSpot, Jira, Shopify, Stripe, Cloudflare and additional catalog integrations through Composio | Separate account connection from the grant to an agent. Distinguish read, draft, send, publish, delete and financial actions. Verify every declared operation independently. |
| MCP client and server | Local stdio, approved remote servers, developer tools and other workspaces | Pin server identity and schema revision. Offer scoped discovery, search, dispatch, wait and interruption. Exclude secret reads, self-approval, destructive administration and takeover. |

These are integration targets. Expose only adapters whose authentication, terms, operating-system support and conformance tests pass. The same rule applies to local executables that carry their own file or network tools. Mount a narrowly scoped tool bridge for each turn. If an engine has ambient actions the broker cannot constrain, restrict its OS environment or mark the requested mode unavailable.

**Skills and sharing.** Store a versioned Markdown playbook, structured manifest, example prompt, assets and declared requirements. Draft and review revisions with a diff. Pin installed versions independently. Accept a file, folder, pasted definition, reviewed repository URL or organization catalog. Parse without running code, bound archive expansion, reject path escapes and preview conflicts. Import assistants from exported profiles, skills and user-selected notes through format-specific readers. Never import live sessions. A reusable team package can include agent definitions, reporting lines, rooms, playbooks, app names and paused routines. Exclude endpoint addresses, credentials, grants, memory, chats, private files and computer images. Preview the exact export and require a separate publish decision.

**External clients.** The CLI and TypeScript SDK use the same commands and stream as the app. Headless runs can wait for descendants and export a manifest with stable exit categories. Embedded clients receive short-lived tokens bound to a workspace, app identity and user. A notes plugin attaches just the selected text or explicitly chosen note. No integration inherits the interactive owner's entire session.

## Computers, communication and unattended work

Each agent gets a distinct browser profile, folder and optional isolated desktop. Run a cloud desktop in a disposable VM or equivalently isolated sandbox on an execution pool outside Workers. Do not share browser cookies between agents. Deny access to host sockets, instance metadata, private networks and control services by default. Apply per-session CPU, memory, disk, egress and idle limits. Restore encrypted volumes only into the same authorized profile. A local VM and a self-hosted sandbox use the same interface. Controlling the user's own computer requires an explicit OS grant, visible indicator and immediate stop control.

The preview receives a short-lived view ticket. Taking control fences agent input, drains pending input, pauses capture to the agent and then grants one human exclusive input. During sign-in block model-visible frames, DOM inspection, clipboard reads, traces and recordings. A disconnect leaves the computer paused. Only a fresh human release permits a new agent lease. Reset destroys the active volume and revokes tickets. Restoring a selected checkpoint creates a new volume and generation after preview, with external app state left untouched.

| Surface | Behavior and limits |
| --- | --- |
| Desktop | Tray, menu bar or compact status panel, dock, configurable hotkeys, themes, accessible notifications and deep links. A screen question captures a user-selected area with annotation and redaction before upload. Follow the [Electron security checklist](https://www.electronjs.org/docs/latest/tutorial/security) with sandboxed views, context isolation, a narrow preload bridge, sender checks and blocked untrusted navigation. |
| Mobile and web | Pair through a short-lived challenge confirmed on an existing authorized session. Cache a bounded view, show pending drafts and approvals, receive content-minimal push notifications, and reconnect by cursor. Require online validation for control and approvals. |
| Voice and meetings | Support dictation, per-agent read-aloud, interruptible calls and voice selection across local voices, local speech servers and approved cloud providers. Indicate active capture. For a meeting, confirm the target, disclose transcription and model access, require participant consent, and offer immediate leave. A spoken instruction can open an approval card. Sensitive actions require authenticated confirmation. |
| Telegram | Pair a bot and allowlisted chat, topic and sender. Use a verified webhook or one long-poll consumer per bot, following the [Bot API](https://core.telegram.org/bots/api#getting-updates). Deduplicate updates and map replies and attachments to one authorized thread. |
| WhatsApp Business | Use the official platform only for an eligible use case, account and jurisdiction. Validate opt-in, opt-out, current messaging window, template requirements and human escalation against the [messaging policy](https://business.whatsapp.com/policy) and current platform terms. Block activation when general assistant use is ineligible or eligibility is unknown. |
| Personal WhatsApp | Default to user-initiated sharing into nimmee and a reviewed draft handed to the official client for the person to send. Enable automated access only if a sanctioned interface explicitly permits it. Do not collect linked-device sessions or automate a consumer account via browser control. |

Treat incoming messages, web pages, tool output and attachments as untrusted content. An external sender cannot confer workspace authority. A channel notification can link to a decision in a verified client. Group replies, forwarded text and callback payloads cannot approve a privileged operation.

**Routines.** Parse natural language into a preview with timezone, next occurrences, action scope, spending ceiling, missed-run policy and destination. Support one-off, weekday, interval with active window, cron, app events and authenticated webhooks. Explicitly resolve daylight-saving gaps and repeated times. Give users pause, test, run now, history, edit and disable. A proactive review is a separate, user-scoped routine. It tracks selected topics, plans, deadlines and permitted inboxes or calendars. Group similar alerts, observe attention budgets and quiet hours, privately notify the owner in shared contexts, and stop when a plan ends. No background send permission follows from review permission.

## Identity, backups and operations

Local setup can start without registration. For remote use, support verified email sign-in, revocable device sessions and step-up authentication for sensitive changes. Authorize each request against current membership, resource visibility and role. Workspace owners manage membership and export. Administrators manage policy and templates. Operators run authorized tasks. Viewers read permitted history. Grant approval rights separately for the affected resource. Use tenant-scoped foreign keys and PostgreSQL row policies as defense in depth.

Keep credential values in the OS key store, an approved password manager such as 1Password, or a managed vault protected by a separate key service. Display configuration status and expiry only. Bind credential use to the selected account, action and target origin. Prefer a brokered API call. For browser fill, revalidate the destination and enter protected mode. Revoke sessions and outstanding grants after disconnect. Reject redirects to an unapproved destination. Redact tool errors, traces and diagnostics before persistence.

Use a consistent database snapshot and a manifest of immutable object versions for an encrypted portable backup. Exclude device keys, active leases, browser login state and live grants. Verify format, integrity, capacity and migration compatibility in staging. A restore creates a quarantined workspace with schedules paused and connectors disconnected. Let the owner inspect it before switching. A reset distinguishes device cache, agent memory, computer volume and whole workspace. Preview affected items, require reauthentication for destructive changes, revoke old access and prevent stale client uploads. A restore cannot reverse an external send or payment.

### Release gates

1. **Build and verify.** Pin Node 24, npm lockfile, Blood compiler and target digests. Run strict compilation, unit and contract tests, native parity tests, migration tests from supported versions and packaging smoke tests on macOS, Windows and Linux. Exercise mobile reconnect, keyboard navigation, screen readers and reduced motion.
2. **Stage real boundaries.** Provision distinct development, staging and production databases, queues, dead-letter queues, buckets, secrets and execution pools. Test on real staging bindings with provider test accounts. Exercise forged callback rejection, cross-workspace reads, revoked memberships, lost device connections, duplicate delivery, daylight-saving transitions, executor death after dispatch and takeover races.
3. **Roll out.** Apply additive schema migrations before compatible readers, then writers and background backfills. Canary by workspace. Keep old readers working until minimum client versions advance. Drain leased work on rollout. Roll back code or disable the adapter before retiring columns. Sign desktop and mobile releases and verify updates.
4. **Observe and recover.** Correlate request, task, run, step, effect and provider receipt IDs. Track due-work lag, queue age, lease expiries, ambiguous effects, device wait, approval age, provider errors, isolation failures, spend and fallback frequency without logging prompt contents. Page on stalled scans, unexplained duplicate effects or a tenant isolation failure. Stop affected dispatch, preserve redacted evidence, resolve receipts and replay only safe work. Rehearse point-in-time recovery and verify object manifests before reopening writes.
