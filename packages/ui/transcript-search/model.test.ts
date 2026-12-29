import test from "node:test";
import assert from "node:assert/strict";
import { createTranscriptSearch, LIMITS } from "./model.ts";
import type { ThreadScope, TranscriptMessage } from "./model.ts";

const room: ThreadScope = { viewer: "viewer", workspace: "workspace", thread: "room", authorizationRevision: "1" };
const second = { ...room, thread: "second" };
const third = { ...room, workspace: "other-workspace" };
const entry = (id: string, text: string): TranscriptMessage => ({ id, text });
const page = (scope: ThreadScope, older: string | null, ...messages: TranscriptMessage[]) => ({ scope, older, messages });

function deferred<T>() {
  let finish: (value: T) => void = () => { throw new Error("Uninitialized fixture."); };
  const promise = new Promise<T>(resolve => { finish = resolve; });
  return { promise, finish };
}

test("find literal NFC case-insensitive ranges in the original UTF-16 text", async () => {
  const text = "🔎 Café and CAFÉ. <literal>.*</literal>";
  const search = createTranscriptSearch(async scope => page(scope, null, entry("m", text)));
  await search.connect(room);
  search.setQuery("café");
  assert.deepEqual(search.view().matches.map(x => text.slice(x.start, x.end)), ["Café", "CAFÉ"]);
  assert.equal(search.view().completeHistory, true);
  search.setQuery(".*");
  assert.deepEqual(search.view().matches.map(x => text.slice(x.start, x.end)), [".*"]);
  search.setQuery("not present");
  assert.equal(search.view().selectedIndex, -1);
  assert.deepEqual(search.view().matches, []);
});

test("cycle next and previous among exact stable message ranges", async () => {
  const search = createTranscriptSearch(async scope => page(scope, null, entry("a", "test test"), entry("b", "test")));
  await search.connect(room);
  assert.equal(search.setQuery("test"), true);
  assert.deepEqual(search.view().matches, [
    { messageId: "a", start: 0, end: 4 },
    { messageId: "a", start: 5, end: 9 },
    { messageId: "b", start: 0, end: 4 },
  ]);
  assert.equal(search.view().selectedIndex, 0);
  assert.equal(search.move(-1)?.messageId, "b");
  assert.equal(search.move(1)?.messageId, "a");
  assert.equal(search.move(1)?.start, 5);
  assert.equal(search.setQuery(""), true);
  assert.equal(search.move(1), null);
});

test("request only scoped older history, not queries, and preserve the selected hit", async () => {
  const requests: Array<[ThreadScope, string | null, boolean]> = [];
  const text = "new hello";
  const search = createTranscriptSearch(async (scope, older, signal) => {
    requests.push([scope, older, signal.aborted]);
    return older === null ? page(scope, "archive", entry("latest", text)) :
      page(scope, null, entry("oldest", "hello first"), entry("latest", text));
  });
  await search.connect(room);
  search.setQuery("hello");
  assert.equal(search.view().completeHistory, false);
  assert.equal(search.view().selectedIndex, 0);
  await search.loadOlder();
  assert.deepEqual(search.view().messages.map(x => x.id), ["oldest", "latest"]);
  assert.equal(search.view().completeHistory, true);
  assert.equal(search.view().selectedIndex, 1);
  assert.equal(search.view().matches[1].messageId, "latest");
  assert.deepEqual(requests, [[room, null, false], [room, "archive", false]]);
});

test("drop late unauthorized data when the loader ignores switching cancellation", async () => {
  const late = deferred<unknown>();
  const requested = new Map<string, AbortSignal>();
  const search = createTranscriptSearch((scope, _, signal) => {
    requested.set(scope.thread, signal);
    return scope.thread === room.thread ? late.promise : Promise.resolve(page(scope, null, entry("other", "authorized current")));
  });
  const first = search.connect(room);
  search.setQuery("stale");
  const current = search.connect(second);
  assert.equal(requested.get(room.thread)?.aborted, true);
  await current;
  late.finish(page(room, null, entry("stale", "stale old content")));
  await first;
  assert.deepEqual(search.view().messages.map(x => x.id), ["other"]);
  assert.equal(search.view().query, "");
  assert.equal(search.view().scope?.thread, "second");
});

