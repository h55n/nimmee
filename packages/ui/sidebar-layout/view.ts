import {LIMITS} from "./model.ts";
import type {LayoutView, createSidebarLayout} from "./model.ts";

type Model = ReturnType<typeof createSidebarLayout>;
type Elements = Readonly<{container: HTMLElement; sidebar: HTMLElement; content: HTMLElement; toggle: HTMLButtonElement; status: HTMLElement}>;
let sequence = 0;
export function mountSidebarLayout(elements: Elements, model: Model) {
  const {container, sidebar, content, toggle, status} = elements;
  if (sidebar.parentElement !== container || content.parentElement !== container) throw Error("Layout elements must be direct children");
  const doc = container.ownerDocument, win = doc.defaultView;
  if (!win) throw Error("Layout requires a live document");
  const old = {
    id: sidebar.getAttribute("id"), hidden: sidebar.hidden,
    mode: container.getAttribute("data-layout-mode"), visible: container.getAttribute("data-layout-visible"),
    width: container.style.getPropertyValue("--nimmee-sidebar-width"), priority: container.style.getPropertyPriority("--nimmee-sidebar-width"),
    toggleText: toggle.textContent, toggleDisabled: toggle.disabled, controls: toggle.getAttribute("aria-controls"),
    expanded: toggle.getAttribute("aria-expanded"), status: status.textContent,
  };
  if (!sidebar.id) sidebar.id = "nimmee-sidebar-" + ++sequence;
  toggle.setAttribute("aria-controls", sidebar.id);
  const separator = doc.createElement("div");
  separator.className = "nimmee-sidebar-separator";
  separator.setAttribute("role", "separator"); separator.setAttribute("aria-label", "Resize sidebar");
  separator.setAttribute("aria-orientation", "vertical"); separator.setAttribute("aria-controls", sidebar.id);
  separator.setAttribute("aria-valuemin", String(LIMITS.minWidth));
  container.insertBefore(separator, content);
  let latest: LayoutView = model.view(), disposed = false, active: {pointer: number; token: number} | null = null;
  function release(pointer: number) {
    try { if (separator.hasPointerCapture(pointer)) separator.releasePointerCapture(pointer); } catch {}
  }
  function resetCapture() {
    const previous = active; active = null;
    if (previous) release(previous.pointer);
  }
  function render(v: LayoutView) {
    if (disposed) return;
    latest = v;
    const resizeVisible = v.status === "ready" && v.visible && !v.compact;
    if ((!v.resizing || !resizeVisible) && active) resetCapture();
    const focusNeedsRestore = doc.activeElement === separator && !resizeVisible;
    container.dataset.layoutMode = v.compact ? "compact" : "desktop";
    container.dataset.layoutVisible = String(v.visible);
    container.style.setProperty("--nimmee-sidebar-width", v.displayWidth + "px");
    sidebar.hidden = !v.visible; separator.hidden = !resizeVisible; separator.tabIndex = resizeVisible ? 0 : -1;
    if (resizeVisible) {
      separator.setAttribute("aria-valuemax", String(v.maxWidth));
      separator.setAttribute("aria-valuenow", String(v.displayWidth));
      separator.setAttribute("aria-valuetext", v.displayWidth + " pixels");
    } else for (const name of ["aria-valuemax", "aria-valuenow", "aria-valuetext"]) separator.removeAttribute(name);
    toggle.disabled = v.status === "disconnected";
    toggle.setAttribute("aria-expanded", String(v.visible));
    toggle.textContent = v.compact ? (v.visible ? "Close sidebar" : "Open sidebar") : (v.visible ? "Hide sidebar" : "Show sidebar");
    if (focusNeedsRestore && !toggle.disabled) toggle.focus();
    let message: string;
    if (v.status === "disconnected") message = "Sidebar layout is unavailable for this workspace.";
    else if (v.status === "corrupt") message = "Saved sidebar preference is invalid. Temporary default layout; it has not been overwritten.";
    else if (v.status === "unavailable") message = "Sidebar preference storage is unavailable. Temporary default layout.";
    else if (v.notice === "write-refused") message = "Preference was not saved. Current stored layout retained.";
    else if (v.notice === "write-unconfirmed") message = "Save could not be confirmed. Current verified preference shown.";
    else if (v.notice === "changed") message = "Layout changed. Resize canceled.";
    else if (v.notice === "cancelled") message = "Resize canceled. Desktop preference retained.";
    else if (v.notice === "revision-limit") message = "Preference revision limit reached. Stored layout retained.";
    else if (v.resizing) message = "Preview width " + v.displayWidth + " px. Not saved yet.";
    else message = "Preferred desktop width " + v.preferredWidth + " px" +
      (v.desktopHidden ? ", hidden on desktop" : "") +
      (v.compact ? ". Compact view does not change the desktop preference." : v.visible && v.displayWidth !== v.preferredWidth ? ". Shown at " + v.displayWidth + " px on this screen." : ".");
    status.textContent = message;
  }
  function update() { render(model.view()); }
  function onToggle() { model.toggle(latest.generation); update(); }
  function keydown(event: KeyboardEvent) {
    if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return;
    if (event.key === "Escape" && active) {
      event.preventDefault(); event.stopPropagation();
      const a = active; active = null; model.cancelDrag(a.token); release(a.pointer); update(); return;
    }
    if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key) && !separator.hidden) {
      event.preventDefault(); event.stopPropagation();
      if (!event.repeat) model.resizeKey(event.key, latest.generation);
      update();
    }
  }
  function down(event: PointerEvent) {
    if (event.defaultPrevented || event.button !== 0 || !event.isPrimary || active || separator.hidden) return;
    const token = model.beginDrag(event.clientX, latest.generation);
    if (token === null) { update(); return; }
    event.preventDefault(); separator.focus();
    active = {pointer: event.pointerId, token};
    try { separator.setPointerCapture(event.pointerId); }
    catch { active = null; model.cancelDrag(token); update(); }
  }
  function move(event: PointerEvent) {
    if (!active || active.pointer !== event.pointerId) return;
    event.preventDefault(); model.moveDrag(active.token, event.clientX); update();
  }
  function up(event: PointerEvent) {
    if (!active || active.pointer !== event.pointerId) return;
    event.preventDefault(); const a = active; active = null;
    model.finishDrag(a.token, event.clientX); release(a.pointer); update();
  }
  function cancel(event: PointerEvent) {
    if (!active || active.pointer !== event.pointerId) return;
    const a = active; active = null; model.cancelDrag(a.token); release(a.pointer); update();
  }
  const measure = () => { model.setViewport(container.clientWidth); update(); };
  const observer = new win.ResizeObserver(measure);
  observer.observe(container);
  toggle.addEventListener("click", onToggle);
  separator.addEventListener("keydown", keydown);
  separator.addEventListener("pointerdown", down);
  separator.addEventListener("pointermove", move);
  separator.addEventListener("pointerup", up);
  separator.addEventListener("pointercancel", cancel);
  separator.addEventListener("lostpointercapture", cancel);
  win.addEventListener("storage", update);
  win.addEventListener("focus", update);
  const unsubscribe = model.subscribe(render); measure();
  function restore(el: Element, name: string, value: string | null) {
    if (value === null) el.removeAttribute(name); else el.setAttribute(name, value);
  }
  return {separator, update, dispose() {
    if (disposed) return;
    disposed = true;
    if (active) { const a = active; active = null; model.cancelDrag(a.token); release(a.pointer); }
    unsubscribe(); observer.disconnect();
    toggle.removeEventListener("click", onToggle);
    separator.removeEventListener("keydown", keydown);
    separator.removeEventListener("pointerdown", down);
    separator.removeEventListener("pointermove", move);
    separator.removeEventListener("pointerup", up);
    separator.removeEventListener("pointercancel", cancel);
    separator.removeEventListener("lostpointercapture", cancel);
    win.removeEventListener("storage", update); win.removeEventListener("focus", update);
    separator.remove(); restore(sidebar, "id", old.id); sidebar.hidden = old.hidden;
    restore(container, "data-layout-mode", old.mode); restore(container, "data-layout-visible", old.visible);
    if (old.width) container.style.setProperty("--nimmee-sidebar-width", old.width, old.priority);
    else container.style.removeProperty("--nimmee-sidebar-width");
    restore(toggle, "aria-controls", old.controls);restore(toggle, "aria-expanded", old.expanded);
    toggle.textContent = old.toggleText;toggle.disabled = old.toggleDisabled;status.textContent = old.status;
  }};
}
