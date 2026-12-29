export const MAX_DRAFT = 32_000;
export type SendMode = "enter" | "mod-enter";
export type Scope = Readonly<{viewer: string; workspace: string; thread: string; revision: string}>;
export type Context = Readonly<{scope: Scope; available: boolean; reason: string}>;
export type Selection = Readonly<{start: number; end: number}>;
export type Draft = Readonly<{text: string; selection: Selection}>;
export type Host = {
  current(): Context | null;
  submit(request: Readonly<{scope: Scope; text: string}>, signal: AbortSignal): Promise<"accepted" | "refused">;
};
export type View = Readonly<{scope: Scope | null; available: boolean; reason: string; mode: SendMode;
  draft: Draft; state: "idle" | "pending" | "refused" | "uncertain"; canSend: boolean}>;
type Key = Readonly<{key: string; shift: boolean; ctrl: boolean; meta: boolean; alt: boolean; composing: boolean; repeat: boolean; mac: boolean}>;

const validId = (v: unknown): v is string => typeof v === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(v);
const validSelection = (selection: Selection, len: number) => !!selection && Number.isInteger(selection.start) &&
  Number.isInteger(selection.end) && selection.start >= 0 && selection.start <= selection.end && selection.end <= len;
const validDraft = (draft: Draft) => !!draft && typeof draft.text === "string" && draft.text.length <= MAX_DRAFT &&
  !/[\u0000\r]/u.test(draft.text) && validSelection(draft.selection, draft.text.length);
const copyDraft = (draft: Draft): Draft => Object.freeze({text: draft.text, selection: Object.freeze({...draft.selection})});
const empty = (): Draft => copyDraft({text: "", selection: {start: 0, end: 0}});
const sameScope = (a: Scope, b: Scope) => a.viewer === b.viewer && a.workspace === b.workspace && a.thread === b.thread && a.revision === b.revision;
const same = (a: Context, b: Context) => sameScope(a.scope, b.scope) && a.available === b.available && a.reason === b.reason;

function parse(raw: Context | null): Context | null {
  if (!raw || typeof raw !== "object" || !raw.scope || typeof raw.available !== "boolean" ||
    typeof raw.reason !== "string" || raw.reason.length > 200 || /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(raw.reason) ||
    (raw.available ? raw.reason !== "" : !raw.reason.trim())) return null;
  const {viewer,workspace,thread,revision} = raw.scope;
  if (![viewer,workspace,thread,revision].every(validId)) return null;
  return Object.freeze({scope: Object.freeze({viewer,workspace,thread,revision}), available: raw.available, reason: raw.reason});
}

export function handleSendKey(mode: SendMode, key: Key): "native" | "submit" | "ignore" {
  if (key.key !== "Enter" || key.composing || key.shift || key.alt) return "native";
  const modifier = key.mac ? key.meta && !key.ctrl : key.ctrl && !key.meta;
  const plain = !key.ctrl && !key.meta;
  if (modifier || (plain && mode === "enter")) return key.repeat ? "ignore" : "submit";
  return "native";
}

export function indentLists(draft: Draft, direction: 1 | -1): Draft | null {
  if (!validDraft(draft) || (direction !== 1 && direction !== -1)) return null;
  const {text,selection: {start,end}} = draft;
  const begin = start === 0 ? 0 : text.lastIndexOf("\n",start - 1) + 1;
  const endAtBoundary = end > start && text[end - 1] === "\n";
  const lastChar = endAtBoundary ? end - 1 : end;
  let finish = text.indexOf("\n",lastChar);
  if (finish < 0) finish = text.length;
  const lines = text.slice(begin,finish).split("\n");
  const changes: {offset: number; remove: number; insert: string}[] = [];
  let offset = begin;
  for (const line of lines) {
    const list = /^( *)(?:[-+*]|\d{1,9}[.)]) +/u.exec(line);
    if (list) {
      const remove = direction === -1 ? Math.min(2,list[1].length) : 0;
      const insert = direction === 1 ? "  " : "";
      if (remove || insert) changes.push({offset,remove,insert});
    }
    offset += line.length + 1;
  }
  if (!changes.length) return copyDraft(draft);
  let result = text;
  for (const c of [...changes].reverse()) result = result.slice(0,c.offset) + c.insert + result.slice(c.offset + c.remove);
  if (result.length > MAX_DRAFT) return null;
  function adjust(index: number) {
    let mapped = index;
    for (const c of changes) {
      if (index < c.offset || (endAtBoundary && index === end && c.offset === end)) break;
      mapped += c.insert.length - Math.min(c.remove,index - c.offset);
    }
    return mapped;
  }
  return copyDraft({text: result, selection: {start: adjust(start),end: adjust(end)}});
}