test("disconnect clears loaded results and drops late pages, then reconnect refreshes", async () => {
  const late = deferred<unknown>();
  let seenSignal: AbortSignal | undefined;
  let first = true;
  const search = createTranscriptSearch((scope, _, signal) => {
    seenSignal = signal;
    if (!first) return Promise.resolve(page(scope, null, entry("new", "Fresh authorized response.")));
    first = false;
    return late.promise;
  });
  const pending = search.connect(room);
  search.setQuery("fresh");
  search.disconnect();
  assert.equal(seenSignal?.aborted, true);
  assert.equal(search.view().status, "offline");
  assert.deepEqual(search.view().messages, []);
  assert.deepEqual(search.view().matches, []);
  assert.equal(search.view().query, "fresh");
  late.finish(page(room, null, entry("old", "Fresh but stale.")));
  await pending;
  assert.deepEqual(search.view().messages, []);
  await search.connect(room);
  assert.equal(search.view().matches[0].messageId, "new");
});

test("preserve per-room queries only while viewer/workspace/revision is unchanged", async () => {
  const search = createTranscriptSearch(async scope => page(scope, null));
  await search.connect(room);
  search.setQuery("one");
  await search.connect(second);
  assert.equal(search.view().query, "");
  search.setQuery("two");
  await search.connect(room);
  assert.equal(search.view().query, "one");
  await search.connect(second);
  assert.equal(search.view().query, "two");
  await search.connect(third);
  assert.equal(search.view().query, "");
  await search.connect(room);
  assert.equal(search.view().query, "");
  search.setQuery("old viewer");
  await search.connect({ ...room, viewer: "another" });
  assert.equal(search.view().query, "");
  search.setQuery("old revision");
  await search.connect({ ...room, viewer: "another", authorizationRevision: "2" });
  assert.equal(search.view().query, "");
});

test("reject wrong-scope pages, generic failure details, and stale duplicate IDs", async () => {
  let phase = 0;
  const search = createTranscriptSearch(async (scope, older) => {
    phase++;
    if (phase === 1) return page({ ...scope, viewer: "wrong" }, null, entry("out", "private synthetic"));
    if (phase === 2) return page(scope, "older", entry("stable", "stable"));
    assert.equal(older, "older");
    return page(scope, null, entry("stable", "conflicting"));
  });
  await search.connect(room);
  assert.equal(search.view().status, "error");
  assert.deepEqual(search.view().messages, []);
  await search.loadOlder();
  assert.equal(search.view().status, "ready");
  await search.loadOlder();
  assert.equal(search.view().status, "error");
  assert.deepEqual(search.view().messages, [entry("stable", "stable")]);
  assert.equal(search.view().completeHistory, false);
});

test("reject cursor cycles before applying the offending page", async () => {
  const search = createTranscriptSearch(async (scope, cursor) => cursor === null ?
    page(scope, "a", entry("new", "one")) : cursor === "a" ?
      page(scope, "b", entry("old", "two")) : page(scope, "a", entry("rejected", "three")));
  await search.connect(room);
  await search.loadOlder();
  await search.loadOlder();
  assert.equal(search.view().status, "error");
  assert.deepEqual(search.view().messages.map(x => x.id), ["old", "new"]);
});

test("bound pages, bytes, matches and cached queries without reporting a complete search", async () => {
  const repetitive = "x".repeat(LIMITS.charactersPerMessage);
  let request = 0;
  const search = createTranscriptSearch(async scope => {
    request++;
    const batch = Array.from({ length: 8 }, (_, i) => entry(`id-${request}-${i}`, repetitive));
    return page(scope, `cursor-${request}`, ...batch);
  });
  await search.connect(room);
  assert.equal(search.setQuery("x"), true);
  assert.equal(search.view().cappedMatches, true);
  assert.equal(search.view().matches.length, LIMITS.matches);
  assert.equal(search.view().completeHistory, false);
  for (let i = 0; i < 4; i++) await search.loadOlder();
  assert.equal(search.view().status, "limited");
  assert.equal(search.view().canLoadOlder, false);
  assert.equal(search.view().messages.length, 32);
  assert.equal(search.setQuery("q".repeat(LIMITS.maxQuery + 1)), false);
  assert.equal(search.view().query, "x");
  const empty = createTranscriptSearch(async (scope, older) => page(scope, older === null ? "1" : String(Number(older) + 1)));
  await empty.connect(room);
  for (let i = 1; i < LIMITS.pages; i++) await empty.loadOlder();
  assert.equal(empty.view().status, "limited");
  for (let i = 0; i < LIMITS.retainedQueries; i++) {
    await empty.connect({ ...room, thread: String(i) });
    empty.setQuery(String(i));
  }
  await empty.connect({ ...room, thread: "new thread" });
  empty.setQuery("new query");
  await empty.connect({ ...room, thread: "0" });
  assert.equal(empty.view().query, "");
});

