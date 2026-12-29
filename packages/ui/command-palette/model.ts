export const LIMITS = Object.freeze({ commands: 128, query: 160, label: 120, description: 200, id: 128 });

export type Scope = Readonly<{ viewer: string; workspace: string; revision: string; context: string }>;
export type Command = Readonly<{ id: string; label: string; description: string; available: boolean; reason: string }>;
export type Snapshot = Readonly<{ scope: Scope; commands: readonly Command[]; shortcuts: boolean }>;
export type Host = {
  current(): Snapshot | null;
  dispatch(request: Readonly<{ scope: Scope; commandId: string }>, signal: AbortSignal): Promise<void>;
};
export type View = Readonly<{ open: boolean; scope: Scope | null; shortcuts: boolean; query: string;
  rows: readonly Command[]; selectedId: string | null; busy: boolean; status: "idle" | "failed" }>;

const validIdentifier = (value: unknown): value is string =>
  typeof value === "string" && value.length <= LIMITS.id && /^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(value);
const validText = (value: unknown, max: number): value is string =>
  typeof value === "string" && value.length <= max && !/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(value);
const normalize = (value: string) => value.normalize("NFC").toLowerCase().replace(/\u03c2/gu, "\u03c3");
const sameScope = (a: Scope, b: Scope) =>
  a.viewer === b.viewer && a.workspace === b.workspace && a.revision === b.revision && a.context === b.context;
const sameCommand = (a: Command, b: Command) =>
  a.id === b.id && a.label === b.label && a.description === b.description && a.available === b.available && a.reason === b.reason;
function parse(input: Snapshot | null): Snapshot | null {
  if (!input || typeof input !== "object" || typeof input.shortcuts !== "boolean" ||
      !input.scope || typeof input.scope !== "object" ||
      !Array.isArray(input.commands) || input.commands.length > LIMITS.commands) return null;
  const { viewer, workspace, revision, context } = input.scope;
  if (![viewer, workspace, revision, context].every(validIdentifier)) return null;
  const ids = new Set<string>();
  const commands: Command[] = [];
  for (const cmd of input.commands) {
    if (!cmd || !validIdentifier(cmd.id) || ids.has(cmd.id) ||
      !validText(cmd.label, LIMITS.label) || !cmd.label.trim() ||
      !validText(cmd.description, LIMITS.description) ||
      typeof cmd.available !== "boolean" || !validText(cmd.reason, LIMITS.description) ||
      (!cmd.available && !cmd.reason.trim()) || (cmd.available && cmd.reason !== "")) return null;
    ids.add(cmd.id);
    commands.push(Object.freeze({ id: cmd.id, label: cmd.label, description: cmd.description, available: cmd.available, reason: cmd.reason }));
  }
  return Object.freeze({ scope: Object.freeze({ viewer, workspace, revision, context }), commands: Object.freeze(commands), shortcuts: input.shortcuts });
}
function same(a: Snapshot, b: Snapshot) {
  return sameScope(a.scope, b.scope) && a.shortcuts === b.shortcuts && a.commands.length === b.commands.length &&
    a.commands.every((command, index) => sameCommand(command, b.commands[index]));
}

export function createCommandPalette(host: Host) {
  let snapshot: Snapshot | null = null, opened = false, query = "";
  let selected: string | null = null, generation = 0, active: AbortController | null = null;
  let status: View["status"] = "idle";
  let disposed = false, disconnected = true;
  const observers = new Set<(view: View) => void>();
  function read() {
    try { return parse(host.current()); }
    catch { return null; }
  }
  function rows() {
    if (!snapshot || !opened) return [];
    const terms = normalize(query).trim().split(/\s+/u).filter(Boolean);
    return snapshot.commands.filter(cmd => {
      const text = normalize(cmd.label + " " + cmd.description);
      return terms.every(term => text.includes(term));
    });
  }
  function view(): View {
    return Object.freeze({ open: opened, scope: snapshot?.scope ?? null, shortcuts: snapshot?.shortcuts ?? false,
      query, rows: Object.freeze(rows()), selectedId: selected, busy: active !== null, status });
  }
  function notify() {
    const next = view();
    for (const observer of observers) observer(next);
  }
  function choose() {
    const available = rows().filter(cmd => cmd.available);
    if (!available.some(cmd => cmd.id === selected)) selected = available[0]?.id ?? null;
  }
  function invalidate() {
    ++generation;
    const old = active;
    active = null;
    query = ""; selected = null; opened = false; status = "idle";
    old?.abort();
  }
  function sync() {
    if (disposed || disconnected) return false;
    const fresh = read();
    if (snapshot && fresh && same(snapshot, fresh)) return true;
    snapshot = fresh; invalidate(); notify();
    return !!snapshot;
  }
  function refresh() {
    if (disposed) return false;
    disconnected = false;
    return sync();
  }
  function disconnect() {
    disconnected = true; snapshot = null; invalidate(); notify();
  }
  function open() {
    if (disposed || !sync() || !snapshot) return false;
    if (!opened) { opened = true; query = ""; selected = null; status = "idle"; choose(); notify(); }
    return true;
  }
  function close() {
    if (!opened && !active) return;
    invalidate(); notify();
  }
  function setQuery(value: string) {
    if (!opened || active || !sync() || !opened || !validText(value, LIMITS.query)) return false;
    query = value; selected = null; status = "idle"; choose(); notify(); return true;
  }
  function move(step: -1 | 1) {
    if (!opened || active || !sync() || !opened || (step !== -1 && step !== 1)) return false;
    const available = rows().filter(cmd => cmd.available);
    if (!available.length) return false;
    const index = available.findIndex(cmd => cmd.id === selected);
    selected = available[(index + step + available.length) % available.length].id; notify(); return true;
  }
  async function activate(id: string | null = selected): Promise<boolean> {
    if (disposed || !opened || active || !id || !snapshot || !validIdentifier(id)) return false;
    const original = snapshot;
    const selectedCommand = rows().find(cmd => cmd.id === id && cmd.available);
    if (!selectedCommand) return false;
    const current = read();
    if (!current || !same(original, current) || !current.commands.some(cmd => sameCommand(cmd, selectedCommand))) {
      snapshot = current; invalidate(); notify(); return false;
    }
    const sequence = ++generation, controller = new AbortController();
    active = controller; status = "idle"; notify();
    const stillCurrent = () => !disposed && sequence === generation && active === controller &&
      !controller.signal.aborted && snapshot === original;
    if (!stillCurrent()) return false;
    const final = read();
    if (!final || !same(original, final)) { snapshot = final; invalidate(); notify(); return false; }
    try {
      await host.dispatch(Object.freeze({ scope: original.scope, commandId: id }), controller.signal);
    } catch {
      if (!stillCurrent()) return false;
      const latest = read();
      if (!latest || !same(original, latest)) { snapshot = latest; invalidate(); notify(); return false; }
      active = null; status = "failed"; notify(); return false;
    }
    if (!stillCurrent()) return false;
    const latest = read();
    if (!latest || !same(original, latest)) { snapshot = latest; invalidate(); notify(); return false; }
    active = null; invalidate(); notify(); return true;
  }
  return { view, refresh, disconnect, open, close, setQuery, move, activate,
    subscribe(observer: (view: View) => void) {
      if (disposed) return () => {};
      observers.add(observer); observer(view());
      return () => { observers.delete(observer); };
    },
    dispose() { if (disposed) return; disposed = true; snapshot = null; invalidate(); observers.clear(); },
  };
}
