import { mountPlanInspector } from "../../../packages/ui/delegation-plan/view.ts";
import { mountRoutineMissedPreview } from "../../../packages/ui/routine-missed-preview/view.ts";
import { mountHumanTaskInspection } from "../../../packages/ui/human-task-inspection/view.ts";
import type { Selection, Snapshot } from "./host.ts";

type Opened = Readonly<{ selection: Selection; load: (signal: AbortSignal) => Promise<Snapshot | null> }>;
type RefreshSelection = Extract<Selection, { kind: "human" | "plan" }>;
type RefreshSelected = (opener: HTMLButtonElement, selection: RefreshSelection, restoreFocus: boolean) => void;
type Refresh = Readonly<{ kind: RefreshSelection["kind"]; restoreFocus: boolean }>;
type Slot = Readonly<{ aborter: AbortController; target: HTMLElement; opener: HTMLButtonElement }>;

export function mountInspectorPanel(root: HTMLElement, closed: () => void) {
  const doc = root.ownerDocument;
  const heading = doc.createElement("h1");
  heading.textContent = "Private inspector";
  heading.tabIndex = -1;
  const status = doc.createElement("p");
  status.id = "inspector-status";
  status.setAttribute("role", "status");
  status.setAttribute("aria-atomic", "true");
  heading.setAttribute("aria-describedby", status.id);
  status.textContent = "Choose a record to inspect.";
  root.replaceChildren(heading, status);
  let active: Slot | undefined, cleanup: (() => void) | undefined, revision = 0, disposed = false;
  const live = (slot: Slot) => !disposed && active === slot && !slot.aborter.signal.aborted;

  const focusHeading = () => heading.focus();

  function retire(message = "Choose a record to inspect.", recover: (() => void) | null = focusHeading) {
    const previous = active, dispose = cleanup, expected = ++revision;
    active = undefined;
    cleanup = undefined;
    status.textContent = message;
    const restore = previous?.target.contains(doc.activeElement);
    previous?.target.remove();
    dispose?.();
    previous?.aborter.abort();
    if (restore && revision === expected) recover?.();
  }

  function dismiss() {
    if (!active) return;
    const { opener } = active;
    const expected = revision + 1;
    retire(undefined, () => {
      if (opener.isConnected && !opener.disabled) opener.focus();
      else focusHeading();
    });
    if (revision === expected) closed();
  }

  function unavailable(slot: Slot) {
    if (live(slot)) retire("Selected record unavailable. Select it again to check current access.");
  }

  function start(opener: HTMLButtonElement, open: (signal: AbortSignal) => Promise<Opened | null>,
      refreshSelected: RefreshSelected, refresh?: Refresh) {
    if (disposed) return;
    const expected = revision + 1;
    retire(refresh ? (refresh.kind === "human" ? "Checking the current task…" : "Checking the current plan…") : "Checking the selected record…");
    if (revision !== expected || disposed) return;
    const slot: Slot = { aborter: new AbortController(), target: doc.createElement("div"), opener };
    active = slot;
    root.append(slot.target);
    function addRefreshControl(slot: Slot, selection: RefreshSelection) {
      const button = doc.createElement("button");
      button.type = "button";
      button.className = "refresh-selected";
      button.textContent = selection.kind === "plan" ? "Refresh plan" : "Refresh task";
      button.addEventListener("click", () => {
        if (live(slot)) refreshSelected(opener, selection, doc.activeElement === button);
      });
      slot.target.prepend(button);
      if (refresh?.restoreFocus && doc.activeElement === heading) button.focus();
    }
    const read = async (opened: Opened) => {
      if (!live(slot)) return null;
      try {
        const value = await opened.load(slot.aborter.signal);
        if (!live(slot)) return null;
        if (!value || value.kind !== opened.selection.kind) { unavailable(slot); return null; }
        return value;
      } catch { unavailable(slot); return null; }
    };
    void Promise.resolve().then(() => live(slot) ? open(slot.aborter.signal) : null).then(async opened => {
      if (!live(slot)) return;
      if (!opened) { unavailable(slot); return; }
      const selection = opened.selection;
      status.textContent = "";
      if (selection.kind === "plan") {
        const view = mountPlanInspector(slot.target);
        const selected = view.select(selection.selected);
        const result = await read(opened);
        if (!live(slot) || result?.kind !== "plan") return;
        if (result.value.plan.version !== selection.version || !selected.show(result.value)) { unavailable(slot); return; }
        if (!live(slot)) return;
        status.textContent = refresh ? "Plan refreshed." : "";
        addRefreshControl(slot, selection);
      } else if (selection.kind === "human") {
        const view = mountHumanTaskInspection(slot.target);
        const selected = view.select(selection.selected);
        const result = await read(opened);
        if (!live(slot) || result?.kind !== "human") return;
        if (result.value.inspection.task.revision !== selection.revision || !selected.show(result.value)) { unavailable(slot); return; }
        if (!live(slot)) return;
        const bounded = (result.value.history?.[0]?.revision ?? 1) > 1;
        status.textContent = (refresh ? "Task refreshed." : "") +
          (bounded ? (refresh ? " " : "") + "Showing the latest 64 recorded changes." : "");
        addRefreshControl(slot, selection);
      } else {
        const view = mountRoutineMissedPreview(slot.target);
        view.activate(selection.selected, async () => {
          const result = await read(opened);
          if (!live(slot) || result?.kind !== "routine") return null;
          return result.value;
        });
        cleanup = view.dispose;
      }
    }).catch(() => unavailable(slot));
  }

  function onKey(event: KeyboardEvent) {
    if (event.key !== "Escape" || !active?.target.contains(event.target as Node)) return;
    event.preventDefault();
    event.stopPropagation();
    dismiss();
  }

  function onClick(event: MouseEvent) {
    if (!(event.target instanceof Element) || !active?.target.contains(event.target) || !event.target.closest(".ndp button")) return;
    event.preventDefault();
    event.stopPropagation();
    dismiss();
  }

  root.addEventListener("keydown", onKey, true);
  root.addEventListener("click", onClick, true);
  return Object.freeze({ start, retire, focusHeading, dispose() {
    if (disposed) return;
    disposed = true;
    retire();
    root.removeEventListener("keydown", onKey, true);
    root.removeEventListener("click", onClick, true);
  } });
}
