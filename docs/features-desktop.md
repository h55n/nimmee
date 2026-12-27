# Nimmee desktop acceptance checklist

These are proposed product routes. Resolve them in the desktop shell and authenticated web client. A route may open a panel or dialog. Keep the selected workspace in every link and scope all identifiers to it. Use the same actions in compact views. Check each item with a real account, reload after writes and repeat with a second client. For restricted actions test a denied role and an expired session too. Record build, platform, role, fixture and evidence against each ID. Preserve IDs when editing.


## /start · Setup and recovery

- [ ] D-001 Show a local setup path, hosted sign-in and existing server connection with back navigation.
- [ ] D-002 Resume interrupted onboarding at the last completed step without duplicating a workspace.
- [ ] D-003 Accept a verified account link once and offer resend when expired.
- [ ] D-004 Show terms, privacy and AI data sharing choices before the first external request.
- [ ] D-005 Choose a workspace name, display name, avatar and time zone.
- [ ] D-006 Offer starter roles, blank assistant creation and an import path.
- [ ] D-007 Connect a provider, select an available model and verify a test response.
- [ ] D-008 Show missing capabilities and defer optional device permissions until first use.
- [ ] D-009 Explain local sleep, hosted availability and the cost of each execution option.
- [ ] D-010 Show plan terms and total before payment. Return to setup after cancellation.
- [ ] D-011 Display creation progress and resume after a network failure using the original request.
- [ ] D-012 Open the first chat with editable suggestions and a dismissible guide.
- [ ] D-013 Restore the last valid location after restart. Offer workspace selection on access loss.
- [ ] D-014 Show connection progress, retry and diagnostics on startup failure.

## /w/:workspace · Home and navigation

- [ ] D-015 Show recent chats, active jobs, pending decisions, scheduled work and a new chat action.
- [ ] D-016 Distinguish unread replies, mentions, active work, paused jobs and errors by text or icon.
- [ ] D-017 Open a sidebar row at its last read position and preserve per-thread scroll.
- [ ] D-018 Pin, mute, rename and archive a conversation from its menu.
- [ ] D-019 Group contacts and rooms into named sections. Reorder by drag and keyboard.
- [ ] D-020 Collapse sections and surface hidden unread counts.
- [ ] D-021 Resize or hide the sidebar and restore the preference on restart.
- [ ] D-022 Switch workspaces without carrying over results, drafts or permissions.
- [ ] D-023 Expose offline status, last successful sync and manual reconnect.
- [ ] D-024 Search contacts, conversations, files and messages with scoped filters and highlighted matches.
- [ ] D-025 Open a result at the exact message and restore the query on Back.
- [ ] D-026 Offer a command palette with keyboard filtering and contextual availability.
- [ ] D-027 Open a desktop link to an authorized chat or message after cold start.
- [ ] D-028 Handle deleted, malformed and inaccessible links without disclosing private titles.
- [ ] D-029 Show upgrade, service health and release notices with dismissal and relevant actions.

## /w/:workspace/agents · Assistant directory

- [ ] D-030 Create an assistant from a role template or a blank profile with editable name and job.
- [ ] D-031 Preview a profile photo, generated illustration or initials. Crop, replace and reset.
- [ ] D-032 Set instructions, response style, language and default model independently.
- [ ] D-033 Preview available tools and required connections before saving.
- [ ] D-034 Duplicate settings with explicit selection of transferable data and grants.
- [ ] D-035 Choose a default assistant and offer quick access from home.
- [ ] D-036 Show active location, model, work status and pending items for each assistant.
- [ ] D-037 Archive and restore with conversation history. Explain schedule behavior before archiving.
- [ ] D-038 Confirm deletion with affected rooms, files, credentials and recurring jobs listed.

## /w/:workspace/agents/:agent · Profile and access

- [ ] D-039 Open overview, conversations, memory, files, routines, computer and advanced settings.
- [ ] D-040 Edit identity inline and resolve conflicting changes from another device.
- [ ] D-041 Switch models while preserving history and report tools unavailable under the new model.
- [ ] D-042 Order backup models and show when a fallback was used and why.
- [ ] D-043 Set per-turn context and tool budgets with limits and validation.
- [ ] D-044 Grant individual app accounts, tools, folders and secret references.
- [ ] D-045 Set approval rules by action type and show effective restrictions inherited from the workspace.
- [ ] D-046 Review command allowances by exact scope and revoke them immediately.
- [ ] D-047 Inspect linked skills, publisher, version and current access before enabling.
- [ ] D-048 Review proposed learned skills and accept, reject or edit their instructions.
- [ ] D-049 Configure voice, speech speed and available input engines.
- [ ] D-050 View private, shared and organization visibility with a preview of exposed information.
- [ ] D-051 Invite a person to chat, approve requests and remove access.
- [ ] D-052 Copy a scoped API endpoint and issue, rotate or revoke a credential.
- [ ] D-053 Inspect usage by model, period and request with estimated charges labeled.
- [ ] D-054 Start a fresh conversation while retaining selected memory and profile settings.