test("refuse oversized, invalid and ambiguous history inputs without mutating the visible view", async () => {
  let loads = 0;
  const search = createTranscriptSearch(async scope => {
    loads++;
    return page(scope, null, ...Array.from({ length: LIMITS.messagesPerPage + 1 }, () => entry("m", "x")));
  });
  await search.connect({ thread: "room" });
  assert.equal(loads, 0);
  await search.connect(room);
  assert.equal(loads, 1);
  assert.equal(search.view().status, "error");
  assert.deepEqual(search.view().messages, []);
  assert.equal(search.view().completeHistory, false);
});

test("one lazy load is in flight; a new query can search the accepted page safely", async () => {
  const pending = deferred<unknown>();
  let loads = 0;
  const search = createTranscriptSearch((scope, older) => {
    loads++;
    return older === null ? Promise.resolve(page(scope, "archive", entry("new", "draft"))) : pending.promise;
  });
  await search.connect(room);
  const first = search.loadOlder();
  await search.loadOlder();
  assert.equal(loads, 2);
  search.setQuery("draft");
  assert.equal(search.view().matches[0].messageId, "new");
  pending.finish(page(room, null, entry("old", "draft earlier")));
  await first;
  assert.equal(search.view().matches.length, 2);
  assert.equal(search.view().matches[search.view().selectedIndex].messageId, "new");
});

test("subscriber can disconnect before a request starts", async () => {
  let calls = 0;
  const search = createTranscriptSearch(async scope => { calls++; return page(scope, null); });
  const stop = search.subscribe(view => { if (view.status === "loading") search.disconnect(); });
  await search.connect(room);
  stop();
  assert.equal(calls, 0);
  assert.equal(search.view().status, "offline");
});

test("Greek sigma variants share literal case-insensitive matches and original UTF-16 ranges", async () => {
  const text = "🔎 ΟΣ / ος / οσ. Σ, σ, ς. CAFÉ Café .*";
  const search = createTranscriptSearch(async scope => page(scope, null, entry("greek", text)));
  await search.connect(room);
  const range = (word: string) => ({ messageId:"greek", start:text.indexOf(word), end:text.indexOf(word)+word.length });
  const expectedWords = ["ΟΣ", "ος", "οσ"].map(range);
  const expectedSigma = [...text.matchAll(/[Σσς]/gu)].map(m => ({messageId:"greek",start:m.index!,end:m.index!+m[0].length}));
  const observations = ["ΟΣ", "ος", "οσ", "Σ", "σ", "ς"].map(query => {
    assert.equal(search.setQuery(query), true);assert.equal(search.view().query, query);
    return search.view().matches;
  });
  assert.deepEqual(observations, [expectedWords,expectedWords,expectedWords,expectedSigma,expectedSigma,expectedSigma]);
  assert.equal(search.view().completeHistory,true);
  search.setQuery("ΣΣ");assert.deepEqual(search.view().matches,[]);
  search.setQuery("café");assert.deepEqual(search.view().matches.map(m=>text.slice(m.start,m.end)),["CAFÉ","Café"]);
  search.setQuery(".*");assert.deepEqual(search.view().matches,[range(".*")]);
});

test("older Greek case matches preserve selected exact source range and history completeness", async () => {
  const newer="🔎 οσ / ΟΣ", olderText="📜 ος";
  const requests:Array<[ThreadScope,string|null]>=[];
  const search=createTranscriptSearch(async (scope,cursor)=>{
    requests.push([scope,cursor]);return cursor===null?page(scope,"older",entry("new",newer)):page(scope,null,entry("old",olderText));
  });
  await search.connect(room);search.setQuery("ΟΣ");
  assert.equal(search.view().completeHistory,false);
  const selected=search.move(1);assert.deepEqual(selected,{messageId:"new",start:newer.indexOf("ΟΣ"),end:newer.indexOf("ΟΣ")+2});
  await search.loadOlder();
  assert.deepEqual(search.view().matches,[{messageId:"old",start:olderText.indexOf("ος"),end:olderText.indexOf("ος")+2},{messageId:"new",start:newer.indexOf("οσ"),end:newer.indexOf("οσ")+2},selected]);
  assert.equal(search.view().selectedIndex,2);assert.equal(search.view().completeHistory,true);
  assert.deepEqual(search.view().matches[search.view().selectedIndex],selected);
  assert.deepEqual(requests,[[room,null],[room,"older"]]);
  await search.connect(third);assert.equal(search.view().query,"");assert.deepEqual(search.view().matches,[]);
});
