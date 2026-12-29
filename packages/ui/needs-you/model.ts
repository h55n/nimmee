export const MAX_PENDING = 100;
export const DISPLAY_FRESHNESS_MS = 30_000;
const kinds = ['approval', 'question', 'sign-in', 'secret', 'message'] as const;
export type RequestKind = typeof kinds[number];
export const requestTitle: Readonly<Record<RequestKind, string>> = Object.freeze({
  approval: 'Review action',
  question: 'Answer question',
  'sign-in': 'Review sign-in request',
  secret: 'Review secret request',
  message: 'Read direct message'
});
const locations = ['cloud', 'device', 'unknown'] as const;
export type Location = typeof locations[number];

export type Scope = Readonly<{
  viewerId: string; workspaceId: string; authorizationRevision: number; challenge: string;
}>;
type Identity = Readonly<Omit<Scope, 'challenge'> & { viewerLabel: string; workspaceLabel: string }>;
type HostItem = Readonly<{
  threadId: string; threadLabel: string; itemId: string; itemVersion: number;
  kind: RequestKind; agentLabel: string; location: Location; requestedAt: string; expiresAt: string | null;
}>;
export type ReviewSelection = Readonly<Scope & {
  snapshotRevision: number; threadId: string; itemId: string; itemVersion: number;
}>;
export type PendingRow = Readonly<Pick<HostItem, 'kind' | 'agentLabel' | 'location' | 'requestedAt' | 'expiresAt'> & {
  key: string; selection: ReviewSelection;
}>;
export type PendingGroup = Readonly<{ label: string; rows: readonly PendingRow[] }>;
export type Unavailable = 'offline' | 'error' | 'unknown';
export type InboxView =
  | Readonly<{ status: 'loading' | Unavailable; scope: Scope | null; count: null }>
  | Readonly<{
      status: 'current'; scope: Scope; count: number; viewerLabel: string; workspaceLabel: string;
      observedAt: string; groups: readonly PendingGroup[];
    }>;

function exactKeys(raw: object, keys: readonly string[]): boolean {
  const p = Object.getPrototypeOf(raw);
  if (p !== Object.prototype && p !== null) return false;
  const names = Reflect.ownKeys(raw);
  return names.length === keys.length && names.every(k => typeof k === 'string' && keys.includes(k));
}
function field(raw: object, key: string): { value: unknown } | null {
  const d = Object.getOwnPropertyDescriptor(raw, key);
  if (!d || !d.enumerable || !('value' in d)) return null;
  return { value: d.value };
}
function record(raw: unknown, keys: readonly string[]): Record<string, unknown> | null {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw) || !exactKeys(raw, keys)) return null;
  const out: Record<string, unknown> = Object.create(null);
  for (const k of keys) {
    const d = field(raw, k);
    if (!d) return null;
    out[k] = d.value;
  }
  return out;
}
function entries(raw: unknown): readonly unknown[] | null {
  if (!Array.isArray(raw)) return null;
  const d = Object.getOwnPropertyDescriptor(raw, 'length');
  const length: unknown = d && 'value' in d ? d.value : undefined;
  if (typeof length !== 'number' || !Number.isSafeInteger(length) || length < 0 ||
    length > MAX_PENDING || Reflect.ownKeys(raw).length !== length + 1) return null;
  const out: unknown[] = [];
  for (let i = 0; i < length; i++) {
    const item = field(raw, String(i));
    if (!item) return null;
    out.push(item.value);
  }
  return out;
}
const unsafe = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u;
function opaque(raw: unknown): raw is string {
  return typeof raw === 'string' && raw.length > 0 && raw.length <= 512 &&
    [...raw].length <= 256 && !unsafe.test(raw);
}
function label(raw: unknown): raw is string {
  return typeof raw === 'string' && raw.length > 0 && raw.length <= 160 &&
    [...raw].length <= 80 && raw.trim() === raw && !unsafe.test(raw) && !/[<>]/u.test(raw);
}
function positive(raw: unknown): raw is number {
  return typeof raw === 'number' && Number.isSafeInteger(raw) && raw > 0;
}
function revision(raw: unknown): raw is number {
  return typeof raw === 'number' && Number.isSafeInteger(raw) && raw >= 0;
}
function instant(raw: unknown): raw is string {
  if (typeof raw !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/u.test(raw)) return false;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) && new Date(ms).toISOString() === raw;
}
function isKind(raw: unknown): raw is RequestKind {
  return kinds.some(k => k === raw);
}
function isLocation(raw: unknown): raw is Location {
  return locations.some(k => k === raw);
}
const identityKeys = ['viewerId', 'workspaceId', 'authorizationRevision', 'viewerLabel', 'workspaceLabel'] as const;
const scopeKeys = ['viewerId', 'workspaceId', 'authorizationRevision', 'challenge'] as const;
const itemKeys = ['threadId', 'threadLabel', 'itemId', 'itemVersion', 'kind', 'agentLabel', 'location', 'requestedAt', 'expiresAt'] as const;
function decodeIdentity(raw: unknown): Identity | null {
  const x = record(raw, identityKeys);
  if (!x || !opaque(x.viewerId) || !opaque(x.workspaceId) || !positive(x.authorizationRevision) ||
    !label(x.viewerLabel) || !label(x.workspaceLabel)) return null;
  return Object.freeze({
    viewerId: x.viewerId, workspaceId: x.workspaceId, authorizationRevision: x.authorizationRevision,
    viewerLabel: x.viewerLabel, workspaceLabel: x.workspaceLabel
  });
}
function decodeScope(raw: unknown): Scope | null {
  const x = record(raw, scopeKeys);
  if (!x || !opaque(x.viewerId) || !opaque(x.workspaceId) || !positive(x.authorizationRevision) || !opaque(x.challenge)) return null;
  return Object.freeze({
    viewerId: x.viewerId, workspaceId: x.workspaceId, authorizationRevision: x.authorizationRevision, challenge: x.challenge
  });
}
export function sameScope(a: Scope | null, b: Scope | null): boolean {
  return a !== null && b !== null && a.viewerId === b.viewerId && a.workspaceId === b.workspaceId &&
    a.authorizationRevision === b.authorizationRevision && a.challenge === b.challenge;
}
function decodeItem(raw: unknown, observedAt: string): HostItem | null {
  const x = record(raw, itemKeys);
  if (!x || !opaque(x.threadId) || !label(x.threadLabel) || !opaque(x.itemId) || !positive(x.itemVersion) ||
    !isKind(x.kind) || !label(x.agentLabel) || !isLocation(x.location) || !instant(x.requestedAt) ||
    x.requestedAt > observedAt ||
    !(x.expiresAt === null || (instant(x.expiresAt) && x.expiresAt > x.requestedAt))) return null;
  return Object.freeze({
    threadId: x.threadId, threadLabel: x.threadLabel, itemId: x.itemId, itemVersion: x.itemVersion,
    kind: x.kind, agentLabel: x.agentLabel, location: x.location, requestedAt: x.requestedAt, expiresAt: x.expiresAt
  });
}
function order(a: string, b: string): number { return a < b ? -1 : a > b ? 1 : 0; }
function keyOf(item: HostItem): string { return JSON.stringify([item.threadId, item.itemId]); }

