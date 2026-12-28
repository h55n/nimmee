export type ThreadScope = Readonly<{
  viewer: string;
  workspace: string;
  thread: string;
  authorizationRevision: string;
}>;

export type TranscriptMessage = Readonly<{ id: string; text: string }>;
export type Match = Readonly<{ messageId: string; start: number; end: number }>;
type Cursor = string | null;
export type SearchView = Readonly<{
  scope: ThreadScope | null;
  query: string;
  messages: readonly TranscriptMessage[];
  matches: readonly Match[];
  selectedIndex: number;
  cappedMatches: boolean;
  status: "idle" | "loading" | "ready" | "offline" | "error" | "limited";
  canLoadOlder: boolean;
  completeHistory: boolean;
}>;

export type LoadTranscript = (scope: ThreadScope, older: Cursor, signal: AbortSignal) => Promise<unknown>;
type Indexed = { message: TranscriptMessage; folded: string; offsets: Uint32Array | null };
type LoadState =
  | { kind: "idle" | "offline" | "done" | "limited" }
  | { kind: "available" | "error"; cursor: Cursor }
  | { kind: "loading"; cursor: Cursor; controller: AbortController };

export const LIMITS = Object.freeze({
  maxQuery: 256, retainedQueries: 24, messagesPerPage: 120, charactersPerPage: 128_000,
  charactersPerMessage: 16_000, totalMessages: 1_600, totalCharacters: 512_000, pages: 24, matches: 2_000,
});
const segmenter = new Intl.Segmenter("und", { granularity: "grapheme" });
const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const opaque = (value: unknown, max: number): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= max;

function scopeFrom(raw: unknown): ThreadScope | null {
  if (!record(raw)) return null;
  const { viewer, workspace, thread, authorizationRevision } = raw;
  if (!opaque(viewer, 128) || !opaque(workspace, 128) || !opaque(thread, 128) || !opaque(authorizationRevision, 128)) {
    return null;
  }
  return Object.freeze({ viewer, workspace, thread, authorizationRevision });
}

function authorityKey(scope: ThreadScope) {
  return JSON.stringify([scope.viewer, scope.workspace, scope.authorizationRevision]);
}

function sameScope(a: ThreadScope, b: ThreadScope) {
  return a.viewer === b.viewer && a.workspace === b.workspace && a.thread === b.thread &&
    a.authorizationRevision === b.authorizationRevision;
}

function pageFrom(raw: unknown, scope: ThreadScope): { messages: TranscriptMessage[]; older: Cursor } | null {
  if (!record(raw)) return null;
  const received = scopeFrom(raw.scope);
  const { messages, older } = raw;
  if (!received || !sameScope(scope, received) || !Array.isArray(messages) ||
      messages.length > LIMITS.messagesPerPage || !(older === null || opaque(older, 512))) return null;
  const out: TranscriptMessage[] = [];
  let chars = 0;
  for (const item of messages as unknown[]) {
    if (!record(item) || !opaque(item.id, 128) || typeof item.text !== "string" ||
        item.text.length > LIMITS.charactersPerMessage) return null;
    chars += item.text.length;
    if (chars > LIMITS.charactersPerPage) return null;
    out.push(Object.freeze({ id: item.id, text: item.text }));
  }
  return { messages: out, older };
}

function index(message: TranscriptMessage): Indexed {
  const { text } = message;
  if (/^[\x00-\x7F]*$/.test(text)) return { message, folded: text.toLowerCase(), offsets: null };
  const pieces: string[] = [];
  const offsets: number[] = [];
  for (const part of segmenter.segment(text)) {
    const folded = part.segment.normalize("NFC").toLowerCase();
    pieces.push(folded);
    for (let i = 0; i < folded.length; i++) offsets.push(part.index, part.index + part.segment.length);
  }
  // Unicode sigma forms share one case match; the one-code-unit substitution retains source offsets. https://www.unicode.org/faq/casemap_charprop.html
  return { message, folded: pieces.join("").replace(/\u03c2/gu, "\u03c3"), offsets: Uint32Array.from(offsets) };
}

function locate(entries: readonly Indexed[], query: string) {
  const needle = query.trim() ? index({ id: "", text: query }).folded : "";
  const matches: Match[] = [];
  if (!needle) return { matches: Object.freeze(matches), capped: false };
  for (const row of entries) {
    let offset = 0;
    let prevEnd = 0;
    while (offset < row.folded.length) {
      const location = row.folded.indexOf(needle, offset);
      if (location < 0) break;
      offset = location + needle.length;
      const start = row.offsets?.[location * 2] ?? location;
      const end = row.offsets?.[(offset - 1) * 2 + 1] ?? offset;
      if (start < prevEnd) continue;
      if (matches.length === LIMITS.matches) return { matches: Object.freeze(matches), capped: true };
      matches.push(Object.freeze({ messageId: row.message.id, start, end }));
      prevEnd = end;
    }
  }
  return { matches: Object.freeze(matches), capped: false };
}