## /w/:workspace/chat/:thread · Composer

- [ ] D-055 Save a draft per conversation and restore it after switching or restarting.
- [ ] D-056 Support configurable send keys, multiline editing, nested lists and input method composition.
- [ ] D-057 Search mentions by name and resolve the selected identity even after rename.
- [ ] D-058 Show slash commands with arguments and keyboard selection.
- [ ] D-059 Attach files by picker, paste or drop. Show size, upload progress, retry and removal.
- [ ] D-060 Preview images and documents before sending. Flag unsupported types and quota failures.
- [ ] D-061 Attach a workspace file or selected project folder with visible scope.
- [ ] D-062 Quote a selection or reply to a message with a link to its origin.
- [ ] D-063 Choose model and reasoning effort for the next message with capability hints.
- [ ] D-064 Show missing provider, expired login, budget and context warnings beside the send action.
- [ ] D-065 Queue follow-ups during work and allow edit, reorder, immediate delivery or removal.
- [ ] D-066 Retry a failed send with the original attachments and prevent duplicate delivery.
- [ ] D-067 Cancel generation with partial output retained and a visible stopped state.
- [ ] D-068 Stop all active work after showing affected tasks and confirming scope.

## /w/:workspace/chat/:thread · Transcript

- [ ] D-069 Group messages by day and show authors, timestamps, edited state and delivery status.
- [ ] D-070 Stream text without stealing scroll when the reader moves upward.
- [ ] D-071 Show a new-message divider and jump to latest with unseen count.
- [ ] D-072 Preserve elapsed work time and partial replies across thread switches and reconnects.
- [ ] D-073 Reveal current action, tool status and progress with expandable details.
- [ ] D-074 Render lists, quotations, math, diagrams, links, tables and code with copy actions.
- [ ] D-075 Open citations and source previews with the originating message retained.
- [ ] D-076 Inspect tool inputs, redacted results, duration and failure details.
- [ ] D-077 Show context usage and a summary marker after history compaction.
- [ ] D-078 Retry failed generation and explain partial completion with remaining actions.
- [ ] D-079 Edit a previous prompt with an explicit choice of branch or replacement.
- [ ] D-080 Regenerate and navigate reply versions with their distinct sources.
- [ ] D-081 Copy text, react, pin, forward or delete from an accessible message menu.
- [ ] D-082 Navigate pinned messages and remove pins from the banner.
- [ ] D-083 Search within the thread with count, next, previous and highlighted selection.
- [ ] D-084 Select multiple messages for export or deletion with selection count.
- [ ] D-085 Export a transcript with chosen format and attachment handling.
- [ ] D-086 Copy a message link and verify access in another account.
- [ ] D-087 Show a recoverable error for one broken message while keeping the rest usable.

## /w/:workspace/inbox · Decisions

- [ ] D-088 Aggregate pending questions, approvals, sign-ins, secret requests and direct messages by thread.
- [ ] D-089 Show a count that updates after resolution from another device.
- [ ] D-090 Search by sender, thread and content. Open the full context with next and previous navigation.
- [ ] D-091 Present single choice, multiple choice, free text and optional notes with recommended options labeled.
- [ ] D-092 Accept numbered shortcuts when focus is outside text inputs.
- [ ] D-093 Show proposed action, target, account, effect and duration before approval.
- [ ] D-094 Support approve once, scoped persistent approval and denial with optional feedback.
- [ ] D-095 Reject stale or repeated answers and show who resolved the request.
- [ ] D-096 Collect secrets in a masked field and exclude values from transcripts and notifications.
- [ ] D-097 Launch sign-in takeover in the intended browser profile and resume after confirmation.
- [ ] D-098 Render interactive forms with required fields, bounds, dates, times and validation errors.
- [ ] D-099 Show submitted values safely and disable completed controls.
- [ ] D-100 Advance to the next pending item or return to the list after resolution.
- [ ] D-101 Reply to a direct message in its originating thread with one notification per event.

## /w/:workspace/rooms/:room · Group work

