/**
 * Isolated fixture UI state. These records are not the v1 transport contract.
 * All authority, execution, payments and external effects remain unimplemented.
 */
export const paths = Object.freeze([
  { id: "local", label: "On this computer", detail: "Keep work on your device. Jobs pause when it sleeps.", action: "Continue locally" },
  { id: "hosted", label: "Managed cloud", detail: "Keep eligible work running while your device sleeps, within your allowance.", action: "Review hosted setup" },
  { id: "server", label: "Existing server", detail: "Connect to a server you already control.", action: "Review server connection" },
]);
export const themes = Object.freeze(["system", "light", "dark"]);
export const statuses = Object.freeze(["ready", "loading", "offline", "error", "restricted", "empty"]);
export const rooms = Object.freeze([
  { id: "studio", name: "Studio planning", description: "Atlas, Iris and you", accent: "teal", initials: "S", role: "Room", status: "Decision needed" },
  { id: "atlas", name: "Atlas", description: "Personal assistant", accent: "blue", initials: "A", role: "Assistant", status: "Working" },
  { id: "iris", name: "Iris", description: "Research assistant", accent: "violet", initials: "I", role: "Assistant", status: "Ready" },
]);
export const fixtureApproval = Object.freeze({
  id: "decision-fixture-1", version: 1, status: "pending", actor: "Atlas",
  action: "Send a draft note", account: "Synthetic mail account", target: "Example review team",
  payload: "Review the studio planning checklist before Friday.",
  consequence: "In a connected workspace, this would send the displayed note. In this preview, your decision is recorded only in memory.",
  expires: "2027-01-01T12:00:00.000Z", costMicros: 0,
});
export const initialMessages = Object.freeze([
  { id: "fixture-msg-1", author: "You", time: "09:40", text: "Prepare a short plan for Friday's studio review. Keep the design and budget decisions together.", own: true },
  { id: "fixture-msg-2", author: "Atlas", time: "09:41", text: "I grouped the work into three parts: confirm the review agenda, collect design references and prepare the draft note. I will keep the note in review until you approve it." },
  { id: "fixture-msg-3", author: "Iris", time: "09:43", text: "The material list and reference board are ready for the review. I suggest checking the draft with the team before sending." },
]);
export const usage = Object.freeze({
  weekly: { includedMicros: 1250000, usedMicros: 280000, heldMicros: 45000, reset: "2027-01-04T00:00:00.000Z" },
  monthly: { includedMicros: 5000000, usedMicros: 910000, heldMicros: 45000, reset: "2027-01-01T00:00:00.000Z" },
  browserMinutes: { included: 1500, used: 43 }, additionalSpendMicros: 0,
});
export const fixtureStartMs = Date.parse("2026-12-27T12:00:00.000Z");
export function createFixtureClock(read = Date.now) {
  const origin = read();
  let greatestInstant = fixtureStartMs;
  return () => {
    const offset = read() - origin;
    const instant = fixtureStartMs + Math.max(0, offset);
    if (!Number.isSafeInteger(instant)) return NaN;
    greatestInstant = Math.max(greatestInstant, instant);
    return greatestInstant;
  };
}
export function approvalExpired(approval, now) {
  const expiresAt = typeof approval?.expires === "string" ? Date.parse(approval.expires) : NaN;
  return !Number.isSafeInteger(now) || now < 0 || !Number.isFinite(expiresAt) || now >= expiresAt;
}
function workspaceFields(workspaceKey) {
  return {
    workspaceKey, roomId: "studio", status: "ready",
    approval: { ...fixtureApproval, id: workspaceKey ? workspaceKey + ":" + fixtureApproval.id : fixtureApproval.id },
    messages: { studio: initialMessages.map(m => ({ ...m })), atlas: [], iris: [] },
    drafts: { studio: "", atlas: "", iris: "" }, nextMessageId: 1,
  };
}
export function createState() {
  return { ...workspaceFields(null), screen: "setup", mode: null, workspaceSerial: 0, theme: "system" };
}
export function selectPath(state, path) {
  if (!paths.some(p => p.id === path)) return state;
  return { ...state, ...workspaceFields(null), screen: "path", mode: path };
}
export function openWorkspace(state) {
  if (state.screen !== "path" || !paths.some(p => p.id === state.mode)) return state;
  const workspaceSerial = state.workspaceSerial + 1;
  return { ...state, ...workspaceFields(state.mode + ":" + workspaceSerial), screen: "workspace", workspaceSerial };
}
export function backToSetup(state) {
  return { ...state, ...workspaceFields(null), screen: "setup", mode: null };
}
export function selectRoom(state, id) {
  if (state.screen !== "workspace" || !Object.hasOwn(state.messages, id) || !rooms.some(r => r.id === id)) return state;
  return { ...state, roomId: id };
}
export function setTheme(state, theme) {
  return themes.includes(theme) ? { ...state, theme } : state;
}
export function setStatus(state, status) {
  return statuses.includes(status) ? { ...state, status } : state;
}
export function setDraft(state, input) {
  if (state.screen !== "workspace" || typeof input !== "string" || input.length > 20000) return state;
  return { ...state, drafts: { ...state.drafts, [state.roomId]: input } };
}
export function sendDraft(state) {
  if (state.status !== "ready" || state.screen !== "workspace") return state;
  const draft = state.drafts[state.roomId]?.trim();
  if (!draft) return state;
  const msg = { id: "preview-msg-" + state.nextMessageId, author: "You", time: "Just now", text: draft, own: true, local: true };
  return { ...state, nextMessageId: state.nextMessageId + 1, drafts: { ...state.drafts, [state.roomId]: "" },
    messages: { ...state.messages, [state.roomId]: [...state.messages[state.roomId], msg] } };
}
/** First valid preview decision wins. No dispatch, queue, transport or persistence. */
export function decide(state, request, now) {
  if (state.screen !== "workspace" || state.status !== "ready" || state.roomId !== "studio" ||
      state.approval.status !== "pending" || approvalExpired(state.approval, now) || request?.id !== state.approval.id || request?.version !== state.approval.version ||
      !["approve", "deny"].includes(request?.decision)) return state;
  return { ...state, approval: { ...state.approval, status: request.decision === "approve" ? "approved" : "denied", version: state.approval.version + 1 } };
}
export function budgetStatus(window) {
  const { includedMicros, usedMicros, heldMicros } = window;
  for (const n of [includedMicros, usedMicros, heldMicros]) if (!Number.isSafeInteger(n) || n < 0) throw new TypeError("Invalid usage fixture");
  const remaining = Math.max(0, includedMicros - usedMicros - heldMicros);
  return { remaining, committed: usedMicros + heldMicros, exhausted: remaining === 0,
    percent: includedMicros === 0 ? 100 : Math.min(100, (usedMicros + heldMicros) / includedMicros * 100) };
}
export function money(micros) {
  if (!Number.isSafeInteger(micros) || micros < 0) throw new TypeError("Invalid amount");
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 6 }).format(micros / 1e6);
}
