# Nimmee · Agents and automation

Each unchecked item is a proposed requirement. Run the acceptance scenario on each supported host and client. Record the build, environment and evidence against the stable ID. For lists, test every named option independently.

## Agent lifecycle

- [ ] **A-001 · Create from plain language** — Describe a role on desktop or phone, revise one section and confirm the proposed profile before starting a process.
- [ ] **A-002 · Edit profile** — Change name, job, instructions, avatar, color, chat backdrop and notification preferences independently. Cancel restores saved values.
- [ ] **A-003 · Welcome and suggestions** — Show a new agent’s greeting and suggestions derived from permitted local history. Empty history yields generic prompts.
- [ ] **A-004 · Workspace** — Launch two agents in separate folders. Set a project directory and verify relative commands start there, including Gemini.
- [ ] **A-005 · Standing instructions** — Edit the local instructions file externally. Reload on the next turn and flag concurrent edits.
- [ ] **A-006 · Duplicate** — Clone configuration and selected skills into a fresh identity. Confirm empty history, new workspace and explicit access review.
- [ ] **A-007 · Organize** — Pin, hide, restore, mark unread, reorder, search and copy a conversation identifier from the contact menu.
- [ ] **A-008 · Bulk controls** — Pause, wake or stop all agents from a paired phone. Pause holds queued work and stop cancels active work.
- [ ] **A-009 · Delete** — Preview dependent threads, routines and shares. Confirm removal and close outstanding waits for this identity.
- [ ] **A-010 · Transfer** — Move a selected agent between hosts with progress, conflict review and destination verification before retiring the source.
- [ ] **A-011 · Templates** — Import a reviewed profile from a file or a supported legacy export. Report unsupported fields and missing tools.
- [ ] **A-012 · Portable team** — Preview YAML front matter plus Markdown from disk or a public repository. Recreate roles, lead, rooms, skills, pictures and connector checklist.
- [ ] **A-013 · Share** — Export a folder or publish a reviewed package. Scan for private URLs, secrets, grants, chats, memory and workspace data. Install with connections disabled and routines paused.
- [ ] **A-014 · Organization library** — An administrator publishes a versioned template. Authorized members install it with reviewed skills and see updates without overwriting local changes.
- [ ] **A-015 · Departments** — Assign reporting lines, reorder and rename departments. Preview a lead’s cleanup plan, remove only empty groups and undo the change.

## Runtime and models

- [ ] **A-016 · Native engines** — Run a streaming tool turn, resume and cancel with Codex App Server, Claude Code and Grok Build. Preserve native session IDs separately.
- [ ] **A-017 · ACP engines** — Exercise discovery, login, streaming, approval and cancellation for Grok CLI, OpenCode, Gemini CLI, Cursor, Cline, Kimi, Devin, Copilot, Mistral Vibe and Hermes.
- [ ] **A-018 · Additional engines** — Run capability fixtures for Pi, Qwen, OMP, Qoder, Kiro, Droid, Command Code, Muse Code, MiniMax Code and Google Antigravity. Display license or plan restrictions before activation.
- [ ] **A-019 · API models** — Test model discovery, usage and errors for OpenAI, Anthropic, Bedrock, xAI, Google AI Studio, Mistral, MiniMax, DeepSeek, Meta Muse, Cerebras, Groq, Greenference, ModelGo, Inception and OpenRouter.
- [ ] **A-020 · Local models** — Detect Ollama and LM Studio. Run offline with local credentials and verify no remote model fallback.
- [ ] **A-021 · Custom engines** — Configure an executable, arguments and environment for ACP or a compatible endpoint with model ID, headers and protocol. Distinguish Chat Completions, Responses and Anthropic capabilities.
- [ ] **A-022 · Provider settings** — Detect installed binaries, support custom paths and explicit updates. Preserve versions in use and show missing dependencies per host.
- [ ] **A-023 · Credentials** — Support browser, device and key sign-in where available. Hot reload saved settings and expose only configuration status. Personal plans stay within authorized chats.
- [ ] **A-024 · Model catalog** — Display defaults, account-specific models, cost and unavailability reasons as each provider responds. Keep configured entries visible on empty results.
- [ ] **A-025 · Reasoning** — Select automatic or supported effort per model. Reject unsupported custom endpoint values with the accepted choices.
- [ ] **A-026 · Thread overrides** — Switch the default mid-chat. Unpinned threads follow it, pinned threads retain their selection and descendants inherit the pin until reset.
- [ ] **A-027 · Provider switch** — Preserve visible history, attachments and pending tasks across a driver change. Start a replacement session with a scoped summary when native continuation is unavailable.
- [ ] **A-028 · Account rotation** — Exclude a signed-out or exhausted account even during background work. Skip full backups until reset and explain exhaustion.
- [ ] **A-029 · Model fidelity** — Reject an unavailable paid model with a recovery choice. Require explicit authorization for fallback and display the actual model used.
- [ ] **A-030 · Usage** — Show per-turn tokens, duration, cost, compaction and background usage by agent, provider and member. Reconcile totals after restart.
- [ ] **A-031 · Limits** — Apply daily and monthly token or spend limits per tenant. Stop admission for the capped tenant while another continues.
- [ ] **A-032 · Context** — Show measured or estimated capacity and adjustable compaction threshold. Preserve the indicator after idle shutdown and restart.
- [ ] **A-033 · Compaction** — Compact before exhaustion using the active model’s window, including smaller room participants. Wait for background tools and preserve unresolved requests.
- [ ] **A-034 · Recovery** — Simulate transient authentication and network failures, a missing Gemini signature and a rejected resume. Bound retries and preserve one visible result.
- [ ] **A-035 · Process lifecycle** — Release idle workers, reconnect on demand and isolate a stalled provider from other switches. Reject late events from closed turn IDs.
- [ ] **A-036 · Subagents** — Display running, resumed and stopped helpers. Block unsupported detached helpers whose results cannot return to the conversation.