- [ ] D-102 Create a room with title, member list and shared purpose.
- [ ] D-103 Add or remove participants and show history visibility before confirming.
- [ ] D-104 Display participant roles, active models and individual working states.
- [ ] D-105 Address one participant or the group and show which assistants received the prompt.
- [ ] D-106 Show delegation, handoff, peer replies and final synthesis with author attribution.
- [ ] D-107 Inspect and reorder pending work. Pause or resume a participant.
- [ ] D-108 Edit the shared bulletin with version conflict handling and a save shortcut.
- [ ] D-109 Choose a shared working folder and inspect each participant’s effective access.
- [ ] D-110 Show shared and private conversation boundaries when switching threads.
- [ ] D-111 Open room activity, computer sessions and usage by participant.

## /w/:workspace/agents/:agent/computer · Live control

- [ ] D-112 Choose an available local browser, isolated desktop, remote host or authorized personal screen.
- [ ] D-113 Show host, connection health, startup progress, idle status and last frame time.
- [ ] D-114 Start, stop, restart and reconnect with explicit warnings for unsaved work.
- [ ] D-115 Manage browser tabs, address, history, reload, zoom and downloads.
- [ ] D-116 Separate login profiles and show which assistant can use each profile.
- [ ] D-117 Handle browser authentication, passkeys and selection dialogs through user control.
- [ ] D-118 Display the active pointer, selected target and current action on live frames.
- [ ] D-119 Take control and verify automated input pauses before accepting manual input.
- [ ] D-120 Forward click, drag, scroll, keyboard and text entry to the selected display at each zoom level.
- [ ] D-121 Return control explicitly and show the resulting task state.
- [ ] D-122 Resize, fit, zoom and enter fullscreen with a keyboard exit.
- [ ] D-123 Handle disconnected video with a timestamped still and reconnect action.
- [ ] D-124 Show missing OS permissions with settings links and a fresh capability check.
- [ ] D-125 Inspect files, transfer selected items and open downloads in the correct workspace.

## /w/:workspace/library · Files and memory

- [ ] D-126 Browse by assistant, project, file type and recent activity.
- [ ] D-127 Search folders, navigate breadcrumbs and show file metadata and storage usage.
- [ ] D-128 Create folders, rename, move, upload, download and delete with conflict handling.
- [ ] D-129 Preview images, PDF, code, HTML, documents and spreadsheets in isolated viewers.
- [ ] D-130 Navigate sheets, copy cell ranges and inspect chart data in table form.
- [ ] D-131 Open a file from chat and return to the same scroll position.
- [ ] D-132 Inspect memory entries by source, date and scope with links to original conversations.
- [ ] D-133 Add, edit, pin and forget a memory and verify subsequent retrieval.
- [ ] D-134 Review suggested notes and choose which ones become durable memory.
- [ ] D-135 Export selected records and inspect retention and storage settings.

## /w/:workspace/artifacts/:artifact · Outputs

- [ ] D-136 Open generated documents, tables, charts, pages and code from chat or library.
- [ ] D-137 Switch preview and source views with independent scroll positions.
- [ ] D-138 Show live generation and allow cancellation or retry from a failed version.
- [ ] D-139 Edit rich text with headings, lists, links, keyboard shortcuts and autosave state.
- [ ] D-140 Inspect execution logs and errors with secret redaction.
- [ ] D-141 Compare versions and restore an older version as a new revision.
- [ ] D-142 Show concurrent editors and reconcile conflicting edits without silent overwrites.
- [ ] D-143 Invite viewers or editors and list pending invitations.
- [ ] D-144 Publish a selected revision, preview public access and revoke the link.
- [ ] D-145 Export a file and report unsupported formats or failed downloads.

## /w/:workspace/routines · Scheduled work

- [ ] D-146 Create a routine with owner, assistant, prompt, model, tools and destination.
- [ ] D-147 Choose a one-time, repeating, app-event or webhook trigger.
- [ ] D-148 Preview next runs in the chosen time zone across daylight saving transitions.
- [ ] D-149 Show wake requirements and missed-run policy for local execution.
- [ ] D-150 Test the trigger with sample input and show the matched conditions.
- [ ] D-151 Rotate a webhook secret and reject requests with the old value.
- [ ] D-152 Run now, pause, resume, duplicate and delete from the schedule list.
- [ ] D-153 Show queued, running, waiting, completed, skipped, late and failed runs.
- [ ] D-154 Open a run at its transcript and review output, cost and approval requests.
- [ ] D-155 Retry a failed run with an explicit duplicate-effect warning.
- [ ] D-156 Configure digest delivery and inspect the included events.

## /w/:workspace/calls · Voice

- [ ] D-157 Request microphone access on first use and offer text input after denial.
- [ ] D-158 Choose input device, voice, transcription provider and local model download.
- [ ] D-159 Record, cancel, preview and send a voice note with editable transcription.
- [ ] D-160 Start a live call from chat with connection status and elapsed time.
- [ ] D-161 Mute, interrupt speech, change output and hang up from any route.
- [ ] D-162 Show live captions and distinguish provisional transcription from final text.
- [ ] D-163 Recover from device loss or network interruption with a clear reconnect state.
- [ ] D-164 Open the call record from chat and replay permitted audio.

