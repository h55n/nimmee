# Nimmee interaction and visual system

Use the desktop checklist as the screen inventory. The primary task is to follow a conversation, see what the assistant is doing and intervene when needed. Keep the active assistant, workspace and execution location visible whenever a user can send work.

## Identity and typography

Use a lowercase nimmee wordmark in DM Sans 700 with a custom two-stroke arch symbol. Give each assistant a distinct image or initials and a user-selected accent. Reserve saturated teal for primary actions and focus. Use quiet, flat surfaces, thin dividers and generous reading space. Keep the transcript left-aligned with compact author labels and a soft tinted background for the user's messages.

Use locally bundled DM Sans with system sans-serif fallback. Use IBM Plex Mono for code, paths and machine identifiers. Use tabular numerals for timers and costs. Sizes below are CSS pixels at default scale. Use relative units for type and allow system scaling.

| Role | Size / line | Weight |
| --- | --- | --- |
| Page title | 26 / 32 | 650 |
| Panel title | 19 / 26 | 600 |
| Section heading | 16 / 22 | 600 |
| Message and editor | 16 / 25 | 400 |
| Control and list row | 14 / 20 | 500 |
| Metadata | 13 / 18 | 400 |
| Code | 14 / 21 | 400 |

## Theme tokens

| Token | Light | Dark |
| --- | --- | --- |
| Canvas | #F6F7F4 | #141B1C |
| Surface | #FFFFFF | #1B2426 |
| Raised | #FFFFFF | #253033 |
| Accent wash | #E0F4EF | #173D38 |
| Ink | #182B2C | #EFF6F5 |
| Secondary | #526566 | #AEC1C0 |
| Divider | #D8E1DF | #354447 |
| Input boundary | #788C8B | #829796 |
| Action and focus | #006B60 | #75E1CD |
| On action | #FFFFFF | #102B26 |
| Success | #226545 | #95DEAF |
| Warning | #805000 | #F5C479 |
| Danger | #A62935 | #FFABB2 |

Follow the OS on first launch. Store a light, dark or system choice per device and apply it before the first frame. Theme native chrome, menus, syntax colors, diagrams, loading placeholders and scrollbars. Preserve embedded content's own palette. Check actual composited foregrounds at 4.5:1 for normal text and 3:1 for large text, meaningful graphics and control boundaries.

## Layout

Use spacing steps of 4, 8, 12, 16, 24, 32 and 48. Use 8px control corners, 12px cards and 16px sheets. Keep shadows for floating layers. Use 20px line icons with 1.75px strokes and a visible text label for unfamiliar actions.

- At 1280px and above, use a 264px navigation column, flexible center and optional 344px inspector. Allow resizing within 220–360px and 300–480px respectively. Keep 560px for the center and overlay the inspector when needed.
- At 768–1279px, use collapsible navigation and a dismissible inspector. Keep a single reading column up to 720px wide. Let tables, code and live screens scroll independently.
- Below 768px, use a single screen with back navigation, a full-height conversation list and sheets for short decisions. Respect safe areas and the dynamic keyboard viewport. Keep the draft and selection when returning from a viewer.
- Anchor the composer above the bottom inset. Grow it to 35% of the viewport before internal scrolling. Keep attachment and send controls reachable. Hide transient banners before they crowd the reading area.
- Use 36px desktop controls and 44px minimum touch targets. Provide a visible alternative to swipes, holds and drag gestures. Keep a scrollable fallback for tiny windows.

## Screen composition

| Surface | First visible information | Main action |
| --- | --- | --- |
| Setup | Current step, selected environment, account | Continue or resume |
| Home | Pending decisions, active work, recent conversations | Open a task or start a chat |
| Chat | Identity, model, work state, latest unread message | Send or stop |
| Room | Members, shared goal, active participants | Address a participant |
| Inbox | Count, sender, thread, request and age | Review and respond |
| Profile | Role, access, location and current model | Edit or open chat |
| Computer | Session owner, live status, control holder | Take or return control |
| Library | Scope, breadcrumbs, search, recent files | Open or upload |
| Artifact | Name, revision, save status, visibility | Edit or share |
| Routines | Next run, time zone, owner, last outcome | Create or run |
| Settings | Active account, workspace, section navigation | Change a setting |

## Cards and feedback

Use an inline card for a durable event. Lead with the actor and requested action, then the affected resource, account and time. Keep the consequence beside the decision. Use one primary action and visible alternatives. Show the same event and resolution in chat and inbox.

| State | Behavior |
| --- | --- |
| Loading | Reserve layout and name the pending operation. Show progress when measurable. |
| Empty | Explain the scope and provide a relevant first action. Distinguish empty search from empty history. |
| Working | Show current step and elapsed time. Keep stop available while cancellation is possible. |
| Waiting | Identify who can act and the blocked job. Link to the request. |
| Submitting | Preserve input, prevent repeat submission and wait for acknowledgment. |
| Complete | Collapse to a summary with outcome, actor, time and expandable details. |
| Denied or expired | Explain the result and offer a fresh request when permitted. |
| Failed | Preserve drafts and partial output. Show retry only when safe and offer redacted details. |
| Offline | Show last sync and pending changes. Revalidate permissions and decisions on reconnect. |
| Restricted | Explain the required role or capability without revealing protected content. |

Use a persistent banner for blocking problems and a toast for brief confirmation. Keep errors available until resolved or dismissed. Use a confirmation dialog for irreversible actions with the affected names and counts. Offer undo for reversible changes.

## Keyboard and accessibility

Use Cmd on macOS and Ctrl elsewhere for Mod. Provide Mod+K for commands, Mod+F for conversation search, Mod+N for new chat, Mod+B for navigation, Mod+/ for shortcuts and Mod+Enter for alternate send. Enter sends by default and Shift+Enter inserts a line. Let users reverse the send preference. Honor composition events and preserve native editing shortcuts. Show platform-specific bindings in menus and the shortcuts dialog.

Use Escape to close the topmost transient layer and return focus to its opener. Keep stopping work a separate explicit action. Use arrows for list navigation, Enter to activate and Space for toggles. Provide keyboard actions for reordering, editing the last prompt, quoting a selection, dictation, call controls and saving a room bulletin. Disable global shortcuts during remote input except for a documented release shortcut.

Target WCAG 2.2 AA. Use semantic landmarks, heading order, named controls and a visible 2px focus outline with a 2px offset. Trap focus in modal dialogs and keep focused items visible above sticky chrome. Announce completed responses, action requests and errors through live regions. Batch streaming announcements. Provide text equivalents for charts, status icons and voice activity. Support high contrast, reduced motion, bidirectional text and localized dates. Use 120ms fades and 180ms panel transitions with instant reduced-motion equivalents.

## Verification

Check light, dark and system switching at 320, 390, 768, 1024, 1280 and 1440px. Repeat with 200% text scaling, long translated labels, right-to-left content, a screen reader and keyboard-only navigation. Exercise interrupted uploads, two simultaneous decision submissions, reconnect during streaming and remote control loss. Verify focus restoration, readable controls, preserved drafts and consistent outcomes across devices.
