import { LIMITS } from "./model.ts";
import type { View, createCommandPalette } from "./model.ts";

type Palette = ReturnType<typeof createCommandPalette>;
let sequence = 0;

export function mountCommandPalette(container: HTMLElement, model: Palette) {
  const doc = container.ownerDocument;
  const id = "nimmee-command-palette-" + ++sequence;
  const trigger = doc.createElement("button");
  trigger.type = "button"; trigger.textContent = "Commands";
  trigger.setAttribute("aria-haspopup", "dialog"); trigger.setAttribute("aria-expanded", "false");
  trigger.setAttribute("aria-controls", id);
  const dialog = doc.createElement("dialog");
  dialog.id = id; dialog.className = "nimmee-command-palette"; dialog.setAttribute("aria-labelledby", id + "-title");
  const title = doc.createElement("h2");
  title.id = id + "-title"; title.textContent = "Commands";
  const label = doc.createElement("label");
  label.textContent = "Filter commands";
  const input = doc.createElement("input");
  input.type = "search"; input.maxLength = LIMITS.query; input.autocomplete = "off";
  input.setAttribute("role", "combobox"); input.setAttribute("aria-autocomplete", "list");
  input.setAttribute("aria-expanded", "true"); input.setAttribute("aria-controls", id + "-results");
  input.setAttribute("aria-describedby", id + "-status"); label.append(input);
  const list = doc.createElement("ul");
  list.id = id + "-results"; list.setAttribute("role", "listbox"); list.setAttribute("aria-label", "Available commands");
  const result = doc.createElement("output");
  result.id = id + "-status"; result.setAttribute("role", "status");
  result.setAttribute("aria-live", "polite"); result.setAttribute("aria-atomic", "true");
  const closeButton = doc.createElement("button");
  closeButton.type = "button"; closeButton.textContent = "Close commands";
  dialog.append(title, label, list, result, closeButton);
  container.prepend(trigger); container.append(dialog);
  let origin: Element | null = null;
  let composing = false;
  let latest = model.view();

  function open() {
    if (dialog.open) return;
    origin = doc.activeElement;
    if (!model.open()) origin = null;
  }
  function close() { model.close(); }
  function sync(view: View) {
    latest = view;
    trigger.disabled = !view.scope;
    trigger.setAttribute("aria-expanded", String(view.open));
    if (!view.open) {
      if (dialog.open) dialog.close();
      const wasOpen = origin;
      origin = null; composing = false;
      input.value = ""; list.replaceChildren(); input.removeAttribute("aria-activedescendant");
      result.textContent = "";
      if (wasOpen && doc.contains(wasOpen) && "focus" in wasOpen && typeof wasOpen.focus === "function") wasOpen.focus();
      else if (wasOpen && !trigger.disabled) trigger.focus();
      return;
    }
    if (!composing && input.value !== view.query) input.value = view.query;
    input.readOnly = view.busy;
    list.setAttribute("aria-busy", String(view.busy));
    if (!dialog.open) { dialog.showModal(); input.focus(); }
    const entries = doc.createDocumentFragment();
    let activeId: string | undefined;
    for (const [index, command] of view.rows.entries()) {
      const row = doc.createElement("li");
      row.id = id + "-option-" + index;
      row.setAttribute("role", "option");
      const selected = command.id === view.selectedId;
      row.setAttribute("aria-selected", String(selected));
      row.setAttribute("aria-disabled", String(!command.available || view.busy));
      const heading = doc.createElement("strong");
      heading.textContent = command.label;
      const detail = doc.createElement("span");
      detail.textContent = command.description;
      row.append(heading, detail);
      if (!command.available) {
        const reason = doc.createElement("small");
        reason.textContent = command.reason;
        row.append(reason);
      } else if (!view.busy) row.addEventListener("click", () => {
        if (dialog.open && latest === view && row.isConnected && row.parentNode === list) void model.activate(command.id);
      });
      if (selected) activeId = row.id;
      entries.append(row);
    }
    list.replaceChildren(entries);
    if (activeId) {
      input.setAttribute("aria-activedescendant", activeId);
      doc.getElementById(activeId)?.scrollIntoView({ block: "nearest" });
    } else input.removeAttribute("aria-activedescendant");
    const enabled = view.rows.filter(c => c.available).length;
    result.textContent = view.busy ? "Opening command." :
      view.status === "failed" ? "The command could not be opened. Try again if available." :
      !view.rows.length ? "No commands match." : enabled + " available of " + view.rows.length + " matching commands.";
  }
  function change() {
    if (!model.setQuery(input.value)) input.value = model.view().query;
  }
  function onCompositionStart() { composing = true; }
  function onCompositionEnd() { composing = false; if (dialog.open) change(); }
  function onInput(event: Event) {
    if (!composing && !(event as InputEvent).isComposing) change();
  }
  function keys(event: KeyboardEvent) {
    if (event.defaultPrevented || event.isComposing || composing || event.repeat && event.key === "Enter") return;
    const mac = doc.defaultView?.navigator.platform.includes("Mac") ?? false;
    const modifier = mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
    if (modifier && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "k" && latest.shortcuts) {
      event.preventDefault();
      if (dialog.open) close(); else open();
      return;
    }
    if (!dialog.open || !dialog.contains(event.target as Node)) return;
    if (event.key === "Escape") { event.preventDefault(); close(); return; }
    if (event.target !== input || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault(); model.move(event.key === "ArrowDown" ? 1 : -1);
    } else if (event.key === "Enter") {
      event.preventDefault(); void model.activate();
    }
  }
  function cancel(event: Event) { event.preventDefault(); if (!composing) close(); }
  trigger.addEventListener("click", open);
  closeButton.addEventListener("click", close);
  dialog.addEventListener("cancel", cancel);
  input.addEventListener("compositionstart", onCompositionStart);
  input.addEventListener("compositionend", onCompositionEnd);
  input.addEventListener("input", onInput);
  container.addEventListener("keydown", keys);
  const unsubscribe = model.subscribe(sync);
  return {
    open, close,
    dispose() {
      model.close(); unsubscribe();
      container.removeEventListener("keydown", keys);
      trigger.remove(); dialog.remove();
    },
  };
}