export function createComposer(host: Host) {
  let context: Context | null = null, draft = empty(), mode: SendMode = "enter";
  let state: View["state"] = "idle", generation = 0, active: AbortController | null = null;
  let disconnected = true, disposed = false;
  const listeners = new Set<(view: View)=>void>();
  function read() { try { return parse(host.current()); } catch { return null; } }
  function view(): View {
    return Object.freeze({scope: context?.scope ?? null, available: context?.available ?? false,
      reason: context?.reason ?? "Connect to a conversation.", mode,draft,state,
      canSend: !!context?.available && (state === "idle" || state === "refused") && !!draft.text.trim()});
  }
  function notify() { const next = view(); for (const listener of listeners) listener(next); }
  function abort() { generation++; const old = active; active = null; old?.abort(); }
  function replace(next: Context | null) {
    const changed = !context || !next || !sameScope(context.scope,next.scope);
    const wasPending = state === "pending";
    context = next; abort();
    if (changed) { draft = empty(); state = "idle"; }
    else if (wasPending) state = "uncertain";
    notify();
  }
  function sync() {
    if (disposed || disconnected) return false;
    const next = read();
    if (!context || !next || !same(context,next)) replace(next);
    return !!context;
  }
  function refresh() { if (disposed) return false; disconnected = false; return sync(); }
  function disconnect() { disconnected = true; replace(null); }
  function setMode(next: SendMode) {
    if (disposed || (next !== "enter" && next !== "mod-enter")) return false;
    mode = next; notify(); return true;
  }
  function setDraft(next: Draft) {
    if (disposed || !context || disconnected || state === "pending" || state === "uncertain" || !validDraft(next)) return false;
    const original = context;
    if (!sync() || !context || !sameScope(original.scope,context.scope) || disconnected || active || view().state === "pending" || view().state === "uncertain") return false;
    draft = copyDraft(next); if (state === "refused") state = "idle"; notify(); return true;
  }
  function indent(direction: 1 | -1) {
    const changed = indentLists(draft,direction);
    return changed ? setDraft(changed) : false;
  }
  async function submit(): Promise<boolean> {
    if (disposed || disconnected || !context || !view().canSend) return false;
    const original = context, submitted = draft;
    const current = read();
    if (!current || !same(original,current)) { replace(current); return false; }
    const controller = new AbortController(), sequence = ++generation;
    active = controller; state = "pending"; notify();
    const live = () => !disposed && !disconnected && sequence === generation && active === controller &&
      context === original && !controller.signal.aborted;
    if (!live()) return false;
    const final = read();
    if (!final || !same(original,final)) { replace(final); return false; }
    let outcome: "accepted" | "refused" | undefined;
    try { outcome = await host.submit(Object.freeze({scope: original.scope,text: submitted.text}),controller.signal); }
    catch { outcome = undefined; }
    if (!live()) return false;
    const latest = read();
    if (!latest || !same(original,latest)) { replace(latest); return false; }
    active = null;
    if (outcome === "accepted") { state = "idle"; draft = empty(); }
    else state = outcome === "refused" ? "refused" : "uncertain";
    notify(); return outcome === "accepted";
  }
  return {view,refresh,disconnect,setMode,setDraft,indent,submit,
    subscribe(listener: (view: View)=>void) { if (disposed) return ()=>{}; listeners.add(listener); listener(view()); return ()=>{listeners.delete(listener);}; },
    dispose() { if (disposed) return; disposed = true; disconnected = true; context = null; draft = empty(); state = "idle"; abort(); listeners.clear(); }
  };
}
