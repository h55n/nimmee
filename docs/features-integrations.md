# Nimmee · Integrations and connected devices

Each unchecked item is a proposed requirement. Run the acceptance scenario on each supported host and client. Record the build, environment and evidence against the stable ID. For lists, test every named option independently.

## Catalog and authorization

- [ ] **I-001 · Catalog** — Search, filter and inspect app, skill and agent cards by category, author and capability. Show setup prompts, terms, required permissions and host compatibility.
- [ ] **I-002 · Plugin coverage** — Validate discovery, installation, tool listing and removal against all 269 reference manifests. Keep a versioned inventory and record individual exceptions. A catalog listing alone grants no access.
- [ ] **I-003 · Managed connectors** — Connect Gmail, Slack, GitHub, Notion, Linear and other Composio apps. Reuse a session, refresh status and route each tool to the intended account.
- [ ] **I-004 · Custom connector project** — Switch to a project or personal key and show which connections need reauthorization. Test custom OAuth registration for Xero, Buffer and X posting.
- [ ] **I-005 · Multiple accounts** — Name two accounts of one service and select one explicitly. An ambiguous request prompts for a choice. Disconnecting one preserves the other.
- [ ] **I-006 · Agent access** — Set off, read or read and write per account and per agent. Deny an unapproved write even when requested through a delegated task.
- [ ] **I-007 · Team ownership** — Distinguish personal and shared grants. Verify a revoked member loses access immediately and a remote task receives only its permitted tools.
- [ ] **I-008 · Connection state** — Synchronize pending, connected, expired, unavailable and revoked status across settings, chat and paired clients. Cancel a pending login from a phone.
- [ ] **I-009 · Authentication** — Test device code, browser OAuth, deep link, loopback and manual redirect completion. Reject replay, mismatched state and wrong host.
- [ ] **I-010 · Joined servers** — Complete login on the member’s device and store the grant on the executing host. Explain host-only app prompts and vault approvals that require local interaction.
- [ ] **I-011 · Secrets** — Accept passwords and keys only over authenticated encrypted transport. Verify masked settings, logs, diagnostics, model context and exported packages.
- [ ] **I-012 · Outbound approval** — Display account, target, exact content and attachments before a post or send. Revalidate the grant and payload at execution.

## External messaging

- [ ] **I-013 · Channel bridge** — Bind each external workspace or chat to one host. Create a configurable routing agent and preserve conversation boundaries and sender identity across restarts.
- [ ] **I-014 · Slack installation** — Authorize a workspace via OAuth. Join public channels with explicit consent, require invitations for private channels and handle newly created channels.
- [ ] **I-015 · Slack conversation** — Handle mentions, direct messages and threaded replies. Keep workspace facts within the workspace and route answers through one visible app identity.
- [ ] **I-016 · Slack team relay** — Verify signed member mapping and team-scoped access. Keep the Slack token on the relay. Expose managed team and personal modes only where supported.
- [ ] **I-017 · Discord installation** — Require Manage Server for authorization. Route server mentions and replies retaining the mention. Direct messages return channel guidance.
- [ ] **I-018 · Discord history** — Provide up to ten recent messages from the preceding fifteen minutes. With no Message Content intent, expose only available mentions and files.
- [ ] **I-019 · Telegram managed bot** — Link a direct chat or group with a single-use 15-minute code. Keep the shared token on the relay. Forward ordinary Start messages without a link code.
- [ ] **I-020 · Telegram personal bot** — Pair a user-managed bot with a six-digit code expiring in ten minutes. Support explicit group linking and disclose visibility to all members.
- [ ] **I-021 · Telegram routing** — Separate direct chats, forum topics and reply chains. Test mentions, replies, privacy mode, administrator requirements, voice notes and file retrieval.
- [ ] **I-022 · WhatsApp agent API** — Bind each personal key to one agent, up to five. Reject group posts and deliver a new answer without editing a progress message. Reconnect without losing history.
- [ ] **I-023 · WhatsApp linked device** — Pair a personal or dedicated number. Test self-chat, approved contacts, group allowlists, dedicated-number pairing codes and revocation.
- [ ] **I-024 · WhatsApp groups** — Support mention-only and every-message modes. Use platform mention metadata and normalize both number forms. Report missing or ambiguous tags.
- [ ] **I-025 · WhatsApp delivery** — Show receipt and typing where supported. Replace progress within the edit window or post a fresh answer after it. Explain invalid numbers.
- [ ] **I-026 · Message actions** — Restrict stop, cancel and approval buttons to the original requester. Prevent role and mass notifications. Test unsupported controls with text alternatives.
- [ ] **I-027 · History and files** — List accessible places, search scoped history and fetch files on demand. Show truncation and retention limits. Enforce the 90-day Telegram cache and remove deleted content.
- [ ] **I-028 · Proactive posts** — Require an explicit destination and post action. A scheduled reply stays in its own chat unless a posting tool is called.
- [ ] **I-029 · Disconnect** — Revoke tokens and release routing ownership. Warn before deleting a last integration agent or conversations. Preserve state on failed revocation.

