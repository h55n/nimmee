export const LIMITS = Object.freeze({
  minWidth: 220, maxWidth: 480, defaultWidth: 280, keyboardStep: 16,
  compactBelow: 768, minContent: 360, desktopHandleSpace: 16, compactMargin: 32,
  minViewport: 160, maxViewport: 10000, maxPointer: 20000, id: 96, record: 256,
});
export type Scope = Readonly<{viewer: string; workspace: string; device: string; revision: string}>;
export type Host = Readonly<{current(): Scope | null}>;
export type PreferenceStore = Readonly<{
  read(key: string): string | null;
  replace(key: string, expected: string | null, next: string): boolean;
}>;
type Value = Readonly<{schema: 1; revision: number; width: number; hidden: boolean}>;
type Ready = Readonly<{kind: "ready"; raw: string | null; value: Value}>;
type Loaded = Ready | Readonly<{kind: "corrupt" | "unavailable"}>;
type Notice = "changed" | "cancelled" | "write-refused" | "write-unconfirmed" | "revision-limit" | null;
type Drag = {token: number; startX: number; width: number; preview: number; generation: number};
export type LayoutView = Readonly<{
  generation: number; scope: Scope | null;
  status: "ready" | "corrupt" | "unavailable" | "disconnected"; notice: Notice;
  preferredWidth: number | null; desktopHidden: boolean | null;
  compact: boolean; visible: boolean; displayWidth: number; maxWidth: number; resizing: boolean; temporary: boolean;
}>;

const prefix = "nimmee.sidebar-layout.v1:";
const id = (value: unknown): value is string =>
  typeof value === "string" && value.length <= LIMITS.id && /^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(value);
function own(value: unknown, keys: readonly string[]): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) return null;
  const fields = Object.getOwnPropertyDescriptors(value);
  if (Reflect.ownKeys(fields).length !== keys.length) return null;
  const copy: Record<string, unknown> = Object.create(null);
  for (const k of keys) {
    if (!Object.hasOwn(fields, k) || !Object.hasOwn(fields[k], "value")) return null;
    copy[k] = fields[k].value;
  }
  return copy;
}
function parseScope(input: unknown): Scope | null {
  try {
    const s = own(input, ["viewer", "workspace", "device", "revision"]);
    if (!s || !id(s.viewer) || !id(s.workspace) || !id(s.device) || !id(s.revision)) return null;
    return Object.freeze({viewer: s.viewer, workspace: s.workspace, device: s.device, revision: s.revision});
  } catch { return null; }
}
const sameScope = (a: Scope, b: Scope) => a.viewer === b.viewer && a.workspace === b.workspace && a.device === b.device && a.revision === b.revision;
export function preferenceKey(input: Scope): string {
  const scope = parseScope(input);
  if (!scope) throw new TypeError("Invalid preference scope");
  return prefix + JSON.stringify([scope.viewer, scope.workspace, scope.device]);
}
function keyValid(key: string): boolean {
  if (typeof key !== "string" || !key.startsWith(prefix) || key.length > prefix.length + LIMITS.id * 3 + 16) return false;
  try {
    const tuple = JSON.parse(key.slice(prefix.length));
    return Array.isArray(tuple) && tuple.length === 3 && tuple.every(id) && prefix + JSON.stringify(tuple) === key;
  } catch { return false; }
}
const defaultValue: Value = Object.freeze({schema: 1, revision: 0, width: LIMITS.defaultWidth, hidden: false});
const widthValid = (w: unknown): w is number =>
  typeof w === "number" && Number.isSafeInteger(w) && w >= LIMITS.minWidth && w <= LIMITS.maxWidth;
function decode(raw: unknown): Ready | null {
  if (raw === null) return {kind: "ready", raw, value: defaultValue};
  if (typeof raw !== "string" || raw.length > LIMITS.record) return null;
  try {
    const x = own(JSON.parse(raw), ["schema", "revision", "width", "hidden"]);
    if (!x || x.schema !== 1 || typeof x.revision !== "number" || !Number.isSafeInteger(x.revision) ||
        x.revision < 1 || !widthValid(x.width) || typeof x.hidden !== "boolean") return null;
    const value: Value = Object.freeze({schema: 1, revision: x.revision, width: x.width, hidden: x.hidden});
    if (JSON.stringify(value) !== raw) return null;
    return {kind: "ready", raw, value};
  } catch { return null; }
}
type StorageLike = Readonly<{getItem(key: string): string | null; setItem(key: string, value: string): void}>;
export function createLocalPreferenceStore(storage: StorageLike): PreferenceStore {
  function checked(key: string) {
    if (!keyValid(key)) throw new TypeError("Invalid sidebar storage key");
  }
  return Object.freeze({
    read(key: string) {
      checked(key);
      return storage.getItem(key);
    },
    replace(key: string, expected: string | null, next: string) {
      checked(key);
      const before = decode(expected), after = decode(next);
      if (!before || !after || after.raw === null || after.value.revision !== before.value.revision + 1)
        throw new TypeError("Invalid sidebar preference replacement");
      if (storage.getItem(key) !== expected) return false;
      storage.setItem(key, next);
      return storage.getItem(key) === next;
    },
  });
}
const clamp = (n: number, low: number, high: number) => Math.min(high, Math.max(low, n));
const coordinate = (x: number) => Number.isFinite(x) && Math.abs(x) <= LIMITS.maxPointer;

