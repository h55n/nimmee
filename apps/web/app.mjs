import {renderMessageBlocks} from "/message-blocks.mjs";
import { paths, rooms, statuses, themes, usage, createState, selectPath, openWorkspace, backToSetup, selectRoom,
  setTheme, setStatus, setDraft, sendDraft, decide, budgetStatus, money, createFixtureClock, approvalExpired } from "/ui/shell-state.mjs";

const app = document.querySelector("#app");
const announcements = document.querySelector("#announcements");
let state = setTheme(createState(), document.documentElement.dataset.theme);
let navShown = false, inspectorShown = true;
let discardReview = null;
const previewTime = createFixtureClock();
let rendered = null, expiryTimer;
const scrollByRoom = new Map();
let roomSearchQuery = "", roomSearchSelection = null;
const compact = matchMedia("(max-width: 1279px)");

const icons = {
  logo: '<path d="M3 17V9a4 4 0 0 1 8 0v8M13 17V9a4 4 0 0 1 8 0v8"/>',
  local: '<rect x="3" y="3" width="18" height="13" rx="2"/><path d="M8 21h8m-4-5v5"/>',
  hosted: '<path d="M7 17a4 4 0 1 1 0-8 5.5 5.5 0 0 1 10.5-1A4.5 4.5 0 1 1 18 17Z"/>',
  server: '<rect x="3" y="3" width="18" height="7" rx="2"/><rect x="3" y="14" width="18" height="7" rx="2"/><path d="M7 6.5h.1M7 17.5h.1M12 6.5h5m-5 11h5"/>',
  back: '<path d="m15 5-7 7 7 7M8 12h13"/>',
  chevron: '<path d="m9 5 7 7-7 7"/>',
  panel: '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M14 3v18"/>',
  menu: '<path d="M4 6h16M4 12h16M4 18h16"/>',
  send: '<path d="M12 19V5m-6 6 6-6 6 6"/>',
  check: '<path d="m5 12 4 4L19 6"/>',
  shield: '<path d="M12 2 4 5v6c0 5 3.4 8.2 8 11 4.6-2.8 8-6 8-11V5Z"/><path d="m8 12 3 3 5-6"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
};
function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === "class") node.className = value;
    else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else if (key === "text") node.textContent = value;
    else if (value === true) node.setAttribute(key, "");
    else node.setAttribute(key, String(value));
  }
  for (const child of children.flat()) if (child !== null && child !== undefined) node.append(child);
  return node;
}
function icon(name) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none"); svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.75"); svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round"); svg.setAttribute("aria-hidden", "true");
  const parsed = new DOMParser().parseFromString('<svg xmlns="http://www.w3.org/2000/svg">' + icons[name] + '</svg>', "image/svg+xml");
  for (const child of parsed.documentElement.children) svg.append(document.importNode(child, true));
  return svg;
}
const button = (label, action, options = {}) => el("button", {
  type: "button", class: options.class ?? "button", onclick: action, disabled: options.disabled,
  "aria-label": options.label, "aria-expanded": options.expanded, "aria-controls": options.controls,
  "aria-current": options.current, id: options.id,
}, options.icon ? icon(options.icon) : null, options.iconOnly ? null : label);
function logo() { return el("div", { class: "brand", "aria-label": "Nimmee" }, icon("logo"), "nimmee"); }
function badge(text, tone = "neutral") { return el("span", { class: "badge " + tone }, text); }
function say(message) { announcements.textContent = message; }
function focusId(id) { document.getElementById(id)?.focus({ preventScroll: true }); }
function showTheme(theme) {
  state = setTheme(state, theme); document.documentElement.dataset.theme = state.theme;
  try { localStorage.setItem("nimmee.preview.theme", state.theme); } catch {  }
}
function themePicker() {
  const select = el("select", { id: "theme", "aria-label": "Appearance", onchange: e => { showTheme(e.target.value); say("Appearance: " + e.target.value); } },
    themes.map(t => el("option", { value: t, selected: state.theme === t }, t[0].toUpperCase() + t.slice(1))));
  return el("label", { class: "theme-control" }, el("span", {}, "Appearance"), select);
}
function setPath(path) { state = selectPath(state, path); render(); focusId("path-heading"); }
function setup() {
  if (state.screen === "path") {
    const path = paths.find(p => p.id === state.mode);
    const description = {
      local: "The preview uses only sample content on this page. The local service and provider connection are not part of this slice.",
      hosted: "Hosted authentication and compute are not connected in this build. You can review the workspace with synthetic data; no account, payment or cloud resource will be created.",
      server: "Server enrollment and authentication are not connected in this build. No network request will be made.",
    }[path.id];
    return el("main", { id: "main", class: "setup-main", tabindex: -1 }, el("section", { class: "setup-panel" },
      button("Back to setup", () => { state = backToSetup(state); render(); focusId("path-" + path.id); }, { class: "button quiet back", icon: "back" }),
      el("div", { class: "setup-icon" }, icon(path.id)),
      el("h1", { id: "path-heading", tabindex: -1 }, path.label),
      el("p", { class: "lead" }, path.detail), el("p", { class: "notice" }, description),
      button("Open workspace preview", () => { state = openWorkspace(state); render(); focusId("room-heading"); }, { class: "button primary wide", icon: "chevron" })
    ));
  }
  return el("main", { id: "main", class: "setup-main", tabindex: -1 },
    el("section", { class: "welcome" },
      el("div", { class: "welcome-overline" }, badge("Local preview"), el("span", {}, "No account required")),
      el("h1", {}, "Your work. Your workspace."),
      el("p", { class: "lead" }, "Choose where your assistants will work. You can review each setup path before connecting anything."),
      el("div", { class: "setup-options" }, paths.map(path =>
        el("button", { id: "path-" + path.id, type: "button", class: "setup-option", onclick: () => setPath(path.id) },
          el("span", { class: "setup-icon" }, icon(path.id)),
          el("span", { class: "setup-option-copy" }, el("strong", {}, path.label), el("span", {}, path.detail)),
          icon("chevron")))),
      el("aside", { class: "notice" }, icon("shield"), el("span", {}, "Explore with synthetic data. No provider, sign-in, payment or external action is available in this preview."))),
    el("div", { class: "welcome-footer" }, el("p", {}, "Private by design · Choose a location before granting access"), el("a", { class: "button primary", href: "/connectors/catalog" }, "Browse public connector index"), el("p", {}, el("a", { href: "/transcripts/read" }, "Read a saved transcript"))));
}
function roomButton(room, now) {
  return el("button", { type: "button", class: "room-row " + (room.id === state.roomId ? "selected" : ""), "aria-current": room.id === state.roomId ? "page" : null,
    id: "room-" + room.id, onclick: () => { state = selectRoom(state, room.id); navShown = false; render(); focusId("room-heading"); } },
    el("span", { class: "avatar " + room.accent, "aria-hidden": "true" }, room.initials),
    el("span", { class: "room-label" }, el("strong", {}, room.name), el("small", {}, room.description)),
    room.status === "Decision needed" && state.approval.status === "pending" && !approvalExpired(state.approval, now) ? el("span", { class: "room-dot", "aria-label": "Pending decision" }) : null);
}
function filterRooms() {
  const q = roomSearchQuery.trim().toLowerCase();
  let shown = 0;
  for (const room of rooms) {
    const row = app.querySelector("#room-" + room.id);
    if (!row) continue;
    const visible = (room.name + " " + room.description).toLowerCase().includes(q);
    row.hidden = !visible;
    if (visible) shown++;
  }
  const empty = app.querySelector("#no-rooms");
  if (empty) empty.hidden = shown > 0;
}
// The confirmation is deliberately outside #app; expiry and responsive rerenders
// replace the workspace without invalidating an otherwise unchanged review.
function discardedContent() {
  return {
    drafts: rooms.filter(room => state.drafts[room.id].length > 0).length,
    notes: rooms.reduce((sum, room) => sum + state.messages[room.id].filter(item => item.local === true).length, 0),
  };
}
function returnToSetup() {
  state = backToSetup(state);
  navShown = false;
  render();
  focusId("path-local");
}
function restoreReturnFocus() {
  const trigger = document.getElementById("return-to-setup");
  if (trigger?.getClientRects().length) trigger.focus({ preventScroll: true });
  else focusId("nav-toggle");
}
function requestReturnToSetup(event, workspaceKey) {
  if (state.screen !== "workspace" || state.workspaceKey !== workspaceKey || discardReview ||
      event.currentTarget !== app.querySelector("#return-to-setup")) return;
  const counts = discardedContent();
  if (!counts.drafts && !counts.notes) {
    returnToSetup();
    return;
  }
  const attempt = { key: workspaceKey, drafts: state.drafts, messages: state.messages, dialog: null };
  const active = () => discardReview === attempt && attempt.dialog?.isConnected &&
    attempt.dialog.open && state.screen === "workspace" && state.workspaceKey === attempt.key;
  const dismiss = (restore = true) => {
    if (discardReview !== attempt) return;
    discardReview = null;
    attempt.dialog.close();
    attempt.dialog.remove();
    if (restore && state.screen === "workspace" && state.workspaceKey === attempt.key) restoreReturnFocus();
  };
  const keep = button("Keep preview", () => { if (active()) dismiss(); }, { class: "button primary", id: "keep-preview" });
  const discard = button("Discard and return", () => {
    if (!active()) return;
    // Never discard content that changed since this exact confirmation was presented.
    if (state.drafts !== attempt.drafts || state.messages !== attempt.messages) {
      dismiss();
      say("Preview changed. Review the current contents before returning to setup.");
      return;
    }
    dismiss(false);
    returnToSetup();
  }, { class: "button outline" });
  const summary = counts.drafts + (counts.drafts === 1 ? " draft" : " drafts") + " and " +
    counts.notes + (counts.notes === 1 ? " locally added note" : " locally added notes") + ".";
  const dialog = el("dialog", { class: "setup-panel", id: "discard-preview-dialog",
      "aria-labelledby": "discard-preview-heading", "aria-describedby": "discard-preview-summary",
      oncancel: event => { event.preventDefault(); if (active()) dismiss(); },
      onclose: () => { if (discardReview === attempt) dismiss(); },
    },
    el("h2", { id: "discard-preview-heading" }, "Discard preview and return to setup?"),
    el("p", { id: "discard-preview-summary" }, "Returning to setup clears this preview in every room, including " + summary),
    el("p", { class: "muted" }, "These drafts and notes exist only in this preview. Nothing will be sent. Keeping the preview preserves them."),
    keep, discard);
  attempt.dialog = dialog;
  discardReview = attempt;
  document.body.append(dialog);
  dialog.showModal();
  keep.focus();
}
function navigation(now) {
  const workspaceKey = state.workspaceKey;
  return el("nav", { class: "navigation", id: "navigation", "aria-label": "Workspace conversations" },
    el("div", { class: "nav-top" }, logo(), button("Close conversations", () => { navShown = false; render(); focusId("nav-toggle"); }, { class: "icon-button compact-close", icon: "close", iconOnly: true, label: "Close conversations" })),
    el("div", { class: "workspace-label" }, el("span", { class: "avatar workspace-avatar", "aria-hidden": "true" }, "N"), el("div", {}, el("strong", {}, "Studio workspace"), el("small", {}, "Synthetic fixture"))),
    el("label", { class: "visually-hidden", for: "room-search" }, "Search conversations"),
    el("input", { type: "search", id: "room-search", class: "search", placeholder: "Search conversations", autocomplete: "off", value: roomSearchQuery, oninput: e => {
      const field = e.currentTarget;
      if (state.screen !== "workspace" || state.workspaceKey !== workspaceKey || field !== app.querySelector("#room-search")) return;
      roomSearchQuery = field.value;
      filterRooms();
    } }),
    el("div", { class: "section-label" }, "ROOMS"), roomButton(rooms[0], now),
    el("div", { class: "section-label" }, "ASSISTANTS"), roomButton(rooms[1], now), roomButton(rooms[2], now),
    el("p", { id: "no-rooms", hidden: true, class: "muted" }, "No matching conversations."),
    el("div", { class: "nav-bottom" }, themePicker(),
      button("Return to setup", event => requestReturnToSetup(event, workspaceKey), { class: "button quiet", icon: "back", id: "return-to-setup" })));
}
function kv(label, value) { return el("div", { class: "facts-row" }, el("dt", {}, label), el("dd", {}, value)); }
function timeLabel(instant) { return new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" }).format(new Date(instant)) + " UTC"; }
function approvalCard(now) {
  const a = state.approval;
  const holder = el("section", { class: "decision-card", "aria-labelledby": "decision-title" },
    el("div", { class: "decision-title" }, el("span", { class: "decision-icon" }, icon("shield")),
      el("div", {}, el("h3", { id: "decision-title", tabindex: -1 }, a.actor + " requests approval"), el("p", { class: "muted" }, a.action))));
  if (a.status !== "pending") {
    holder.append(badge(a.status === "approved" ? "Approved in preview" : "Denied in preview", a.status === "approved" ? "success" : "warning"),
      el("p", {}, "No external action was performed."),
      el("details", {}, el("summary", {}, "Decision details"), el("dl", { class: "facts" }, kv("Target", a.target), kv("Account", a.account), kv("Action", a.action), kv("Expiry", timeLabel(a.expires)))));
    return holder;
  }
  const expired = approvalExpired(a, now);
  const unavailable = state.status !== "ready" || expired;
  holder.append(el("dl", { class: "facts" }, kv("Target", a.target), kv("Account", a.account),
    kv("Expires", timeLabel(a.expires)), kv("Maximum charge", money(a.costMicros))),
    el("div", { class: "payload" }, el("strong", {}, "Draft note"), el("p", {}, a.payload)),
    el("p", { class: "muted" }, a.consequence));
  if (expired) holder.append(el("p", { class: "notice", role: "status" }, "This preview request expired. No decision can be submitted."));
  else if (unavailable) holder.append(el("p", { class: "notice" }, "Decisions are unavailable until the preview is ready. No decision will be queued."));
  const choice = decision => {
    const now = previewTime();
    const next = decide(state, { id: a.id, version: a.version, decision }, now);
    if (next === state) {
      if (a.id === state.approval.id && approvalExpired(a, now)) render();
      return;
    }
    state = next; render(); focusId("decision-title");
    say(decision === "approve" ? "Approved in preview. No external action performed." : "Denied in preview. No external action performed.");
  };
  holder.append(el("div", { class: "decision-actions" }, button("Deny", () => choice("deny"), { id: "decision-deny", disabled: unavailable, class: "button outline" }),
    button("Approve once", () => choice("approve"), { id: "decision-approve", disabled: unavailable, class: "button primary", icon: "check" })));
  return holder;
}
function messageRow(message) {
  const agent = rooms.find(r => r.name === message.author);
  const workspaceKey=state.workspaceKey,roomId=state.roomId;
  const isCurrent=()=>state.screen==="workspace"&&state.workspaceKey===workspaceKey&&state.roomId===roomId&&state.messages[roomId].includes(message);
  return el("article", { class: "message " + (message.own ? "own" : "") },
    el("div", { class: "message-byline" }, el("span", { class: "avatar small " + (agent?.accent ?? "teal"), "aria-hidden": "true" }, message.own ? "Y" : agent?.initials ?? "?"),
      el("strong", {}, message.author), el("small", {}, message.time), message.local ? badge("Preview only") : null),
    renderMessageBlocks(message,isCurrent));
}
const statusCopy = {
  loading: ["Loading preview", "The fixture is in a loading state. No command is sent."],
  offline: ["Offline", "The cached synthetic messages remain readable. Drafts stay in this page; decisions cannot be submitted offline."],
  error: ["Connection failed", "No action was dispatched. Return to the ready fixture state to retry."],
  restricted: ["Restricted", "This preview is simulating a missing capability. Sending and decisions are disabled."],
  empty: ["No messages", "This fixture shows an empty conversation. Select another room or return to the ready state."],
};
function changeStatus(status) { state = setStatus(state, status); render(); focusId("fixture-state"); say(status === "ready" ? "Ready preview" : statusCopy[status][0]); }
function usagePanel() {
  function windowCard(label, data) {
    const u = budgetStatus(data);
    return el("section", { class: "usage-window", "aria-label": label }, el("h3", {}, label),
      el("strong", { class: "usage-amount" }, money(u.remaining), el("small", {}, " remaining")),
      el("progress", { max: 100, value: u.percent, "aria-label": label + " reserved and used" }),
      el("dl", { class: "facts" }, kv("Used", money(data.usedMicros)), kv("Reserved", money(data.heldMicros)), kv("Reset", timeLabel(data.reset))));
  }
  return el("section", { class: "inspector-content", "aria-labelledby": "usage-heading" },
    el("div", { class: "inspector-head" }, el("h2", { id: "usage-heading", tabindex: -1 }, "Usage & activity"), button("Close", () => {
      const dlg = document.querySelector("#inspector-dialog"); if (dlg?.open) dlg.close();
      else { inspectorShown = false; render(); focusId("usage-toggle"); }
    }, { class: "icon-button", icon: "close", iconOnly: true, label: "Close usage panel" })),
    el("p", { class: "muted" }, "Sample plan · Estimated, not billed"),
    windowCard("Weekly allowance", usage.weekly), windowCard("Monthly allowance", usage.monthly),
    el("section", { class: "usage-window" }, el("h3", {}, "Browser minutes"), el("strong", { class: "usage-amount" }, usage.browserMinutes.used + " / " + usage.browserMinutes.included), el("p", { class: "muted" }, "Sample activity only")),
    el("p", { class: "notice" }, "Additional spend: " + money(usage.additionalSpendMicros) + ". Payment and top-ups are not available."),
    el("h3", {}, "Preview states"), el("p", { class: "muted" }, "Check the interaction without changing a real account."),
    el("label", { class: "field", for: "fixture-state" }, "Connection state", el("select", { id: "fixture-state", onchange: e => changeStatus(e.target.value) }, statuses.map(s => el("option", { value: s, selected: state.status === s }, s[0].toUpperCase() + s.slice(1))))));
}
function workspace(now) {
  const room = rooms.find(r => r.id === state.roomId);
  const wide = matchMedia("(min-width: 1280px)").matches;
  const canSend = state.status === "ready";
  const send = () => {
    const next = sendDraft(state);
    if (next === state) return;
    state = next; render(); const scroll = document.querySelector(".transcript"); scroll.scrollTop = scroll.scrollHeight; focusId("composer");
    say("Message added to the local preview. No model was contacted.");
  };
  const field = el("textarea", { id: "composer", rows: 2, maxlength: 20000, placeholder: "Write a preview message…", "aria-label": "Preview message",
    oninput: e => { state = setDraft(state, e.target.value); document.getElementById("send-message").disabled = !canSend || !e.target.value.trim(); },
    onkeydown: e => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing && !e.altKey) { e.preventDefault(); send(); } },
  });
  field.value = state.drafts[state.roomId];
  const messages = state.status === "restricted" || state.status === "loading" || state.status === "empty" ? [] : state.messages[state.roomId];
  const transcript = el("div", { id: "conversation-history", class: "transcript", role: "region", "aria-label": "Conversation history", tabindex: 0 },
    el("div", { class: "transcript-inner" }, statusCopy[state.status] ? el("section", { class: "state-banner", role: "status" },
      el("h2", {}, statusCopy[state.status][0]), el("p", {}, statusCopy[state.status][1]),
      button("Return to ready state", () => changeStatus("ready"), { class: "button outline" })) : null,
      !messages.length && state.status === "ready" ? el("section", { class: "empty-state" }, el("h2", {}, "Start a preview conversation"), el("p", {}, "Write a note below. No model or tool will run.")) : null,
      messages.length ? el("div", { class: "day-label" }, "Sample conversation") : null,
      messages.map(messageRow),
      state.roomId === "studio" && messages.length ? approvalCard(now) : null));
  const currentStatus = state.status !== "ready" ? statusCopy[state.status][0] : room.id === "studio" && state.approval.status === "pending" ?
    (approvalExpired(state.approval, now) ? "Approval expired" : "Decision needed") : "Fixture ready";
  return el("div", { class: "workspace " + (navShown ? "show-nav " : "") + (wide && inspectorShown ? "show-inspector" : "") },
    navigation(now),
    el("main", { id: "main", class: "conversation", tabindex: -1 },
      el("header", { class: "conversation-head" },
        button("Conversations", () => { navShown = !navShown; render(); focusId(navShown ? "room-search" : "nav-toggle"); }, { id: "nav-toggle", class: "icon-button nav-toggle", icon: "menu", iconOnly: true, label: "Conversations", expanded: navShown, controls: "navigation" }),
        el("div", { class: "conversation-title" }, el("h1", { id: "room-heading", tabindex: -1 }, room.name),
          el("p", {}, room.description + " · " + paths.find(p => p.id === state.mode).label)),
        badge(currentStatus, currentStatus === "Decision needed" || currentStatus === "Approval expired" || state.status !== "ready" ? "warning" : "success"),
        button("Usage", () => {
          if (matchMedia("(min-width: 1280px)").matches) { inspectorShown = !inspectorShown; render(); focusId(inspectorShown ? "usage-heading" : "usage-toggle"); }
          else document.querySelector("#inspector-dialog").showModal();
        }, { id: "usage-toggle", class: "button outline usage-toggle", icon: "panel", label: "Usage and activity", expanded: wide && inspectorShown })),
      el("div", { class: "preview-strip" }, badge("Preview"), "Synthetic workspace · No provider or external effects"),
      transcript,
      el("form", { class: "composer-form", onsubmit: e => { e.preventDefault(); send(); } },
        el("div", { class: "composer-box" }, field, button("Send preview message", send, { id: "send-message", class: "button primary send-button", icon: "send", iconOnly: true, label: "Send preview message", disabled: !canSend || !field.value.trim() })),
        el("p", { class: "composer-hint" }, canSend ? "Enter to send · Shift+Enter for a new line · Stored in this preview only" : "Draft preserved. Sending is unavailable in this state."))),
    wide && inspectorShown ? el("aside", { class: "inspector", "aria-label": "Usage and activity" }, usagePanel()) : null,
    !wide ? el("dialog", { id: "inspector-dialog", class: "inspector-dialog", "aria-labelledby": "usage-heading", onclose: event => { if (event.currentTarget.isConnected) focusId("usage-toggle"); } }, usagePanel()) : null);
}
function scheduleExpiry(now) {
  clearTimeout(expiryTimer);
  if (state.screen !== "workspace" || state.approval.status !== "pending" || approvalExpired(state.approval, now)) return;
  const remaining = Math.max(0, Date.parse(state.approval.expires) - previewTime());
  if (!Number.isFinite(remaining)) return;
  expiryTimer = setTimeout(render, Math.min(remaining, 2_147_483_647));
}
function render() {
  const sameWorkspace = !!rendered && rendered.key === state.workspaceKey;
  const sameRoom = sameWorkspace && rendered.roomId === state.roomId;
  const previousScroll = app.querySelector(".transcript");
  const previousSearch = app.querySelector("#room-search");
  if (!sameWorkspace) {
    scrollByRoom.clear(); roomSearchQuery = ""; roomSearchSelection = null;
  } else {
    if (previousScroll) scrollByRoom.set(rendered.roomId, previousScroll.scrollTop);
    if (previousSearch instanceof HTMLInputElement && previousSearch.value === roomSearchQuery &&
        previousSearch.selectionStart !== null && previousSearch.selectionEnd !== null) {
      roomSearchSelection = { start: previousSearch.selectionStart, end: previousSearch.selectionEnd, direction: previousSearch.selectionDirection };
    }
  }
  const previousFocus = sameRoom && app.contains(document.activeElement) ? document.activeElement : null;
  const caret = previousFocus instanceof HTMLTextAreaElement ? {
    start: previousFocus.selectionStart, end: previousFocus.selectionEnd, direction: previousFocus.selectionDirection,
  } : null;
  const wasModal = sameRoom && app.querySelector("#inspector-dialog")?.open;
  const now = previewTime();
  app.replaceChildren(state.screen === "workspace" ? workspace(now) : el("div", { class: "setup-shell" }, el("header", { class: "setup-header" }, logo(), themePicker()), setup()));
  rendered = state.screen === "workspace" ? { key: state.workspaceKey, roomId: state.roomId } : null;
  if (rendered) filterRooms();
  const scroller = app.querySelector(".transcript");
  if (scroller) scroller.scrollTop = scrollByRoom.get(state.roomId) ?? 0;
  if (wasModal) app.querySelector("#inspector-dialog")?.showModal();
  if (previousFocus?.id) {
    const target = document.getElementById(previousFocus.id);
    if (target && !target.disabled) {
      target.focus({ preventScroll: true });
      if (caret && target instanceof HTMLTextAreaElement) target.setSelectionRange(caret.start, caret.end, caret.direction);
    } else if (target?.id === "decision-approve" || target?.id === "decision-deny") {
      focusId("decision-title");
    }
  }
  const search = app.querySelector("#room-search");
  if (search instanceof HTMLInputElement && roomSearchSelection) {
    search.setSelectionRange(roomSearchSelection.start, roomSearchSelection.end, roomSearchSelection.direction);
  }
  scheduleExpiry(now);
}
document.addEventListener("keydown", e => {
  if (e.key === "Escape" && navShown && compact.matches && !document.querySelector("dialog[open]")) { navShown = false; render(); focusId("nav-toggle"); }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "b" && state.screen === "workspace" && !document.querySelector("dialog[open]") &&
      !["INPUT", "TEXTAREA"].includes(document.activeElement.tagName)) {
    e.preventDefault(); navShown = !navShown; render(); focusId(navShown ? "room-search" : "nav-toggle");
  }
});
window.addEventListener("focus", () => { if (state.screen === "workspace" && state.approval.status === "pending" && approvalExpired(state.approval, previewTime())) render(); });
matchMedia("(min-width: 1280px)").addEventListener("change", () => { if (state.screen === "workspace") render(); });
compact.addEventListener("change", () => { if (state.screen === "workspace") { navShown = false; render(); } });
render();
