import { mountInspectorPanel } from "./panel.ts";
import type { Selection, Snapshot } from "./host.ts";

const root = document.getElementById("inspector");
if (!root) throw new Error("Inspector fixture unavailable");
const session = document.querySelector<HTMLMetaElement>('meta[name="fixture-session"]')?.content ?? "";
const pageId = document.querySelector<HTMLMetaElement>('meta[name="fixture-page"]')?.content ?? "";
const cap = 24_576;
let sequence = 0, connected = navigator.onLine;
const panel = mountInspectorPanel(root, () => control("clear"));

async function request(path: "/fixture/select" | "/fixture/read", revision: number, signal?: AbortSignal, choice?: string): Promise<unknown> {
  const response = await fetch(path, { method: choice ? "POST" : "GET", redirect: "error", cache: "no-store",
    credentials: "omit", signal, headers: { "x-nimmee-fixture-session": session, "x-inspector-page": pageId, "x-inspector-sequence": String(revision),
      ...(choice ? { "x-inspector-choice": choice } : {}) } });
  if (!response.ok || !response.body || !/^application\/json\b/u.test(response.headers.get("content-type") ?? "")) throw new Error("Unavailable");
  const reader = response.body.getReader(), decoder = new TextDecoder("utf-8", { fatal: true });
  let size = 0, text = "";
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      size += next.value.byteLength;
      if (size > cap) { await reader.cancel(); throw new Error("Unavailable"); }
      text += decoder.decode(next.value, { stream: true });
    }
    return JSON.parse(text + decoder.decode());
  } finally { reader.releaseLock(); }
}

function fromWire(value: unknown): Snapshot {
  const raw = value as Snapshot;
  if (raw.kind !== "plan") return raw;
  const { selection, plan } = raw.value;
  if (!Array.isArray(plan.requestedReads) || plan.requestedReads.length > 16) throw new Error("Unavailable");
  const requestedReads = Object.freeze(plan.requestedReads.map(read => Object.freeze(read)));
  return { kind: "plan", value: { selection, plan: Object.freeze({ ...plan, requestedReads }) } };
}

function choose(choice: string) {
  if (!connected) return;
  const revision = ++sequence;
  panel.start(async signal => {
    const selection = await request("/fixture/select", revision, signal, choice) as Selection;
    if (!selection || selection.kind !== (choice.startsWith("human-") ? "human" : choice)) return null;
    return { selection, load: async next => fromWire(await request("/fixture/read", revision, next)) };
  });
}

function control(choice: string) {
  const revision = ++sequence;
  const clear = choice === "clear";
  if (!clear) connected = false;
  panel.retire(clear ? "Choose a record to inspect." : choice === "reconnect" ? "Checking the fixture connection…" : "Selection retired. Reconnect to choose again.");
  void request("/fixture/select", revision, undefined, choice).then(() => {
    if (sequence !== revision || choice !== "reconnect") return;
    connected = navigator.onLine;
    panel.retire(connected ? "Connection restored. Choose a record to inspect." : "Disconnected. Previous selection cleared.");
  }, () => {
    if (sequence === revision && choice === "reconnect") panel.retire("Connection unavailable. Reconnect to choose again.");
  });
}

for (const button of document.querySelectorAll<HTMLButtonElement>("[data-choose]")) {
  button.addEventListener("click", () => choose(button.dataset.choose ?? ""));
}
for (const button of document.querySelectorAll<HTMLButtonElement>("[data-control]")) {
  button.addEventListener("click", () => control(button.dataset.control ?? ""));
}
window.addEventListener("offline", () => control("loss"));
window.addEventListener("online", () => control("reconnect"));
