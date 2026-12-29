import { createTranscriptSearch } from "./model.ts";
import type { Match, SearchView, ThreadScope } from "./model.ts";
import { mountTranscriptSearch, renderHighlights } from "./view.ts";

const byId = (id: string) => {
  const node = document.getElementById(id);
  if (!node) throw new Error("Incomplete preview document.");
  return node;
};
const transcript = byId("transcript");
const room = byId("room");
const nav = ["design", "review", "second"] as const;
type Room = typeof nav[number];
const names: Record<Room, string> = {
  design: "Design notes", review: "Review notes", second: "Separate workspace",
};
let current: Room = "design";
let connected = true;
const scopeOf = (thread: Room): ThreadScope => ({
  viewer: "fixture-viewer", workspace: thread === "second" ? "fixture-other" : "fixture-workspace",
  thread, authorizationRevision: "fixture-1",
});
const model = createTranscriptSearch(async (scope, older) => {
  await new Promise<void>(resolve => setTimeout(resolve, 40));
  if (scope.thread === "design" && older === "earlier") return {
    scope, older: null, messages: [{ id: "design-greek-old", text: "📜 ος." }, { id: "design0", text: "Older Café idea: keep the route simple." }],
  };
  if (scope.thread === "design" && older === null) return {
    scope, older: "earlier", messages: [
      { id: "design1", text: "Review the café layout tomorrow." },
      { id: "design2", text: "Use Café accents. Read <literal> as text." },
      { id: "design-greek", text: "🔎 ΟΣ / ος / οσ." },
    ],
  };
  if (scope.thread === "review" && older === null) return {
    scope, older: null, messages: [{ id: "review1", text: "The review has one assigned owner." }],
  };
  if (scope.thread === "second" && older === null) return {
    scope, older: null, messages: [{ id: "other1", text: "No data from another workspace appears here." }],
  };
  throw new Error("Fixture history not found.");
});

function render(view: SearchView) {
  const selected = view.matches[view.selectedIndex] ?? null;
  const grouped = new Map<string, Match[]>();
  for (const match of view.matches) {
    const ranges = grouped.get(match.messageId) ?? [];
    ranges.push(match);
    grouped.set(match.messageId, ranges);
  }
  const articles = view.messages.map(message => {
    const article = document.createElement("article");
    article.tabIndex = 0;
    article.dataset.messageId = message.id;
    const p = document.createElement("p");
    p.append(renderHighlights(document, message.text, grouped.get(message.id) ?? [],
      selected?.messageId === message.id ? selected : null));
    article.append(p);
    return article;
  });
  transcript.replaceChildren(...articles);
  if (articles.length === 0) {
    const empty = document.createElement("p");
    empty.textContent = view.status === "offline" ? "Reconnect to see authorized messages." :
      view.status === "loading" ? "Loading conversation." : "No messages available.";
    transcript.append(empty);
  }
}

mountTranscriptSearch(byId("thread"), model, {
  onView: render,
  reveal(match) {
    for (const article of transcript.children) {
      if (article instanceof HTMLElement && article.dataset.messageId === match.messageId) {
        article.scrollIntoView({ block: "nearest" });
        break;
      }
    }
  },
});
function choose(thread: Room) {
  current = thread;
  room.textContent = names[thread];
  for (const id of nav) byId(id).setAttribute("aria-pressed", String(id === thread));
  if (connected) void model.connect(scopeOf(thread));
  else void model.connect(null);
}
for (const id of nav) byId(id).addEventListener("click", () => choose(id));
byId("network").addEventListener("click", () => {
  connected = !connected;
  byId("network").textContent = connected ? "Disconnect" : "Reconnect";
  if (connected) void model.connect(scopeOf(current));
  else model.disconnect();
});
choose("design");