## Mail, calendars and productivity

- [ ] **I-030 · Mail setup** — Detect IMAP and SMTP settings, support implicit TLS and STARTTLS, validate certificates and handle local Proton Mail Bridge separately.
- [ ] **I-031 · Mail synchronization** — Cache folders and threads, expose synchronization status and recover after network loss. Reading a preview preserves unread state.
- [ ] **I-032 · Mail search** — Search by account, person, date and text. Read complete bodies above 5 MB and link each result to the original thread.
- [ ] **I-033 · Mail rendering** — Show plain text, sanitized HTML, inline pictures, attachments, recipients and quoted history. Block remote tracking by default.
- [ ] **I-034 · Mailbox actions** — Mark read or unread, flag, label, move, archive and delete. Verify the destination on the server before reporting success. Surface partial archive failures.
- [ ] **I-035 · Drafts** — Compose, reply, reply all and forward with templates, signatures, dictation, suggested replies, Cc, Bcc and files. Persist draft edits across clients.
- [ ] **I-036 · Sending** — Test confirmation and explicitly enabled countdown modes. Record SMTP acceptance once, reconcile Sent by Message-ID, preserve Bcc privately and avoid blind resends.
- [ ] **I-037 · Mail workflows** — Trigger a scoped triage or reply draft from new mail. Keep user approval pending until the exact draft is authorized.
- [ ] **I-038 · Google workspace** — Use an agent-enabled custom OAuth client. Verify Gmail, Calendar, Drive, Docs, Sheets, Slides, Tasks, Chat and Contacts individually and report missing scopes.
- [ ] **I-039 · Google managed client** — Limit Drive to created files, editors to supplied links and Chat to sending. Expose Calendar, Tasks and Contacts. Offer separate Gmail setup.
- [ ] **I-040 · Microsoft** — Connect Outlook Mail and Calendar with Graph. Test read, draft, send and event updates under separate scopes.
- [ ] **I-041 · iCloud** — Authenticate with an app-specific password. Read, create and edit calendar events with correct time zones and recurrence.
- [ ] **I-042 · Calendar actions** — Check availability, create invitations, update participants and cancel events. Preview changes and handle stale revisions.
- [ ] **I-043 · GitHub** — Use device authorization with selected repositories. Test code access, pushes, pull requests and repository triggers. Distinguish account sign-in from repository grants.
- [ ] **I-044 · Social publishing** — Read and search X with an eligible plan or key. Schedule, edit and publish via Postiz. Require separate posting authorization.
- [ ] **I-045 · Advertising** — Inspect reports and review changes for Google, Meta, LinkedIn, Microsoft and Reddit Ads through AdPlug. Confirm target account and budget before execution.
- [ ] **I-046 · Other services** — Exercise dedicated cards for agent inboxes, phone calls, texts, payments and video. Show provider setup, available operations, delivery status and failures.

## MCP and programmatic access

- [ ] **I-047 · Install** — Parse a URL, command, JSON configuration or package launcher into a reviewable form. Flag placeholders and unresolved variables before storage.
- [ ] **I-048 · Transport** — Connect over stdio, Streamable HTTP and legacy SSE where supported. Validate launch arguments, headers, environment and host reachability.
- [ ] **I-049 · OAuth** — Discover authorization endpoints, register, refresh and revoke. Keep accounts distinct at identical URLs and recover when a phone blocks a popup.
- [ ] **I-050 · Tool discovery** — Probe health, cache tool lists and refresh changed schemas. Reconnect open sessions after successful tests. Expose actionable failures.
- [ ] **I-051 · Tool execution** — Validate input and output schemas, handle elicitation, images and file links, bound response size and mark truncation.
- [ ] **I-052 · Tool policy** — Grant access by member, agent, server and tool. Check reads and writes at invocation time and prevent bypass through another driver.
- [ ] **I-053 · External clients** — Expose opt-in stdio and remote HTTPS MCP access with scoped keys or OAuth. Test invitations, revocation and denied access to private threads.
- [ ] **I-054 · Local automation** — Enable selected agents for scripts. Send tasks, await replies, inspect status, resolve authorized decisions and manage profiles, models and routines.
- [ ] **I-055 · API and SDK** — Authenticate a headless client, stream events, attach files, cancel work and resume a session. Test idempotency and tenant isolation.
- [ ] **I-056 · Obsidian** — Select an agent and attach a whole note or selected text. Verify the submitted payload excludes unselected content in selection mode.

