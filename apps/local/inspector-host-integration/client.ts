import { mountInspectorPanel } from "./panel.ts";
import type { Selection, Snapshot } from "./host.ts";

type RefreshSelection = Extract<Selection, { kind: "human" | "plan" }>;

const rootNode = document.getElementById("inspector");
const reconnectNode = document.querySelector<HTMLButtonElement>('[data-control="reconnect"]');
const reloadNode = document.querySelector<HTMLButtonElement>("#reload-inspector");
if (!rootNode || !reconnectNode || !reloadNode) throw new Error("Inspector fixture unavailable");
const root = rootNode, reconnect = reconnectNode, reload = reloadNode;
const choices = [...document.querySelectorAll<HTMLButtonElement>("[data-choose]")];
const actions = [...document.querySelectorAll<HTMLButtonElement>("[data-control]")];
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

function choose(opener: HTMLButtonElement) {
  if (retired || !connected || opener.disabled) return;
  const choice = opener.dataset.choose ?? "";
  const revision = ++sequence;
  panel.start(opener, async signal => {
    const selection = await request("/fixture/select", revision, signal, choice) as Selection;
    if (!selection || selection.kind !== (choice.startsWith("human-") ? "human" : choice)) return null;
    return { selection, load: async next => fromWire(await request("/fixture/read", revision, next)) };
  }, refreshSelected);
}

function refreshSelected(opener: HTMLButtonElement, previous: RefreshSelection, restoreFocus: boolean) {
  if (retired || !connected || opener.disabled) return;
  const revision = ++sequence;
  panel.start(opener, async signal => {
    await request("/fixture/select", revision, signal, previous.kind === "human" ? "refresh-task" : "refresh-plan");
    const snapshot = fromWire(await request("/fixture/read", revision, signal));
    if (previous.kind === "human" && snapshot.kind === "human")
      return { selection: { ...previous, revision: snapshot.value.inspection.task.revision }, load: async () => snapshot };
    if (previous.kind === "plan" && snapshot.kind === "plan")
      return { selection: { ...previous, version: snapshot.value.plan.version }, load: async () => snapshot };
    return null;
  }, refreshSelected, { kind: previous.kind, restoreFocus });
}

let retired = false, restoreOnReturn = false;
let withdrawal: "none" | "pending" | "confirmed" = "none";
let controls = Promise.resolve();
const disconnected = "Connection lost. When online, choose Reconnect to check the connection.";
const choosing = "Choose a record to inspect.";

function syncControls() {
  for (const button of choices) button.disabled = retired || !connected;
  for (const button of actions) button.disabled = retired || (button === reconnect && !navigator.onLine);
  reload.hidden = !retired;
}

function focusRecovery() {
  if (reconnect.disabled || !navigator.onLine) panel.focusHeading();
  else reconnect.focus();
}

function retireDocument(hiding = false) {
  if (retired) return;
  const focused = document.activeElement;
  const recover = root.contains(focused) || [...choices, ...actions].some(button => button === focused);
  retired = true;
  connected = false;
  sequence++;
  panel.retire(withdrawal === "pending"
    ? "Access withdrawal was not confirmed. This view is closed. Reload to start a new view."
    : "This view is no longer active. Reload to start a new view.", null);
  syncControls();
  if (recover && !hiding) reload.focus();
  restoreOnReturn = recover && hiding;
}

window.addEventListener("pagehide", () => retireDocument(true));
window.addEventListener("pageshow", event => {
  if (!event.persisted) return;
  retireDocument();
  if (restoreOnReturn && document.activeElement === document.body) reload.focus();
  restoreOnReturn = false;
});
void fetch("/fixture/retirement", {
  headers: { "x-nimmee-fixture-session": session, "x-inspector-page": pageId },
  cache: "no-store", credentials: "omit", redirect: "error"
}).then(async response => {
  if (response.ok && response.body) await response.body.getReader().read();
}).then(() => retireDocument(), () => retireDocument());

function control(choice: string) {
  if (retired || (choice === "reconnect" && !navigator.onLine)) return;
  const revision = ++sequence;
  const clear = choice === "clear";
  const focused = document.activeElement;
  const affectedFocus = choices.some(button => button === focused) || (focused === reconnect && !navigator.onLine);
  if (!clear) connected = false;
  if (choice === "revoke") withdrawal = "pending";
  panel.retire(withdrawal === "pending" ? "Confirming access withdrawal. Previous selection cleared."
    : clear && connected ? choosing
    : choice === "reconnect" ? "Checking the fixture connection…"
    : withdrawal === "confirmed" ? "Access revoked. Reconnecting or reloading does not restore access."
    : disconnected, clear ? undefined : focusRecovery);
  syncControls();
  if (!clear && affectedFocus) focusRecovery();
  controls = controls.then(async () => {
    if (retired && choice !== "revoke") return;
    await request("/fixture/select", revision, undefined, choice);
    if (retired) return;
    if (choice === "revoke") {
      withdrawal = "confirmed";
      if (sequence === revision) panel.retire("Access revoked. Reconnecting or reloading does not restore access.");
    }
    if (sequence !== revision || choice !== "reconnect") return;
    connected = navigator.onLine;
    const recoverChoice = connected && withdrawal !== "confirmed" && document.activeElement === reconnect;
    syncControls();
    panel.retire(!connected ? disconnected : withdrawal === "confirmed"
      ? "Connection restored. Access remains revoked." : "Connection restored. Choose a record to inspect.");
    if (recoverChoice) choices[0]?.focus();
  }).catch(() => {
    if (choice === "revoke") return retireDocument();
    if (sequence === revision && choice === "reconnect") panel.retire("Connection unavailable. Choose Reconnect to try again.");
  });
}

for (const button of choices) button.addEventListener("click", () => choose(button));
for (const button of actions) {
  button.addEventListener("click", () => { if (!button.disabled) control(button.dataset.control ?? ""); });
}
reload.addEventListener("click", () => { if (retired) location.reload(); });
window.addEventListener("offline", () => control("loss"));
window.addEventListener("online", syncControls);
syncControls();
if (!connected) panel.retire(disconnected);