export function createTranscriptSearch(load: LoadTranscript) {
  let scope: ThreadScope | null = null;
  let cacheKey = "";
  const queries = new Map<string, string>();
  let query = "";
  let records: readonly Indexed[] = [];
  let transcript: readonly TranscriptMessage[] = Object.freeze([]);
  let matches: readonly Match[] = Object.freeze([]);
  let selectedIndex = -1;
  let cappedMatches = false;
  let chars = 0;
  let loadState: LoadState = { kind: "idle" };
  const known = new Map<string, TranscriptMessage>();
  const used = new Set<Cursor>();
  const listeners = new Set<(view: SearchView) => void>();

  function view(): SearchView {
    const { kind } = loadState;
    return {
      scope, query, messages: transcript, matches, selectedIndex, cappedMatches,
      status: kind === "available" || kind === "done" ? "ready" : kind,
      canLoadOlder: kind === "available" || kind === "error",
      completeHistory: kind === "done",
    };
  }

  function publish() {
    const current = view();
    for (const listener of listeners) listener(current);
  }

  function reset(next: LoadState) {
    const pending = loadState.kind === "loading" ? loadState.controller : null;
    loadState = next;
    records = [];
    transcript = Object.freeze([]);
    matches = Object.freeze([]);
    selectedIndex = -1;
    cappedMatches = false;
    chars = 0;
    known.clear();
    used.clear();
    pending?.abort();
  }

  function syncMatches(keepSelected: boolean) {
    const previous = keepSelected ? matches[selectedIndex] : null;
    const result = locate(records, query);
    matches = result.matches;
    cappedMatches = result.capped;
    const found = previous ? matches.findIndex(match =>
      match.messageId === previous.messageId && match.start === previous.start && match.end === previous.end) : -1;
    selectedIndex = found >= 0 ? found : matches.length ? 0 : -1;
  }

  async function loadOlder() {
    if (!scope || (loadState.kind !== "available" && loadState.kind !== "error")) return;
    const thread = scope;
    const pending: LoadState = { kind: "loading", cursor: loadState.cursor, controller: new AbortController() };
    loadState = pending;
    publish();
    if (loadState !== pending) return;
    try {
      const raw = await load(thread, pending.cursor, pending.controller.signal);
      if (loadState !== pending || scope !== thread || pending.controller.signal.aborted) return;
      const page = pageFrom(raw, thread);
      if (!page || (page.older !== null && (page.older === pending.cursor || used.has(page.older)))) {
        throw new Error("Invalid transcript page.");
      }
      const seen = new Map<string, TranscriptMessage>();
      let extraChars = 0;
      for (const item of page.messages) {
        const previous = known.get(item.id) ?? seen.get(item.id);
        if (previous) {
          if (previous.text !== item.text) throw new Error("Conflicting transcript page.");
          continue;
        }
        seen.set(item.id, item);
        extraChars += item.text.length;
      }
      if (loadState !== pending || scope !== thread || pending.controller.signal.aborted) return;
      if (known.size + seen.size > LIMITS.totalMessages || chars + extraChars > LIMITS.totalCharacters) {
        loadState = { kind: "limited" };
      } else {
        const entries = [...seen.values()].map(index);
        for (const item of seen.values()) known.set(item.id, item);
        records = [...entries, ...records];
        transcript = Object.freeze(records.map(entry => entry.message));
        chars += extraChars;
        used.add(pending.cursor);
        loadState = page.older === null ? { kind: "done" } :
          used.size >= LIMITS.pages ? { kind: "limited" } : { kind: "available", cursor: page.older };
        syncMatches(true);
      }
    } catch {
      if (loadState !== pending || scope !== thread || pending.controller.signal.aborted) return;
      loadState = { kind: "error", cursor: pending.cursor };
    }
    publish();
  }

  async function connect(raw: unknown) {
    let next: ThreadScope | null;
    try {
      next = scopeFrom(raw);
    } catch {
      next = null;
    }
    const domain = next ? authorityKey(next) : "";
    if (domain !== cacheKey) {
      queries.clear();
      cacheKey = domain;
    }
    scope = next;
    query = next ? queries.get(next.thread) ?? "" : "";
    reset(next ? { kind: "available", cursor: null } : { kind: "idle" });
    if (next && scope === next) await loadOlder();
    else publish();
  }

  function setQuery(value: unknown): boolean {
    if (!scope || typeof value !== "string" || value.length > LIMITS.maxQuery) return false;
    if (query === value) return true;
    query = value;
    const room = scope.thread;
    queries.delete(room);
    if (query) {
      queries.set(room, query);
      if (queries.size > LIMITS.retainedQueries) {
        const oldest = queries.keys().next();
        if (!oldest.done) queries.delete(oldest.value);
      }
    }
    syncMatches(false);
    publish();
    return true;
  }

  function move(step: 1 | -1): Match | null {
    if (!matches.length || (step !== 1 && step !== -1)) return null;
    selectedIndex = (selectedIndex + step + matches.length) % matches.length;
    const match = matches[selectedIndex];
    publish();
    return match;
  }

  return Object.freeze({
    connect, loadOlder, setQuery, move, view,
    disconnect() {
      reset(scope ? { kind: "offline" } : { kind: "idle" });
      publish();
    },
    subscribe(listener: (current: SearchView) => void) {
      listeners.add(listener);
      listener(view());
      return () => { listeners.delete(listener); };
    },
  });
}
