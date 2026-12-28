import { MAX_DRAFT, handleSendKey } from "./model.ts";
import type { View, SendMode, createComposer } from "./model.ts";

type Composer = ReturnType<typeof createComposer>;
let sequence = 0;
export function mountComposer(container: HTMLElement, model: Composer) {
  const doc = container.ownerDocument, id = "nimmee-composer-" + ++sequence;
  const mac = doc.defaultView?.navigator.platform.includes("Mac") ?? false;
  const modifier = mac ? "Cmd" : "Ctrl";
  const form = doc.createElement("form"); form.className = "nimmee-composer"; form.setAttribute("aria-label","Message composer");
  const label = doc.createElement("label");
  label.htmlFor = id; label.textContent = "Message";
  const field = doc.createElement("textarea");
  field.id = id; field.rows = 5; field.maxLength = MAX_DRAFT; field.setAttribute("aria-describedby",id+"-hint");
  const hint = doc.createElement("p"); hint.id = id+"-hint";
  const preference = doc.createElement("label"); preference.textContent = "Send key";
  const select = doc.createElement("select");
  for (const [value,text] of [["enter","Enter"],["mod-enter",modifier+"+Enter"]]) {
    const option = doc.createElement("option"); option.value = value; option.textContent = text; select.append(option);
  }
  preference.append(select);
  const controls = doc.createElement("div"); controls.className = "composer-controls";
  const indent = doc.createElement("button"); indent.type = "button"; indent.textContent = "Indent list";
  const outdent = doc.createElement("button"); outdent.type = "button"; outdent.textContent = "Outdent list";
  const send = doc.createElement("button"); send.type = "submit"; send.textContent = "Send message";
  controls.append(preference,indent,outdent,send);
  const status = doc.createElement("output"); status.id = id+"-status"; status.setAttribute("role","status");
  status.setAttribute("aria-live","polite"); status.setAttribute("aria-atomic","true");
  form.append(label,field,hint,controls,status);
  container.append(form);
  let latest = model.view(), composing = false, dropComposition = false, compositionScope = "";
  const scopeKey = (view: View) => JSON.stringify(view.scope);

  function restore(view: View) {
    if (field.value !== view.draft.text) field.value = view.draft.text;
    if (field.selectionStart !== view.draft.selection.start || field.selectionEnd !== view.draft.selection.end)
      field.setSelectionRange(view.draft.selection.start,view.draft.selection.end);
  }
  function update(view: View) {
    if (composing && scopeKey(view) !== compositionScope) { composing = false; dropComposition = true; }
    latest = view;
    if (!composing) restore(view);
    select.value = view.mode;
    const locked = !view.scope || view.state === "pending" || view.state === "uncertain";
    field.disabled = !view.scope; field.readOnly = !!view.scope && locked;
    form.setAttribute("aria-busy",String(view.state === "pending"));
    indent.disabled = outdent.disabled = locked || composing;
    send.disabled = !view.canSend || composing || dropComposition;
    hint.textContent = view.mode === "enter" ? "Enter sends. Shift+Enter inserts a line. "+modifier+"+Enter also sends." :
      modifier+"+Enter sends. Enter or Shift+Enter inserts a line.";
    status.textContent = view.state === "pending" ? "Submitting message." :
      view.state === "uncertain" ? "Delivery is uncertain. Wait for the host to reconcile before sending again." :
      view.state === "refused" ? "The message was refused. Your draft is retained." :
      !view.available ? view.reason : "";
  }
  function commit() {
    if (composing || dropComposition) return false;
    const next = {text:field.value,selection:{start:field.selectionStart,end:field.selectionEnd}};
    if (next.text === latest.draft.text && next.selection.start === latest.draft.selection.start &&
      next.selection.end === latest.draft.selection.end) return true;
    if (!model.setDraft(next)) { restore(model.view()); return false; }
    return true;
  }
  function change(event: Event) {
    if (dropComposition || (event as InputEvent).isComposing || composing) return;
    commit();
  }
  function startComposition() {
    dropComposition = false; composing = true; compositionScope = scopeKey(model.view()); update(model.view());
  }
  function endComposition() {
    const ignored = dropComposition || !composing || compositionScope !== scopeKey(model.view());
    composing = false; dropComposition = false;
    if (ignored) restore(model.view()); else commit();
    update(model.view());
  }
  function key(event: KeyboardEvent) {
    if (dropComposition && !event.isComposing && event.keyCode !== 229 && !composing) { dropComposition = false; restore(model.view()); update(model.view()); }
    const action = handleSendKey(latest.mode,{key:event.key,shift:event.shiftKey,ctrl:event.ctrlKey,meta:event.metaKey,
      alt:event.altKey,composing:composing||dropComposition||event.isComposing||event.keyCode===229,repeat:event.repeat,mac});
    if (action === "native") return;
    event.preventDefault();
    if (action === "submit" && commit()) void model.submit();
  }
  field.addEventListener("input",change);
  field.addEventListener("select",commit);
  field.addEventListener("compositionstart",startComposition);
  field.addEventListener("compositionend",endComposition);
  field.addEventListener("keydown",key);
  select.addEventListener("change",()=>{model.setMode(select.value as SendMode);});
  function list(direction: 1|-1) {
    if (commit() && model.indent(direction)) field.focus({preventScroll:true});
  }
  indent.addEventListener("click",()=>list(1)); outdent.addEventListener("click",()=>list(-1));
  form.addEventListener("submit",event=>{event.preventDefault();if(commit())void model.submit();});
  const unsubscribe = model.subscribe(update);
  return {dispose(){unsubscribe();form.remove();model.dispose();}};
}