## /w/:workspace/settings/apps · Connections

- [ ] D-165 Search and filter the catalog by category, installed state and available account.
- [ ] D-166 Connect through delegated sign-in, token, app password or integration broker.
- [ ] D-167 Show requested scopes, account identity and callback errors.
- [ ] D-168 Test, reconnect and revoke a connection and update assistant grants.
- [ ] D-169 Inspect synchronized resources and last refresh with manual retry.
- [ ] D-170 Configure messaging channel accounts, destinations and allowed participants.
- [ ] D-171 Review email drafts and recipients before sending under the applicable policy.
- [ ] D-172 Add a custom tool server by URL or local command with protected environment variables.
- [ ] D-173 Discover available tools, test connectivity and set per-tool access and result limits.
- [ ] D-174 Inspect server errors and disable a failing integration without removing configuration.

## /w/:workspace/settings/models · Providers

- [ ] D-175 Browse by provider, modality, context capacity, price and availability.
- [ ] D-176 Connect a subscription account, device code, API credential or local endpoint.
- [ ] D-177 Show pending, expired and canceled sign-ins with retry.
- [ ] D-178 Configure a compatible endpoint, model identifier and optional headers.
- [ ] D-179 Verify a model with a live capability check and show the last check time.
- [ ] D-180 Switch active accounts and inspect assistants affected before disconnecting.
- [ ] D-181 Show quota windows, resets, plan usage and remaining allowance where available.
- [ ] D-182 Set spend caps and display blocked requests with a path to inspect usage.

## /w/:workspace/settings/team · People and organization

- [ ] D-183 Invite, resend, revoke and accept membership with role preview.
- [ ] D-184 Change roles and transfer ownership with confirmation.
- [ ] D-185 Inspect active sessions and revoke device access.
- [ ] D-186 Configure team identity, branding and default assistant access.
- [ ] D-187 Share assistant templates with explicit fields and review imports before installation.
- [ ] D-188 Inspect organization library versions, installation status and upgrade failures.
- [ ] D-189 Manage shared skills, approval policy and organization-wide model defaults.
- [ ] D-190 Show private chat boundaries and the data visible to administrators.

## /w/:workspace/settings/hosts · Workspaces and devices

- [ ] D-191 Add a remote server with connection instructions, health check and account verification.
- [ ] D-192 Select a workspace and show host location, storage, plan and current availability.
- [ ] D-193 Inspect migration contents, exclusions and conflicts before copying assistants.
- [ ] D-194 Track transfer progress and retry interrupted items without creating duplicates.
- [ ] D-195 Verify destination access before offering source cleanup.
- [ ] D-196 Pause and resume hosted resources with billing and schedule effects visible.
- [ ] D-197 Pair a phone with a short-lived QR or manual code and revoke it from the device list.
- [ ] D-198 Show linked devices, last activity and push notification status.

## /w/:workspace/settings/data · Storage and recovery

- [ ] D-199 Import an archive with format checks, item counts and conflict resolution.
- [ ] D-200 Export workspace data with selected categories and a progress indicator.
- [ ] D-201 Set backup location, frequency and retention with last successful run.
- [ ] D-202 Restore a backup after inspecting contents and validating compatibility.
- [ ] D-203 Show local and hosted storage usage and attachment cleanup controls.
- [ ] D-204 Manage saved logins and secret labels with revocation and replacement.
- [ ] D-205 Change diagnostic sharing and inspect the data included in a support report.
- [ ] D-206 Request account deletion with affected workspaces, subscriptions and confirmation.

## /w/:workspace/settings · Preferences and support

- [ ] D-207 Edit personal name, image, language and time zone.
- [ ] D-208 Choose light, dark or system appearance and adjust text size.
- [ ] D-209 Configure launch at login, background behavior and window restoration.
- [ ] D-210 Choose notification categories, preview privacy, quiet hours and sound.
- [ ] D-211 Open system notification settings after permission denial.
- [ ] D-212 Inspect activity by time, assistant and status with expandable run traces.
- [ ] D-213 View usage charts with date range, provider breakdown and accessible data tables.
- [ ] D-214 Manage plan, renewal, invoices and cancellation through the account page.
- [ ] D-215 Show version, update availability, download progress and restart controls.
- [ ] D-216 Read release notes and open contextual help and keyboard shortcuts.
- [ ] D-217 Submit feedback with optional redacted diagnostics and inspect submission history.
- [ ] D-218 Switch accounts or sign out with pending work and local data consequences explained.
