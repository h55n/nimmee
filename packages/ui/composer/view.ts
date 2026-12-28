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
  function makeField() {
    const node=doc.createElement("textarea");
    node.id=id;node.rows=5;node.maxLength=MAX_DRAFT;node.setAttribute("aria-describedby",id+"-hint");
    node.addEventListener("input",event=>change(node,event));
    node.addEventListener("select",()=>{commit(node);});
    node.addEventListener("compositionstart",()=>startComposition(node));
    node.addEventListener("compositionend",()=>endComposition(node));
    node.addEventListener("keydown",event=>key(node,event));
    return node;
  }
  let field=makeField();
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
  let latest = model.view(), composing = false, compositionScope = "";
  const scopeKey = (view: View) => JSON.stringify(view.scope);

  function restore(view: View) {
    if (field.value !== view.draft.text) field.value = view.draft.text;
    if (field.selectionStart !== view.draft.selection.start || field.selectionEnd !== view.draft.selection.end)
      field.setSelectionRange(view.draft.selection.start,view.draft.selection.end);
  }
  function update(view: View) {
    const changed=scopeKey(view)!==scopeKey(latest),previous=field;
    const refocus=changed&&doc.activeElement===previous;
    latest=view;
    if(changed){
      composing=false;compositionScope="";
      field=makeField();previous.replaceWith(field);previous.value="";
    }
    if (!composing) restore(view);
    select.value = view.mode;
    const locked = !view.scope || view.state === "pending" || view.state === "uncertain";
    field.disabled = !view.scope; field.readOnly = !!view.scope && locked;
    form.setAttribute("aria-busy",String(view.state === "pending"));
    indent.disabled = outdent.disabled = locked || composing;
    send.disabled = !view.canSend || composing;
    hint.textContent = view.mode === "enter" ? "Enter sends. Shift+Enter inserts a line. "+modifier+"+Enter also sends." :
      modifier+"+Enter sends. Enter or Shift+Enter inserts a line.";
    status.textContent = view.state === "pending" ? "Submitting message." :
      view.state === "uncertain" ? "Delivery is uncertain. Wait for the host to reconcile before sending again." :
      view.state === "refused" ? "The message was refused. Your draft is retained." :
      !view.available ? view.reason : "";
    if(refocus&&!field.disabled&&(doc.activeElement===doc.body||doc.activeElement===doc.documentElement||doc.activeElement===null||doc.activeElement===previous))
      field.focus({preventScroll:true});
  }
  function commit(node:HTMLTextAreaElement) {
    if (node!==field||composing) return false;
    const next = {text:node.value,selection:{start:node.selectionStart,end:node.selectionEnd}};
    if (next.text === latest.draft.text && next.selection.start === latest.draft.selection.start &&
      next.selection.end === latest.draft.selection.end) return true;
    if (!model.setDraft(next)) { restore(model.view()); return false; }
    return node===field;
  }
  function change(node:HTMLTextAreaElement,event: Event) {
    if (node!==field||(event as InputEvent).isComposing||composing) return;
    commit(node);
  }
  function startComposition(node:HTMLTextAreaElement) {
    if(node!==field)return;
    composing = true; compositionScope = scopeKey(model.view()); update(model.view());
  }
  function endComposition(node:HTMLTextAreaElement) {
    if(node!==field)return;
    const ignored = !composing || compositionScope !== scopeKey(model.view());
    composing = false; compositionScope="";
    if (ignored) restore(model.view()); else commit(node);
    update(model.view());
  }
  function key(node:HTMLTextAreaElement,event: KeyboardEvent) {
    if(node!==field){event.preventDefault();return;}
    const action = handleSendKey(latest.mode,{key:event.key,shift:event.shiftKey,ctrl:event.ctrlKey,meta:event.metaKey,
      alt:event.altKey,composing:composing||event.isComposing||event.keyCode===229,repeat:event.repeat,mac});
    if (action === "native") return;
    event.preventDefault();
    if (action === "submit" && commit(node) && node===field) void model.submit();
  }
  select.addEventListener("change",()=>{model.setMode(select.value as SendMode);});
  function list(direction: 1|-1) {
    const node=field;
    if (commit(node) && node===field && model.indent(direction) && node===field) node.focus({preventScroll:true});
  }
  indent.addEventListener("click",()=>list(1)); outdent.addEventListener("click",()=>list(-1));
  form.addEventListener("submit",event=>{event.preventDefault();const node=field;if(commit(node)&&node===field)void model.submit();});
  const unsubscribe = model.subscribe(update);
  return {dispose(){unsubscribe();form.remove();model.dispose();}};
}