## Conversations and collaboration

- [ ] **A-037 · Threads** — Create, rename, search, pin, archive, restore, delete and choose a main conversation. Opening a deep link selects the correct host and message.
- [ ] **A-038 · History** — Load older pages beyond 20,000 messages. Reconnect during a stream and reconcile by stable event ID without duplicate output.
- [ ] **A-039 · Composition** — Persist drafts, quoted replies, reactions, mentions, inline edits and attachment previews. Retain uploads across navigation and block sending incomplete files.
- [ ] **A-040 · Queue** — Persist FIFO order through crash recovery. Pause, resume, reorder, move, edit or cancel waiting messages. Show dependencies on unsent predecessors.
- [ ] **A-041 · Scheduling fairness** — Prioritize interactive requests over automation on the same worker. Give an automation waiting five minutes the next free slot.
- [ ] **A-042 · Progress** — Stream meaningful tool and plan steps with elapsed time, expandable evidence and cancellation. Suppress setup noise and unchanged progress loops.
- [ ] **A-043 · Questions** — Render choices, free text and private input inline. Preserve focus and progress across devices and accept exactly one answer.
- [ ] **A-044 · Approvals** — Show proposed command, file diff, tool arguments, account and target. Bind allow or deny to the exact action and invalidate changed requests.
- [ ] **A-045 · Permission levels** — Expose supported ask-first, workspace and full-access modes with effective limits. Test native and broker checks on local and remote computers.
- [ ] **A-046 · Saved grants** — Allow scoped exact read operations and revoke them centrally. A changed argument, outbound action or another user requires fresh authorization.
- [ ] **A-047 · Room settings** — Set roster, shared instructions, working folder and responder mode per room. Keep two rooms using the same agents isolated.
- [ ] **A-048 · Routing** — Test explicit mentions, lead, everyone, mention-only and automatic selection. Use a configured decision model or fall back to the lead on ambiguity.
- [ ] **A-049 · Decision model** — Test Workers AI, Jev, OpenRouter and custom decision endpoints independently. Disable routing or extraction without disabling execution.
- [ ] **A-050 · Shared task** — Give one agent ownership of a channel task. Stop, resume, reassign, archive and restore with the shared plan and history intact.
- [ ] **A-051 · Delegation** — Pass a bounded request, files and expected result to a teammate. Show sender, recipient, status, reply and cancellation in both chats.
- [ ] **A-052 · Handoffs** — Enforce the channel’s handoff budget. Preserve the original requester through a second transfer and surface usage-limit or unavailable-recipient blocks.
- [ ] **A-053 · Room plans** — Carry standalone plans across agent boundaries. Match progress to the original task and prevent circular delegation.
- [ ] **A-054 · Lead inbox** — Answer a delegate’s question in the lead chat. Route the answer to the original wait and clear the card everywhere.
- [ ] **A-055 · Agent policy** — Restrict who may initiate contact, read history or send files. A delegated worker inherits the caller’s narrower scope.
- [ ] **A-056 · Human work** — Assign a person a task with due time and evidence. Track acceptance, blocker, completion and reassignment in the team inbox.