## Vault and payments

- [ ] **I-057 · Password managers** — Connect 1Password, Bitwarden, Vaultwarden and Proton Pass. Test local unlock and supported remote credentials separately.
- [ ] **I-058 · Secret injection** — Resolve authorized vault items on demand. Check exact site matching and prevent model-visible password output. Allow immediate browser takeover after autofill.
- [ ] **I-059 · Machine credentials** — Use a scoped Bitwarden Secrets Manager account or read-only service account. Revoke it and verify subsequent calls fail.
- [ ] **I-060 · Wallet** — Gate NEAR Intents payments behind passkey ownership, explicit grants and budget limits. Test freeze, unfreeze, auto-pay controls and approval votes with simulated funds.

## Browser and device control

- [ ] **I-061 · Managed browser** — Persist separate agent profiles and tabs. Choose automatic or Brave where installed, including container builds. Preserve existing Chrome data.
- [ ] **I-062 · Browser operations** — Inspect pages, navigate, interact, handle dialogs, download and upload approved files. Retain evidence and recover tabs after a Windows daemon timeout.
- [ ] **I-063 · Chrome extension** — Support Chrome 125 or later. Sign in, switch host, chat from the side panel and share selected page context with explicit tab grants.
- [ ] **I-064 · Shared browser** — Show active tab sharing and revoke immediately. Preserve the user’s foreground application and stop agent actions on takeover.
- [ ] **I-065 · Screen questions** — Select a region, annotate or redact, choose agent and server, dictate or type and send only the marked area. Test configurable shortcuts and Escape.
- [ ] **I-066 · Desktop control** — Test macOS, Windows and Linux permission prompts, live preview and takeover. Report inaccessible devices and distinguish local scripts from shared computers.
- [ ] **I-067 · Android control** — Use a locally connected phone with supported Claude, ChatGPT or Pi drivers. Enforce one session, masked protected screens and restrictions on unlocking and sensitive input.

## Voice and meetings

- [ ] **I-068 · Dictation** — Test native speech recognition where available and configured cloud transcription on Linux. Preserve words before pauses, language selection and editable text.
- [ ] **I-069 · Speech playback** — Choose per-agent voices, read one reply or play automatically. Test native voices, ElevenLabs, Fish Audio, OpenAI, Gemini and local Chatterbox where supported.
- [ ] **I-070 · Audio transport** — Encode supported recordings as Ogg Opus. Verify playback, transcription fidelity and fallback on incompatible endpoints.
- [ ] **I-071 · Calls** — Test turn-taking and interruptible live calls. Begin playback during generation where supported and show microphone, quota and sign-in failures.
- [ ] **I-072 · Room calls** — Invite several agents, identify speakers, interrupt and end the session. Exercise phone controls and platform-specific audio support.
- [ ] **I-073 · Phone ringing** — Require per-agent opt-in and device permission. Explain disabled settings and prevent duplicate rings after reconnection.
- [ ] **I-074 · Meeting admission** — Join Google Meet, Teams or Jitsi on a supported Linux cloud desktop. Reject unsupported Zoom links. Keep mic and camera off and time out after ten minutes.
- [ ] **I-075 · Meeting disclosure** — Announce identity and transcription before capture. Leave on failed disclosure. Honor stop requests and enforce a four-hour limit.
- [ ] **I-076 · Meeting notes** — Answer tagged questions under posting policy. Deliver transcript, attendees, decisions, open questions and action owners. Test opt-in calendar joining.
- [ ] **I-077 · Transcription** — Show provider, quota and setup state. Support authorized ElevenLabs, Groq, OpenAI or local Whisper routes without exposing credentials to the meeting desktop.