export class NeedsYouModel {
  #generation = 0;
  #nonce = globalThis.crypto.randomUUID();
  #scope: Scope | null = null;
  #labels: Pick<Identity, 'viewerLabel' | 'workspaceLabel'> | null = null;
  #blocked = true;
  #last: { revision: number; observedAt: string; fingerprint: string } | null = null;
  #receivedAt = 0;
  #deadline = 0;
  #state: InboxView = Object.freeze({ status: 'unknown', scope: null, count: null });
  #clock: () => number;
  constructor(clock: () => number = () => performance.now()) { this.#clock = clock; }
  #clear(status: 'loading' | Unavailable): void {
    this.#state = Object.freeze({ status, scope: this.#scope, count: null });
  }
  #fail(): void {
    this.#blocked = true;
    this.#labels = null;
    this.#last = null;
    this.#clear('error');
  }
  begin(rawIdentity: unknown): Scope | null {
    this.#scope = null;
    this.#labels = null;
    this.#last = null;
    this.#blocked = true;
    let identity: Identity | null = null;
    try { identity = decodeIdentity(rawIdentity); } catch { identity = null; }
    if (!identity || this.#generation === Number.MAX_SAFE_INTEGER) { this.#clear('error'); return null; }
    this.#scope = Object.freeze({
      viewerId: identity.viewerId, workspaceId: identity.workspaceId,
      authorizationRevision: identity.authorizationRevision, challenge: this.#nonce + ':' + ++this.#generation
    });
    this.#labels = Object.freeze({ viewerLabel: identity.viewerLabel, workspaceLabel: identity.workspaceLabel });
    this.#blocked = false;
    this.#clear('loading');
    return this.#scope;
  }
  unavailable(rawScope: unknown, status: Unavailable): void {
    let scope: Scope | null = null;
    try { scope = decodeScope(rawScope); } catch { scope = null; }
    if (!scope) { this.#fail(); return; }
    if (!sameScope(this.#scope, scope)) return;
    this.#blocked = true;
    this.#labels = null;
    this.#last = null;
    this.#clear(status === 'offline' || status === 'error' ? status : 'unknown');
  }
  receive(raw: unknown): boolean {
    if (this.#blocked || !this.#scope || !this.#labels) return false;
    try {
      if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) { this.#fail(); return false; }
      const scope = decodeScope(field(raw, 'scope')?.value);
      if (!scope) { this.#fail(); return false; }
      if (!sameScope(this.#scope, scope)) return false;
      const snapshotRevision = field(raw, 'revision')?.value;
      if (!revision(snapshotRevision)) { this.#fail(); return false; }
      if (this.#last && snapshotRevision < this.#last.revision) return false;
      if (!exactKeys(raw, ['scope', 'revision', 'observedAt', 'complete', 'items'])) { this.#fail(); return false; }
      const observedAt = field(raw, 'observedAt')?.value;
      const complete = field(raw, 'complete')?.value;
      const capturedItems = field(raw, 'items')?.value;
      if (!instant(observedAt) || complete !== true) { this.#fail(); return false; }
      const rawItems = entries(capturedItems);
      if (!rawItems) { this.#fail(); return false; }
      const items: HostItem[] = [];
      const keys = new Set<string>();
      const threadLabels = new Map<string, string>();
      for (const rawItem of rawItems) {
        const item = decodeItem(rawItem, observedAt);
        if (!item || keys.has(keyOf(item)) ||
          (threadLabels.has(item.threadId) && threadLabels.get(item.threadId) !== item.threadLabel)) { this.#fail(); return false; }
        keys.add(keyOf(item));
        threadLabels.set(item.threadId, item.threadLabel);
        items.push(item);
      }
      items.sort((a, b) => order(keyOf(a), keyOf(b)));
      const fingerprint = JSON.stringify({ observedAt, items });
      if (this.#last) {
        if (observedAt < this.#last.observedAt || (snapshotRevision === this.#last.revision && fingerprint !== this.#last.fingerprint)) {
          this.#fail(); return false;
        }
        if (snapshotRevision === this.#last.revision) return false;
      }
      const now = this.#clock();
      if (!Number.isFinite(now) || (this.#last !== null && now < this.#receivedAt)) { this.#fail(); return false; }
      const sameInstant = this.#last !== null && observedAt === this.#last.observedAt;
      if (!sameInstant) this.#receivedAt = now;
      this.#last = { revision: snapshotRevision, observedAt, fingerprint };
      const observedMs = Date.parse(observedAt);
      const pending = items.filter(item => item.expiresAt === null || item.expiresAt > observedAt);
      const lifetime = pending.reduce((ms, item) => item.expiresAt === null ? ms : Math.min(ms, Date.parse(item.expiresAt) - observedMs), DISPLAY_FRESHNESS_MS);
      this.#deadline = sameInstant ? Math.min(this.#deadline, this.#receivedAt + lifetime) : this.#receivedAt + lifetime;
      if (!Number.isFinite(this.#deadline)) { this.#fail(); return false; }
      const byThread = new Map<string, { label: string; rows: PendingRow[] }>();
      pending.sort((a, b) => order(a.expiresAt ?? '~', b.expiresAt ?? '~') ||
        order(a.requestedAt, b.requestedAt) || order(keyOf(a), keyOf(b)));
      for (const item of pending) {
        let group = byThread.get(item.threadId);
        if (!group) { group = { label: item.threadLabel, rows: [] }; byThread.set(item.threadId, group); }
        const selection: ReviewSelection = Object.freeze({
          ...this.#scope, snapshotRevision, threadId: item.threadId,
          itemId: item.itemId, itemVersion: item.itemVersion
        });
        group.rows.push(Object.freeze({
          key: keyOf(item), selection, kind: item.kind, agentLabel: item.agentLabel,
          location: item.location, requestedAt: item.requestedAt, expiresAt: item.expiresAt
        }));
      }
      this.#state = Object.freeze({
        status: 'current', scope: this.#scope, count: pending.length, ...this.#labels, observedAt,
        groups: Object.freeze([...byThread.values()].map(g => Object.freeze({ label: g.label, rows: Object.freeze(g.rows) })))
      });
      return true;
    } catch { this.#fail(); return false; }
  }
  view(): InboxView {
    if (this.#state.status === 'current') {
      const now = this.#clock();
      if (!Number.isFinite(now) || now < this.#receivedAt) this.#fail();
      else if (now >= this.#deadline) this.#clear('unknown');
    }
    return this.#state;
  }
  remainingMs(): number | null {
    if (this.view().status !== 'current') return null;
    const now = this.#clock();
    if (!Number.isFinite(now) || now < this.#receivedAt) { this.#fail(); return null; }
    return Math.max(0, Math.ceil(this.#deadline - now));
  }
  select(selection: ReviewSelection): ReviewSelection | null {
    const state = this.view();
    if (state.status !== 'current') return null;
    return state.groups.some(g => g.rows.some(r => r.selection === selection)) ? selection : null;
  }
}
