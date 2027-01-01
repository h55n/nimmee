import assert from "node:assert/strict";
import { test } from "node:test";
import {
  MailSearch,
  fingerprint,
  type Broker,
  type Scope,
  type Route,
  type VisibleMail,
  type Query,
} from "./index.ts";

const origin: Scope = {
  workspace: "w",
  host: "h",
  installation: "i",
  actor: "a",
  provider: "p",
  account: "box",
  accountRevision: "1",
  authorityRevision: "2",
  visibilityRevision: "3",
  snapshotRevision: "s",
};
const query: Query = { account: "box", limit: 20 };
const mk = (n: number) => {
  const body: VisibleMail = {
    subject: "Invoice " + n,
    preview: "A नमस्ते note",
    previewTruncated: n % 2 === 0,
    from: { address: "a@example.test", name: "Asha" },
    to: [{ address: "b@example.test", name: "B" }],
    cc: [],
  };
  const route: Route = {
    folder: n % 2 ? "work" : "home",
    thread: "t" + n,
    message: "m" + String(n).padStart(4, "0"),
    revision: "r1",
    sentUtc: new Date(Date.UTC(2026, 8, 1) - n * 1000).toISOString(),
    fingerprint: fingerprint(body),
  };
  return { body, route };
};
function fixture(n: number, pageSize = 32) {
  const rows = Array.from({ length: n }, (_, i) => mk(i)),
    denied = new Set<string>(),
    reads: string[] = [],
    pages: (string | null)[] = [];
  let current: Scope | null = { ...origin };
  const broker: Broker = {
    current: () => current,
    authorize: (scope, routes) => ({
      scope: current,
      granted: routes.filter((r) => !denied.has(r.message)),
    }),
    async page(scope, token, limit, signal) {
      pages.push(token);
      assert.equal(limit, 32);
      assert.ok(signal instanceof AbortSignal);
      const start = token === null ? 0 : Number(token.slice(1));
      return {
        scope,
        token,
        next: start + pageSize < n ? "p" + (start + pageSize) : null,
        routes: rows.slice(start, start + pageSize).map((r) => r.route),
      };
    },
    async read(scope, route) {
      reads.push(route.message);
      return rows.find((r) => r.route.message === route.message)!.body;
    },
  };
  return {
    broker,
    rows,
    denied,
    reads,
    pages,
    setScope: (s: Scope | null) => {
      current = s;
    },
  };
}
const err = (code: string) => (e: unknown) =>
  e instanceof Error && e.message === code;
