import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import {
  bodyMatch,
  digest,
  fail,
  id,
  list,
  query,
  record,
  route,
  routeMatch,
  scope,
  visible,
  type Broker,
  type Query,
  type Route,
  type Scope,
} from "./model.ts";
export { fingerprint } from "./model.ts";
export type {
  Broker,
  Person,
  Query,
  Route,
  Scope,
  VisibleMail,
} from "./model.ts";

export interface Hit extends Route {
  subject: string;
  preview: string;
  previewTruncated: boolean;
}
export interface Result {
  items: Hit[];
  truncated: boolean;
  cursor: string | null;
}
type Anchor = { sentUtc: string; message: string };
type Position = {
  token: string | null;
  offset: number;
  pageDigest: string | null;
  anchor: Anchor | null;
  ids: Set<string>;
  tokens: Set<string>;
};
type Saved = { binding: string; expires: number; position: Position };
type Options = {
  capacity?: number;
  ttlMs?: number;
  timeoutMs?: number;
  clock?: () => number;
};
type Code =
  | "cancelled"
  | "timed-out"
  | "invalid-cursor"
  | "invalid-query"
  | "unavailable";
class Fault extends Error {
  constructor(code: Code) {
    super(code);
  }
}
const bounds = (n: number, min: number, max: number) => {
  if (!Number.isSafeInteger(n) || n < min || n > max) fail();
  return n;
};
const token = (v: unknown) => (v === null ? null : id(v));
function ordered(a: Anchor, b: Anchor): boolean {
  return (
    a.sentUtc > b.sentUtc || (a.sentUtc === b.sentUtc && a.message < b.message)
  );
}
function initial(): Position {
  return {
    token: null,
    offset: 0,
    pageDigest: null,
    anchor: null,
    ids: new Set(),
    tokens: new Set(),
  };
}
export class MailSearch {
  readonly #broker: Broker;
  readonly #capacity: number;
  readonly #ttl: number;
  readonly #timeout: number;
  readonly #clock: () => number;
  readonly #saved = new Map<string, Saved>();
  #lastTime = 0;
  #scopeKey: string | null = null;
  #generation = Symbol();
  #setScope(key: string | null) {
    if (this.#scopeKey !== key) {
      this.#saved.clear();
      this.#scopeKey = key;
      this.#generation = Symbol();
    }
  }
  #current(): Readonly<Scope> {
    try {
      const current = scope(this.#broker.current());
      this.#setScope(digest(current));
      return current;
    } catch {
      this.#setScope(null);
      return fail();
    }
  }
  constructor(broker: Broker, o: Options = {}) {
    this.#broker = broker;
    this.#capacity = bounds(o.capacity ?? 64, 1, 128);
    this.#ttl = bounds(o.ttlMs ?? 60_000, 1, 60_000);
    this.#timeout = bounds(o.timeoutMs ?? 3000, 1, 10_000);
    this.#clock = o.clock ?? (() => performance.now());
  }
  #now() {
    const t = this.#clock();
    if (!Number.isFinite(t) || t < 0) fail();
    this.#lastTime = Math.max(t, this.#lastTime);
    return this.#lastTime;
  }
  #proof(
    s: Readonly<Scope>,
    asked: ReadonlyArray<Readonly<Route>>,
  ): Set<string> {
    const raw = record(
      this.#broker.authorize(s, Object.freeze(asked.slice())),
      ["scope", "granted"],
    );
    if (digest(scope(raw.scope)) !== digest(s)) fail();
    const expected = new Set(asked.map((r) => digest(r)));
    const granted = new Set<string>();
    for (const r of list(raw.granted, asked.length, route)) {
      const key = digest(r);
      if (!expected.has(key) || granted.has(key)) fail();
      granted.add(key);
    }
    return granted;
  }
  async search(
    input: Query,
    cursor: string | null = null,
    signal?: AbortSignal,
  ): Promise<Result> {
    let q: Query;
    try {
      q = query(input);
    } catch {
      throw new Fault("invalid-query");
    }
    const ctrl = new AbortController();
    const aborted = () => ctrl.abort("cancelled");
    if (signal?.aborted) aborted();
    else signal?.addEventListener("abort", aborted, { once: true });
    const timer = setTimeout(() => ctrl.abort("timed-out"), this.#timeout);
    try {
      const start = this.#now(),
        deadline = start + this.#timeout;
      function interrupted(): never {
        throw new Fault(
          ctrl.signal.reason === "timed-out" ? "timed-out" : "cancelled",
        );
      }
      let generation: symbol | null = null;
      const check = () => {
        if (generation !== null && generation !== this.#generation) fail();
        if (this.#now() >= deadline && !ctrl.signal.aborted)
          ctrl.abort("timed-out");
        if (ctrl.signal.aborted) interrupted();
      };
      const wait = async <T>(make: () => Promise<T>): Promise<T> => {
        check();
        let stop = () => {};
        const gate = new Promise<never>((_, reject) => {
          stop = () =>
            reject(
              new Fault(
                ctrl.signal.reason === "timed-out" ? "timed-out" : "cancelled",
              ),
            );
          ctrl.signal.addEventListener("abort", stop, { once: true });
        });
        try {
          const v = await Promise.race([
            Promise.resolve().then(() => {
              check();
              return make();
            }),
            gate,
          ]);
          check();
          return v;
        } finally {
          ctrl.signal.removeEventListener("abort", stop);
        }
      };
      check();
      const s = this.#current();
      generation = this.#generation;
      if (q.account !== s.account) fail();
      const binding = digest([s, q]);
      for (const [k, v] of this.#saved)
        if (v.expires <= start) this.#saved.delete(k);
      let expires = start + this.#ttl,
        pos = initial();
      if (cursor !== null) {
        if (typeof cursor !== "string" || cursor.length !== 36)
          throw new Fault("invalid-cursor");
        const saved = this.#saved.get(cursor);
        if (!saved || saved.binding !== binding || saved.expires <= start)
          throw new Fault("invalid-cursor");
        this.#saved.delete(cursor);
        expires = saved.expires;
        pos = saved.position;
      }
      const hits: Hit[] = [],
        included: Readonly<Route>[] = [];
      let more = false;
      for (let pages = 0; pages < 4; pages++) {
        check();
        this.#current();
        check();
        const source = record(
          await wait(() => this.#broker.page(s, pos.token, 32, ctrl.signal)),
          ["scope", "token", "next", "routes"],
        );
        if (
          digest(scope(source.scope)) !== digest(s) ||
          token(source.token) !== pos.token
        )
          fail();
        const next = token(source.next),
          routes = list(source.routes, 32, route),
          pageKey = digest([pos.token, next, routes]),
          currentKey = digest(pos.token);
        if (
          pos.tokens.has(currentKey) ||
          (next !== null &&
            (currentKey === digest(next) || pos.tokens.has(digest(next))))
        )
          fail();
        if (
          pos.offset > 0 &&
          (pageKey !== pos.pageDigest || pos.offset >= routes.length)
        )
          fail();
        const once = new Set<string>();
        for (let i = 0; i < routes.length; i++) {
          const r = routes[i];
          if (once.has(r.message) || (i > 0 && !ordered(routes[i - 1], r)))
            fail();
          once.add(r.message);
          if (i >= pos.offset && pos.ids.has(digest(r.message))) fail();
        }
        if (
          pos.anchor &&
          routes[pos.offset] &&
          !ordered(pos.anchor, routes[pos.offset])
        )
          fail();
        let i = pos.offset;
        for (; i < routes.length; ) {
          check();
          const r = routes[i++];
          pos.ids.add(digest(r.message));
          pos.anchor = { sentUtc: r.sentUtc, message: r.message };
          const permitted = this.#proof(s, [r]).size === 1;
          check();
          if (permitted && routeMatch(q, r)) {
            const body = await wait(() => this.#broker.read(s, r, ctrl.signal));
            if (this.#proof(s, [r]).size !== 1) fail();
            check();
            const m = visible(body);
            if (digest(m) !== r.fingerprint) fail();
            if (bodyMatch(q, m)) {
              included.push(r);
              hits.push({
                ...r,
                subject: m.subject,
                preview: m.preview,
                previewTruncated: m.previewTruncated,
              });
            }
          }
          if (hits.length === q.limit || pos.ids.size >= 1024) break;
        }
        if (i < routes.length) {
          pos.offset = i;
          pos.pageDigest = pageKey;
          more = true;
          break;
        }
        pos.tokens.add(currentKey);
        pos.token = next;
        pos.offset = 0;
        pos.pageDigest = null;
        more = next !== null;
        if (
          !more ||
          hits.length === q.limit ||
          pos.ids.size >= 1024 ||
          pos.tokens.size >= 32
        )
          break;
      }
      check();
      if (cursor !== null && this.#now() >= expires)
        throw new Fault("invalid-cursor");
      if (this.#proof(s, included).size !== included.length) fail();
      check();
      if (cursor !== null && this.#now() >= expires)
        throw new Fault("invalid-cursor");
      let handle: string | null = null;
      if (
        more &&
        this.#now() < expires &&
        this.#saved.size < this.#capacity &&
        pos.ids.size < 1024 &&
        pos.tokens.size < 32
      ) {
        handle = randomUUID();
        this.#saved.set(handle, { binding, expires, position: pos });
      }
      return { items: hits, truncated: more, cursor: handle };
    } catch (e) {
      if (e instanceof Fault) throw e;
      throw new Fault("unavailable");
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", aborted);
    }
  }
}