export function createSidebarLayout(host: Host, store: PreferenceStore) {
  let scope: Scope | null = null, loaded: Loaded | null = null, connected = false, disposed = false;
  let generation = 0, nextDrag = 0, drag: Drag | null = null, notice: Notice = null, viewport = 1440, compactOpen = false, fallbackHidden = false;
  const listeners = new Set<(v: LayoutView) => void>();
  const readScope = () => { try { return parseScope(host.current()); } catch { return null; } };
  function readRecord(s: Scope): Loaded {
    try { return decode(store.read(preferenceKey(s))) ?? {kind: "corrupt"}; }
    catch { return {kind: "unavailable"}; }
  }
  function close() {
    if (connected || scope || loaded) generation++;
    connected = false; scope = null; loaded = null; drag = null; compactOpen = false; fallbackHidden = false; notice = null;
  }
  function sameLoaded(a: Loaded | null, b: Loaded): boolean {
    return a?.kind === b.kind && (a.kind !== "ready" || b.kind !== "ready" || a.raw === b.raw);
  }
  function updateRecord(next: Loaded) {
    if (!sameLoaded(loaded, next)) {
      if (drag) notice = "changed";
      else if (loaded) notice = null;
      if (loaded?.kind !== next.kind) { compactOpen = false; fallbackHidden = false; }
      drag = null; loaded = next; generation++;
    }
  }
  function sync() {
    if (disposed || !connected || !scope) return false;
    const current = readScope();
    if (!current || !sameScope(scope, current)) { close(); return false; }
    const next = readRecord(current), confirmed = readScope();
    if (!confirmed || !sameScope(current, confirmed)) { close(); return false; }
    updateRecord(next);
    return loaded?.kind === "ready";
  }
  const compact = () => viewport < LIMITS.compactBelow;
  const desktopMax = () => clamp(viewport - LIMITS.minContent - LIMITS.desktopHandleSpace, LIMITS.minWidth, LIMITS.maxWidth);
  function view(): LayoutView {
    sync();
    const ready = loaded?.kind === "ready" && scope !== null;
    const value = ready && loaded?.kind === "ready" ? loaded.value : null;
    const small = compact();
    const temporary = connected && scope !== null && loaded !== null && !ready;
    const visible = (!!value || temporary) && (small ? compactOpen : value ? !value.hidden : !fallbackHidden);
    const max = small ? Math.min(LIMITS.maxWidth, Math.max(0, viewport - LIMITS.compactMargin)) : desktopMax();
    const displayWidth = visible ? Math.min(max, drag?.preview ?? value?.width ?? LIMITS.defaultWidth) : 0;
    return Object.freeze({
      generation, scope: connected ? scope : null, status: connected ? loaded?.kind ?? "unavailable" : "disconnected", notice,
      preferredWidth: value?.width ?? null, desktopHidden: value?.hidden ?? null,
      compact: small, visible, displayWidth, maxWidth: max, resizing: drag !== null, temporary,
    });
  }
  function notify() { const v = view(); for (const fn of listeners) fn(v); }
  function refresh() {
    if (disposed) return false;
    close();
    const now = readScope();
    if (!now) { notify(); return false; }
    connected = true; scope = now; generation++;
    const next = readRecord(now), confirmed = readScope();
    if (!confirmed || !sameScope(now, confirmed)) { close(); notify(); return false; }
    updateRecord(next); notify();
    return connected && loaded?.kind === "ready";
  }
  function disconnect() { close(); notify(); }
  function setViewport(width: number) {
    if (disposed || !Number.isSafeInteger(width) || width < LIMITS.minViewport || width > LIMITS.maxViewport) return false;
    if (width === viewport) return true;
    const wasCompact = compact(); viewport = width;
    if (wasCompact !== compact()) compactOpen = false;
    if (drag) { drag = null; notice = "changed"; }
    generation++; notify(); return true;
  }
  function currentReady(stamp: number): Ready | null {
    if (!sync() || stamp !== generation || loaded?.kind !== "ready" || !scope) return null;
    return loaded;
  }
  function failChanged(next: Loaded) {
    updateRecord(next); drag = null; notice = "changed"; generation++; notify(); return false;
  }
  function commit(before: Ready, nextWidth: number, nextHidden: boolean) {
    if (!scope || !connected || !widthValid(nextWidth)) return false;
    if (before.value.width === nextWidth && before.value.hidden === nextHidden) return false;
    if (before.value.revision >= Number.MAX_SAFE_INTEGER) { notice = "revision-limit"; notify(); return false; }
    const expectedScope = scope, first = readScope();
    if (!first || !sameScope(expectedScope, first)) { close(); notify(); return false; }
    const current = readRecord(first);
    if (current.kind !== "ready" || current.raw !== before.raw) return failChanged(current);
    const final = readScope();
    if (!final || !sameScope(expectedScope, final)) { close(); notify(); return false; }
    const next = JSON.stringify({schema: 1, revision: before.value.revision + 1, width: nextWidth, hidden: nextHidden});
    let accepted = false, uncertain = false;
    try { accepted = store.replace(preferenceKey(final), before.raw, next) === true; }
    catch { uncertain = true; }
    const afterScope = readScope();
    if (!afterScope || !sameScope(expectedScope, afterScope)) { close(); notify(); return false; }
    const actual = readRecord(afterScope), confirmed = readScope();
    if (!confirmed || !sameScope(expectedScope, confirmed)) { close(); notify(); return false; }
    if (loaded?.kind !== actual.kind) { compactOpen = false; fallbackHidden = false; }
    loaded = actual; drag = null; generation++;
    const saved = accepted && actual.kind === "ready" && actual.raw === next;
    notice = saved ? null : uncertain || accepted || actual.kind !== "ready" ? "write-unconfirmed" : "write-refused";
    notify(); return saved && connected && loaded?.kind === "ready" && loaded.raw === next;
  }
  function toggle(stamp: number) {
    sync();
    if (disposed || !connected || !scope || !loaded || stamp !== generation || drag) return false;
    if (compact() || loaded.kind !== "ready") {
      if (compact()) compactOpen = !compactOpen; else fallbackHidden = !fallbackHidden;
      generation++; notice = null; notify(); return connected;
    }
    return commit(loaded, loaded.value.width, !loaded.value.hidden);
  }
  function resizeKey(key: string, stamp: number) {
    const before = currentReady(stamp);
    if (!before || drag || compact() || before.value.hidden) return false;
    const display = Math.min(before.value.width, desktopMax());
    let next: number;
    if (key === "ArrowLeft") next = display - LIMITS.keyboardStep;
    else if (key === "ArrowRight") next = display + LIMITS.keyboardStep;
    else if (key === "Home") next = LIMITS.minWidth;
    else if (key === "End") next = desktopMax();
    else return false;
    next = clamp(next, LIMITS.minWidth, desktopMax());
    if (next === display) return false;
    return commit(before, next, false);
  }
  function beginDrag(x: number, stamp: number): number | null {
    const before = currentReady(stamp);
    if (!before || !coordinate(x) || drag || compact() || before.value.hidden) return null;
    const w = Math.min(before.value.width, desktopMax());
    drag = {token: ++nextDrag, startX: x, width: w, preview: w, generation};
    notice = null; const token = drag.token; notify(); return drag?.token === token ? token : null;
  }
  function moveDrag(token: number, x: number) {
    if (!sync() || !drag || drag.token !== token || drag.generation !== generation || !coordinate(x)) return false;
    drag.preview = clamp(drag.width + Math.round(x - drag.startX), LIMITS.minWidth, desktopMax());
    notify(); return drag?.token === token;
  }
  function finishDrag(token: number, x: number) {
    if (!sync() || !drag || drag.token !== token || drag.generation !== generation || loaded?.kind !== "ready") return false;
    if (!coordinate(x)) { drag = null; generation++; notice = "cancelled"; notify(); return false; }
    const before = loaded, initial = drag.width;
    const w = clamp(initial + Math.round(x - drag.startX), LIMITS.minWidth, desktopMax());
    drag = null;
    if (w === initial) { generation++; notify(); return false; }
    return commit(before, w, false);
  }
  function cancelDrag(token: number) {
    if (!sync() || !drag || drag.token !== token) return false;
    drag = null; generation++; notice = "cancelled"; notify(); return true;
  }
  return {view, refresh, disconnect, setViewport, toggle, resizeKey, beginDrag, moveDrag, finishDrag, cancelDrag,
    subscribe(fn: (v: LayoutView) => void) {
      if (disposed) return () => {};
      listeners.add(fn); fn(view()); return () => { listeners.delete(fn); };
    },
    dispose() { disposed = true; close(); listeners.clear(); },
  };
}