test("literal filters, original route, Unicode, half-open UTC and explicit partial preview", async () => {
  const f = fixture(9, 3),
    svc = new MailSearch(f.broker);
  const r = await svc.search({
    ...query,
    folder: "home",
    person: { kind: "address", value: "A@EXAMPLE.TEST" },
    fromUtc: f.rows[4].route.sentUtc,
    untilUtc: f.rows[0].route.sentUtc,
    text: "नमस्ते",
  });
  assert.deepEqual(
    r.items.map((x) => x.message),
    ["m0002", "m0004"],
  );
  assert.equal(r.items[0].thread, "t2");
  assert.equal(r.items[0].previewTruncated, true);
  assert.equal(r.truncated, false);
  assert.equal(r.cursor, null);
  assert.equal(
    (await svc.search({ ...query, person: { kind: "name", value: "asha" } }))
      .items.length,
    0,
  );
  assert.equal((await svc.search({ ...query, text: ".*" })).items.length, 0);
  assert.equal(
    (await svc.search({ ...query, text: "INVOICE" })).items.length,
    0,
  );
});
test("no source dispatch for wrong account, malformed filter and invalid bounds", async () => {
  const f = fixture(1),
    s = new MailSearch(f.broker);
  for (const bad of [
    { ...query, account: "wrong" },
    { ...query, limit: 51 },
    { ...query, fromUtc: "2026-02-30" },
    {
      ...query,
      fromUtc: "2026-09-01T00:00:00.000Z",
      untilUtc: "2026-09-01T00:00:00.000Z",
    },
    { ...query, text: "x".repeat(1025) },
    { ...query, bcc: "hidden" },
  ]) {
    await assert.rejects(s.search(bad));
  }
  assert.equal(f.pages.length, 0);
});
test("invisible metadata is never read and not counted or returned", async () => {
  const f = fixture(4);
  f.denied.add("m0001");
  f.denied.add("m0003");
  const r = await new MailSearch(f.broker).search(query);
  assert.deepEqual(f.reads, ["m0000", "m0002"]);
  assert.deepEqual(Object.keys(r).sort(), ["cursor", "items", "truncated"]);
  assert.deepEqual(
    r.items.map((i) => i.message),
    f.reads,
  );
});
test("final authority rechecks atomically reject stale partial results", async () => {
  const f = fixture(3);
  const read = f.broker.read;
  f.broker.read = async (...args) => {
    const b = await read(...args);
    if (args[1].message === "m0002") f.denied.add("m0000");
    return b;
  };
  await assert.rejects(
    new MailSearch(f.broker).search(query),
    err("unavailable"),
  );
});
test("scope and route revisions, content fingerprint, missing proof suppress results", async () => {
  const f = fixture(1);
  const a = f.broker.authorize;
  f.broker.authorize = (s, rs) => ({
    ...a(s, rs),
    scope: { ...s, authorityRevision: "99" },
  });
  await assert.rejects(
    new MailSearch(f.broker).search(query),
    err("unavailable"),
  );
  assert.equal(f.reads.length, 0);
  const h = fixture(1);
  h.broker.authorize = (s, rs) => ({
    scope: s,
    granted: rs.map((r) => ({ ...r, revision: "old" })),
  });
  await assert.rejects(
    new MailSearch(h.broker).search(query),
    err("unavailable"),
  );
  assert.equal(h.reads.length, 0);
  const g = fixture(1);
  g.rows[0].body.subject = "changed";
  await assert.rejects(
    new MailSearch(g.broker).search(query),
    err("unavailable"),
  );
});
test("cursor resumes midway without duplicates, binds full query and scope and is single-use", async () => {
  const f = fixture(7, 4),
    s = new MailSearch(f.broker),
    q = { ...query, limit: 2 };
  const first = await s.search(q);
  assert.ok(first.cursor);
  assert.equal(first.truncated, true);
  await assert.rejects(
    s.search({ ...q, limit: 1 }, first.cursor),
    err("invalid-cursor"),
  );
  f.setScope({ ...origin, scopeNotAGrant: "x" } as Scope);
  await assert.rejects(s.search(q, first.cursor));
  f.setScope(origin);
  await assert.rejects(s.search(q, first.cursor), err("invalid-cursor"));
  const fresh = await s.search(q);
  assert.ok(fresh.cursor);
  const second = await s.search(q, fresh.cursor);
  assert.deepEqual(
    second.items.map((x) => x.message),
    ["m0002", "m0003"],
  );
  await assert.rejects(s.search(q, first.cursor), err("invalid-cursor"));
  const third = await s.search(q, second.cursor!);
  const last = await s.search(q, third.cursor!);
  assert.deepEqual(
    [...first.items, ...second.items, ...third.items, ...last.items].map(
      (x) => x.message,
    ),
    f.rows.map((x) => x.route.message),
  );
  assert.equal(last.truncated, false);
});
test("midpage descriptor drift, unstable order, duplicate identity and cyclic source rejected", async () => {
  const f = fixture(4),
    s = new MailSearch(f.broker),
    q = { ...query, limit: 1 };
  const r = await s.search(q);
  f.rows[2].route.revision = "r2";
  await assert.rejects(s.search(q, r.cursor!), err("unavailable"));
  for (const cause of ["out-of-order", "duplicate", "echo", "cycle"]) {
    const g = fixture(4, 2);
    if (cause === "out-of-order") g.rows.reverse();
    if (cause === "duplicate")
      g.rows[2].route.message = g.rows[0].route.message;
    const orig = g.broker.page;
    g.broker.page = async (...args) => {
      const p = await orig(...args);
      return cause === "echo"
        ? { ...p, token: "wrong" }
        : cause === "cycle" && args[1] !== null
          ? { ...p, next: args[1] }
          : p;
    };
    await assert.rejects(
      new MailSearch(g.broker).search(query),
      err("unavailable"),
    );
  }
});
test("bounded scan returns no hidden count; continuation can finish remaining source", async () => {
  const f = fixture(130),
    s = new MailSearch(f.broker);
  f.rows.slice(0, 128).forEach((x) => f.denied.add(x.route.message));
  const r = await s.search(query);
  assert.equal(f.pages.length, 4);
  assert.equal(f.reads.length, 0);
  assert.deepEqual(r.items, []);
  assert.ok(r.cursor);
  assert.equal(r.truncated, true);
  const last = await s.search(query, r.cursor);
  assert.deepEqual(
    last.items.map((x) => x.message),
    ["m0128", "m0129"],
  );
  assert.equal(last.truncated, false);
});
test("bounded cursor store, expiry, restart, scope rotation and no extension of lifetime", async () => {
  const f = fixture(10);
  let now = 0;
  const cfg = { clock: () => now, ttlMs: 10, capacity: 1 },
    s = new MailSearch(f.broker, cfg),
    q = { ...query, limit: 1 };
  const first = await s.search(q);
  const overflow = await s.search(q);
  assert.equal(overflow.truncated, true);
  assert.equal(overflow.cursor, null);
  await assert.rejects(
    new MailSearch(f.broker, cfg).search(q, first.cursor!),
    err("invalid-cursor"),
  );
  f.setScope({ ...origin, snapshotRevision: "next" });
  await assert.rejects(s.search(q, first.cursor!), err("invalid-cursor"));
  f.setScope(origin);
  await assert.rejects(s.search(q, first.cursor!), err("invalid-cursor"));
  const fresh = await s.search(q);
  assert.ok(fresh.cursor);
  now = 8;
  const second = await s.search(q, fresh.cursor);
  now = 10;
  await assert.rejects(s.search(q, second.cursor!), err("invalid-cursor"));
});
test("sparse arrays, accessors and undeclared recipients rejected without invoking getters", async () => {
  let ran = 0;
  const f = fixture(1);
  f.rows[0].body.to = new Array(1);
  await assert.rejects(
    new MailSearch(f.broker).search(query),
    err("unavailable"),
  );
  const g = fixture(1);
  Object.defineProperty(g.rows[0].body, "subject", {
    get() {
      ran++;
      return "wrong";
    },
  });
  await assert.rejects(
    new MailSearch(g.broker).search(query),
    err("unavailable"),
  );
  assert.equal(ran, 0);
  const h = fixture(1);
  Object.assign(h.rows[0].body, {
    bcc: [{ address: "private@example.test", name: "Private" }],
  });
  await assert.rejects(
    new MailSearch(h.broker).search(query),
    err("unavailable"),
  );
});
for (const outcome of ["cancelled", "timed-out"] as const) {
  test(`${outcome} search discards a late broker page without retry`, async () => {
    const f = fixture(1);
    const controller = new AbortController();
    let calls = 0;
    let seen: AbortSignal | undefined;
    let release = () => {};
    const hold = new Promise<void>((resolve) => { release = resolve; });
    const original = f.broker.page;
    f.broker.page = async (...args) => {
      calls++;
      seen = args[3];
      if (outcome === "cancelled") controller.abort();
      await hold;
      return original(...args);
    };
    const search = new MailSearch(f.broker, { timeoutMs: 50, clock: () => 0 });
    try {
      await assert.rejects(search.search(query, null, controller.signal), err(outcome));
      assert.ok(seen?.aborted);
      assert.equal(f.pages.length, 0);
    } finally {
      release();
    }
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.deepEqual(f.pages, [null]);
    assert.equal(calls, 1);
    assert.equal(f.reads.length, 0);
  });
}
test("source exceptions do not expose error contents", async () => {
  const f = fixture(1);
  f.broker.page = async () => {
    throw new Error("synthetic private detail");
  };
  await assert.rejects(
    new MailSearch(f.broker).search(query),
    err("unavailable"),
  );
});
test("a resumed cursor which expires inside final authorization exposes no preview", async () => {
  const f = fixture(4);
  let now = 0;
  const svc = new MailSearch(f.broker, { ttlMs: 10, clock: () => now });
  const q = { ...query, limit: 1 };
  const first = await svc.search(q);
  assert.ok(first.cursor);
  now = 9;
  const authorize = f.broker.authorize;
  let calls = 0;
  f.broker.authorize = (...args) => {
    if (++calls === 3) now = 10;
    return authorize(...args);
  };
  await assert.rejects(svc.search(q, first.cursor), err("invalid-cursor"));
});
test("oversize pages and normalized values fail without returning partial rows", async () => {
  const f = fixture(33, 33);
  await assert.rejects(
    new MailSearch(f.broker).search(query),
    err("unavailable"),
  );
  assert.equal(f.reads.length, 0);
  const h = fixture(1);
  h.rows[0].body.preview = "x".repeat(4097);
  await assert.rejects(
    new MailSearch(h.broker).search(query),
    err("unavailable"),
  );
  const broken = fixture(1);
  broken.rows[0].body.subject = "bad\uD800";
  await assert.rejects(
    new MailSearch(broken.broker).search(query),
    err("unavailable"),
  );
});
test("only one concurrent continuation takes a handle, and equal-time rows use binary message IDs", async () => {
  const f = fixture(3);
  f.rows.forEach((row) => {
    row.route.sentUtc = f.rows[0].route.sentUtc;
  });
  const s = new MailSearch(f.broker),
    q = { ...query, limit: 1 };
  const first = await s.search(q);
  assert.ok(first.cursor);
  const result = await Promise.allSettled([
    s.search(q, first.cursor),
    s.search(q, first.cursor),
  ]);
  assert.equal(result.filter((r) => r.status === "fulfilled").length, 1);
  const denied = result.find((r) => r.status === "rejected");
  assert.ok(
    denied?.status === "rejected" && err("invalid-cursor")(denied.reason),
  );
  const success = result.find((r) => r.status === "fulfilled");
  assert.equal(success?.value.items[0].message, "m0001");
});
test("addresses use normalized ASCII mailbox tokens, not display lists or bracket paths", async () => {
  const f = fixture(2),
    s = new MailSearch(f.broker);
  for (const a of [
    "x<foo>@test",
    "a@example.test,b@example.test",
    "a@x..test",
    "a..b@example.test",
  ]) {
    await assert.rejects(
      s.search({ ...query, person: { kind: "address", value: a } }),
      err("invalid-query"),
    );
  }
  assert.equal(f.pages.length, 0);
});
test("observing a different or invalid context invalidates prior handles even after the old values return", async () => {
  for (const cut of [
    null,
    { ...origin, actor: "other" },
    { ...origin, snapshotRevision: "next" },
    { ...origin, scopeNotAGrant: "x" } as Scope,
  ]) {
    const f = fixture(4),
      s = new MailSearch(f.broker),
      q = { ...query, limit: 1 };
    const a = await s.search(q);
    assert.ok(a.cursor);
    f.setScope(cut);
    await assert.rejects(s.search(q, a.cursor));
    f.setScope(origin);
    await assert.rejects(s.search(q, a.cursor), err("invalid-cursor"));
  }
});
test("empty pages with continually new tokens cannot extend a chain beyond 32 pages", async () => {
  const f = fixture(0);
  let pageCount = 0;
  f.broker.page = async (scope, token) => ({
    scope,
    token,
    next: "next" + ++pageCount,
    routes: [],
  });
  const s = new MailSearch(f.broker);
  let cursor: string | null = null;
  for (let i = 0; i < 8; i++) {
    const batch: Awaited<ReturnType<MailSearch["search"]>> = await s.search(
      query,
      cursor,
    );
    assert.equal(pageCount, 4 * (i + 1));
    assert.deepEqual(batch.items, []);
    assert.equal(batch.truncated, true);
    if (i < 7) assert.ok(batch.cursor);
    else assert.equal(batch.cursor, null);
    cursor = batch.cursor;
  }
});
test("scope disagreement in another search retires old saved handles, even if current scope remains A", async () => {
  for (const source of ["authorize", "page"] as const) {
    for (const badScope of [{ ...origin, actor: "other" }, null]) {
      const f = fixture(4), svc = new MailSearch(f.broker), q = { ...query, limit: 1 };
      const first = await svc.search(q);
      assert.ok(first.cursor);
      const authorize = f.broker.authorize, page = f.broker.page;
      if (source === "authorize") f.broker.authorize = (...args) => ({ ...authorize(...args), scope: badScope });
      else f.broker.page = async (...args) => ({ ...await page(...args), scope: badScope as Scope });
      await assert.rejects(svc.search(q), err("unavailable"));
      f.broker.authorize = authorize; f.broker.page = page;
      const count = f.pages.length;
      await assert.rejects(svc.search(q, first.cursor), err("invalid-cursor"));
      assert.equal(f.pages.length, count);
      const fresh = await svc.search(q);
      assert.ok(fresh.cursor);
      assert.equal((await svc.search(q, fresh.cursor)).items[0].message, "m0001");
    }
  }
});
test("resumed page expires before any new authorization or read dispatch", async () => {
  const f = fixture(4); let now = 0;
  const svc = new MailSearch(f.broker, { ttlMs: 10, clock: () => now });
  const q = { ...query, limit: 1 }, first = await svc.search(q);
  assert.ok(first.cursor);
  const count = f.reads.length, page = f.broker.page;
  let proofs = 0; const authorize = f.broker.authorize;
  f.broker.authorize = (...args) => { proofs++; return authorize(...args); };
  f.broker.page = async (...args) => { const p = await page(...args); now = 10; return p; };
  now = 9;
  await assert.rejects(svc.search(q, first.cursor), err("invalid-cursor"));
  assert.equal(f.reads.length, count);
  assert.equal(proofs, 0);
});
test("observed invalid response retires saved handles and in-flight generation without adopting the response scope", async () => {
  for (const source of ["authorize", "page"] as const) {
    const f = fixture(4), svc = new MailSearch(f.broker), q = { ...query, limit: 1 };
    const saved = await svc.search(q), active = await svc.search(q);
    assert.ok(saved.cursor && active.cursor);
    const page = f.broker.page, authorize = f.broker.authorize;
    let release!: () => void, entered!: () => void;
    const waiting = new Promise<void>(r => { entered = r; });
    f.broker.page = async (...args) => {
      const p = await page(...args);
      entered();
      await new Promise<void>(r => { release = r; });
      return p;
    };
    const running = svc.search(q, active.cursor);
    await waiting;
    f.broker.page = page;
    if (source === "authorize") f.broker.authorize = (...args) => ({ ...authorize(...args), scope: { ...origin, actor: "foreign" } });
    else f.broker.page = async (...args) => ({ ...await page(...args), scope: { ...origin, actor: "foreign" } });
    await assert.rejects(svc.search(q), err("unavailable"));
    f.broker.authorize = authorize; f.broker.page = page;
    const count = f.reads.length;
    release();
    await assert.rejects(running, err("unavailable"));
    assert.equal(f.reads.length, count);
    await assert.rejects(svc.search(q, saved.cursor), err("invalid-cursor"));
    assert.ok((await svc.search(q)).cursor);
  }
});
test("fresh current is observed after page await and after synchronous proof, before read", async () => {
  for (const source of ["current-page", "current-proof"] as const) {
    const f = fixture(4), svc = new MailSearch(f.broker), q = { ...query, limit: 1 };
    const first = await svc.search(q); assert.ok(first.cursor);
    const page = f.broker.page, authorize = f.broker.authorize;
    if (source === "current-page") f.broker.page = async (...args) => { const p = await page(...args); f.setScope({...origin, actor:"foreign"}); return p; };
    else f.broker.authorize = (...args) => {const p = authorize(...args); f.setScope(null); return p;};
    const count = f.reads.length;
    await assert.rejects(svc.search(q), err("unavailable"));
    assert.equal(f.reads.length, count);
    f.setScope(origin); f.broker.page = page; f.broker.authorize = authorize;
    await assert.rejects(svc.search(q, first.cursor), err("invalid-cursor"));
  }
});
test("resumed-page expiry preserves cancellation and deadline precedence with no body read", async () => {
  for (const abort of [true, false]) {
    const f = fixture(4); let now = 0;
    const svc = new MailSearch(f.broker, { ttlMs: 10, timeoutMs: abort ? 100 : 10, clock: () => now });
    const q = { ...query, limit: 1 }, first = await svc.search(q);
    assert.ok(first.cursor);
    const controller = new AbortController(), page = f.broker.page, count = f.reads.length;
    f.broker.page = async (...args) => {
      const p = await page(...args);
      now = abort ? 10 : 19;
      if (abort) controller.abort();
      return p;
    };
    now = 9;
    await assert.rejects(svc.search(q, first.cursor, controller.signal), err(abort ? "cancelled" : "timed-out"));
    assert.equal(f.reads.length, count);
  }
});
test("malformed old page cannot retire a newer generation started between nested await continuations", async () => {
  const f = fixture(4), svc = new MailSearch(f.broker), q = { ...query, limit: 1 };
  const current = f.broker.current, page = f.broker.page;
  let oldReturned = false, scheduled = false;
  let newer: ReturnType<typeof svc.search> | undefined;
  f.broker.page = async (...args) => {
    const p = await page(...args);
    if (args[0].actor === origin.actor) {
      oldReturned = true;
      return { ...p, scope: { ...origin, actor: "malformed-old-echo" } };
    }
    return p;
  };
  f.broker.current = () => {
    const value = current();
    if (oldReturned && !scheduled) {
      scheduled = true;
      queueMicrotask(() => {
        f.setScope({ ...origin, actor: "new-actor" });
        newer = svc.search(q);
        void newer.catch(() => {});
      });
    }
    return value;
  };
  await assert.rejects(svc.search(q), err("unavailable"));
  assert.ok(newer);
  const result = await newer;
  assert.equal(result.items[0].message, "m0000");
  assert.ok(result.cursor);
  assert.equal((await svc.search(q, result.cursor)).items[0].message, "m0001");
});
test("synchronous trusted authorization reentry cannot let stale failure retire newer generation", async () => {
  const f = fixture(4), svc = new MailSearch(f.broker), q = { ...query, limit: 1 };
  const authorize = f.broker.authorize;
  let newer: ReturnType<typeof svc.search> | undefined;
  f.broker.authorize = (s, rs) => {
    if (!newer && s.actor === origin.actor) {
      f.setScope({...origin, actor:"new-actor"});
      newer = svc.search(q);
      void newer.catch(() => {});
      return { scope: null, granted: [] };
    }
    return authorize(s, rs);
  };
  await assert.rejects(svc.search(q), err("unavailable"));
  assert.ok(newer);
  const result = await newer;
  assert.ok(result.cursor);
  assert.equal((await svc.search(q, result.cursor)).items[0].message, "m0001");
});