## Memory and skills

- [ ] **A-057 · Memory files** — Load bounded standing notes, retrieve topic notes on demand and keep dated logs. Show loaded size, source links and local folder access.
- [ ] **A-058 · Memory controls** — Disable recall, maintenance, memory tools and automatic logging while idle. Preserve files and disclose direct filesystem access separately.
- [ ] **A-059 · Revision history** — Detect simultaneous user and agent edits. Offer a diff, preserve both versions and undo a selected revision.
- [ ] **A-060 · Review** — Promote, correct, expire, archive, restore and search notes across languages. Verify a corrected archived fact supersedes stale recall.
- [ ] **A-061 · External memory** — Select Hindsight, Mem0 or local notes. Indicate storage location, sharing scope and cost. Restore local notes when external substitution ends.
- [ ] **A-062 · Shared memory** — Share explicitly chosen facts within the permitted group. Keep personal and external-chat memory isolated.
- [ ] **A-063 · Skills** — Discover local folders, install, enable, disable and inspect instructions and tools per agent. Publish only after reviewing files and permissions.
- [ ] **A-064 · Skill versions** — Pin or update revisions, preserve local edits and recover a damaged latest revision. Keep other agents pinned until approved.
- [ ] **A-065 · Skill distribution** — Apply one reviewed skill to selected agents or all agents from a paired phone. Show partial failures and per-agent rollback.

## Routines and proactive work

- [ ] **A-066 · Schedule** — Parse natural language into a validated schedule with zone and next three dates. Edit, pause, resume, undo and test without changing the next scheduled run.
- [ ] **A-067 · Calendar rules** — Test one-off, interval, weekly, monthly, last-day, annual and cron schedules across DST, missing dates and device zone changes.
- [ ] **A-068 · Check back** — Set a one-time reminder with a condition and a destination. Complete once and show that no recurring end date is required.
- [ ] **A-069 · Routine settings** — Choose model, instructions, run limits, end time, folders and reusable recipes. Preserve unchanged timing on title edits.
- [ ] **A-070 · Triggers** — Run on app events, incoming webhooks, repository changes, manual requests or script results. Deduplicate repeated event IDs.
- [ ] **A-071 · Preconditions** — Check mail, calendar, earlier runs or a local script before inference. Record skipped ticks with zero model calls.
- [ ] **A-072 · Script inputs** — Validate arguments, timeouts and output contracts. Reject edits that would replace stored secrets with masked text.
- [ ] **A-073 · Background execution** — Use a dedicated routine thread and post one result to the originating conversation. Allow the user to continue chatting during execution.
- [ ] **A-074 · Quiet completion** — Support silent success, change-only alerts and complete recurring status reports. Record each outcome in the run log.
- [ ] **A-075 · Recovery** — Handle clock skew, missed ticks, host restart and a slow saved chat. Retry bounded failures without repeating committed side effects.
- [ ] **A-076 · Pending decisions** — Keep unanswered questions actionable after a scheduled run exits. Resume the correct task on response.
- [ ] **A-077 · Run history** — Show schedule, trigger, evidence, duration, cost, failure, retry and cancellation. Export a revocable calendar feed.
- [ ] **A-078 · Routine chains** — Forward a result to selected agents with recorded step inputs. Stop the chain and prevent later links from starting.
- [ ] **A-079 · Workflow editor** — Build a versioned graph of agents, model choices, conditions, approvals and outputs. Validate branches, undo edits and inspect step state.
- [ ] **A-080 · Follow-ups** — Extract commitments from a main chat. A short reply updates the intended task and a changed or completed plan cancels obsolete reminders.
- [ ] **A-081 · Personal controls** — Set global pause, host selection, attention budget and topic switches for deadlines, replies, next steps and ideas. Preserve settings during unrelated edits.
- [ ] **A-082 · Sources** — Connect mail and calendars independently. Show last review, exclusions, errors and usage. Revoking a source stops future checks.
- [ ] **A-083 · Today** — Rank up to three items across hosts with pinned and urgent work prioritized. Group notifications privately even for shared chats.
- [ ] **A-084 · Follow-up history** — Open source messages, snooze, dismiss, complete and restore. Synchronize changes to the owning host and suppress duplicate alerts.

