import { LIMITS } from "./model.ts";
import type { Match, SearchView, ThreadScope, createTranscriptSearch } from "./model.ts";

type Search = ReturnType<typeof createTranscriptSearch>;
type Range = Pick<Match, "start" | "end">;
type SearchHost = {
  onView(view: SearchView): void;
  reveal(match: Match): void;
};
let sequence = 0;

function label(view: SearchView): string {
  if (!view.scope) return "Open a thread to search.";
  if (view.status === "offline") return "Reconnect to search this thread.";
  if (view.status === "loading" && view.messages.length === 0) return "Loading authorized history.";
  if (view.status === "error" && view.messages.length === 0) return "History could not be loaded. Try again.";
  if (!view.query.trim()) return "Enter text to find in this thread.";
  if (view.matches.length === 0) {
    return view.completeHistory ? "No matches in this thread." : "No matches in loaded history.";
  }
  const count = view.matches.length;
  const scope = view.completeHistory ? "" : " in loaded history";
  return `Match ${view.selectedIndex + 1} of ${count}${view.cappedMatches ? "+" : ""}${scope}.`;
}

export function renderHighlights(document: Document, text: string, ranges: readonly Range[], selected: Range | null) {
  const fragment = document.createDocumentFragment();
  let from = 0;
  for (const range of ranges.slice(0, LIMITS.matches)) {
    const { start, end } = range;
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < from || start >= end || end > text.length) continue;
    fragment.append(text.slice(from, start));
    const mark = document.createElement("mark");
    mark.textContent = text.slice(start, end);
    if (selected?.start === start && selected.end === end) mark.setAttribute("aria-current", "true");
    fragment.append(mark);
    from = end;
  }
  fragment.append(text.slice(from));
  return fragment;
}

export function mountTranscriptSearch(host: HTMLElement, model: Search, actions: SearchHost) {
  const doc = host.ownerDocument;
  const id = `nimmee-transcript-find-${++sequence}`;
  const toolbar = doc.createElement("div");
  toolbar.className = "nimmee-thread-search";
  const openButton = doc.createElement("button");
  openButton.type = "button";
  openButton.textContent = "Find in thread";
  openButton.setAttribute("aria-controls", id);
  openButton.setAttribute("aria-expanded", "false");
  const panel = doc.createElement("form");
  panel.id = id;
  panel.hidden = true;
  panel.setAttribute("role", "search");
  panel.setAttribute("aria-label", "Find in this thread");
  panel.addEventListener("submit", event => event.preventDefault());
  const inputLabel = doc.createElement("label");
  inputLabel.append(doc.createTextNode("Find in this thread"));
  function makeInput() {
    const field = doc.createElement("input");
    field.type = "search";
    field.autocomplete = "off";
    field.maxLength = LIMITS.maxQuery;
    field.setAttribute("aria-describedby", `${id}-status`);
    return field;
  }
  let input = makeInput();
  inputLabel.append(input);
  const button = (name: string) => {
    const node = doc.createElement("button");
    node.type = "button";
    node.textContent = name;
    return node;
  };
  const previous = button("Previous match");
  const next = button("Next match");
  const more = button("Search older messages");
  const closeButton = button("Close search");
  const status = doc.createElement("output");
  status.id = `${id}-status`;
  status.setAttribute("role", "status");
  status.setAttribute("aria-live", "polite");
  status.setAttribute("aria-atomic", "true");
  panel.append(inputLabel, previous, next, more, closeButton, status);
  toolbar.append(openButton, panel);
  host.prepend(toolbar);
  let opener: Element | null = null;
  let composingScope: ThreadScope | null | undefined;

  function open() {
    if (panel.hidden) opener = doc.activeElement;
    panel.hidden = false;
    openButton.setAttribute("aria-expanded", "true");
    input.focus();
  }

  function close() {
    if (panel.hidden) return;
    panel.hidden = true;
    openButton.setAttribute("aria-expanded", "false");
    const origin = opener;
    opener = null;
    if (origin && host.contains(origin) && "focus" in origin && typeof origin.focus === "function") origin.focus();
    else openButton.focus();
  }

  function queryChanged() {
    const previousQuery = model.view().query;
    if (!model.setQuery(input.value)) input.value = previousQuery;
    const latest = model.view();
    const result = latest.matches[latest.selectedIndex];
    if (latest.query !== previousQuery && result) actions.reveal(result);
  }

  function move(step: 1 | -1) {
    const match = model.move(step);
    if (match) actions.reveal(match);
  }

  function keys(event: KeyboardEvent) {
    if (event.isComposing) return;
    if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey &&
        event.key.toLowerCase() === "f" && !openButton.disabled) {
      event.preventDefault();
      event.stopPropagation();
      open();
    } else if (!panel.hidden && event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close();
    } else if (!panel.hidden && event.target === input && event.key === "Enter" &&
        !event.ctrlKey && !event.metaKey && !event.altKey) {
      event.preventDefault();
      event.stopPropagation();
      move(event.shiftKey ? -1 : 1);
    }
  }

  openButton.addEventListener("click", open);
  closeButton.addEventListener("click", close);
  function bindInput(field: HTMLInputElement) {
    field.addEventListener("compositionstart", () => {
      if (field !== input) return;
      composingScope = model.view().scope;
    });
    field.addEventListener("input", event => {
      if (field !== input) return;
      if (composingScope === undefined && (!("isComposing" in event) || event.isComposing !== true)) queryChanged();
    });
    field.addEventListener("compositionend", () => {
      if (field !== input) return;
      const sameThread = composingScope !== undefined && composingScope === model.view().scope;
      composingScope = undefined;
      if (sameThread) queryChanged();
      else field.value = model.view().query;
    });
  }
  bindInput(input);

  function discardComposition(view: SearchView) {
    const oldInput = input;
    const hadFocus = doc.activeElement === oldInput;
    const nextInput = makeInput();
    nextInput.value = view.query;
    nextInput.disabled = view.scope === null;
    input = nextInput;
    composingScope = undefined;
    bindInput(nextInput);
    oldInput.replaceWith(nextInput);
    if (hadFocus && !panel.hidden && !nextInput.disabled) nextInput.focus({ preventScroll: true });
  }
  previous.addEventListener("click", () => move(-1));
  next.addEventListener("click", () => move(1));
  more.addEventListener("click", () => { void model.loadOlder(); });
  host.addEventListener("keydown", keys);
  const unsubscribe = model.subscribe(view => {
    if (composingScope !== undefined && (composingScope !== view.scope || view.status === "offline" || view.status === "idle")) {
      discardComposition(view);
    }
    if (composingScope === undefined && input.value !== view.query) input.value = view.query;
    openButton.disabled = input.disabled = view.scope === null;
    previous.disabled = next.disabled = view.matches.length < 2;
    more.disabled = !view.canLoadOlder;
    more.hidden = !view.canLoadOlder && view.status !== "loading";
    more.textContent = view.status === "error" ? "Retry loading history" : "Search older messages";
    panel.setAttribute("aria-busy", String(view.status === "loading"));
    status.textContent = label(view);
    if (view.status === "limited") status.append(" Search reached its loaded-history limit.");
    else if (view.status === "error" && view.messages.length) status.append(" Older history could not be loaded.");
    else if (view.status === "loading" && view.messages.length) status.append(" Loading older history.");
    actions.onView(view);
  });
  return {
    open,
    close,
    dispose() {
      unsubscribe();
      host.removeEventListener("keydown", keys);
      toolbar.remove();
    },
  };
}
