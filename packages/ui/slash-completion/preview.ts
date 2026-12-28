import { createSlashCompletion,validateSnapshot } from "./model.ts";
import type { Snapshot, Command, EditRequest } from "./model.ts";
import { mountSlashCompletion } from "./view.ts";
const input = document.querySelector<HTMLTextAreaElement>("#draft")!;
const commands: readonly Command[] = [
    { id: "route", name: "route", label: "Route", description: "Select a presentation format", available: true, reason: "", args: [
            { name: "format", kind: "choice", required: true, choices: [{ id: "table", label: "Table", value: "table" }, { id: "hindi", label: "हिंदी", value: "हिंदी 😊" }, { id: "literal", label: "Quoted note <literal>", value: 'A "note" \\ draft' }] },
            { name: "count", kind: "integer", required: false, choices: [] }
        ] },
    { id: "review", name: "review", label: "Review", description: "Review selected context", available: true, reason: "", args: [] },
    { id: "report", name: "report", label: "Report", description: "Unavailable context", available: false, reason: "Select a report first", args: [] },
    { id: "summarize", name: "summarize", label: "Summarize", description: "Summarize a topic", available: true, reason: "", args: [{ name: "topic", kind: "text", required: true, choices: [] }] }
];
let online = true, thread = 1, revision = 1, hidden = false, insertions = 0, submits = 0, composing = false;
function current(): Snapshot | null {
    return online ? { scope: { viewer: "fixture-viewer", workspace: "fixture-workspace", thread: "thread-" + thread, revision: "rev-" + revision },
        enabled: true, draft: { text: input.value, selection: { start: input.selectionStart, end: input.selectionEnd } },
        commands: thread === 1 ? commands.filter(c => !hidden || c.id !== "route") : commands.filter(c => c.id === "summarize") } : null;
}
function replaceDraft(request: EditRequest) {
    const now = validateSnapshot(current());
    if (!now || !now.enabled || JSON.stringify(now.scope) !== JSON.stringify(request.scope) || JSON.stringify(now.draft) !== JSON.stringify(request.before))
        return false;
    const command = now.commands.find(c => c.available && c.id === request.commandId);
    if (!command || JSON.stringify(command) !== JSON.stringify(request.expectedCommand))
        return false;
    if (request.argumentIndex !== null && !command.args[request.argumentIndex]?.choices.some(c => c.id === request.choiceId))
        return false;
    input.value = request.after.text;
    input.setSelectionRange(request.after.selection.start, request.after.selection.end);
    document.querySelector("#insertions")!.textContent = String(++insertions);
    return true;
}
const model = createSlashCompletion({ current, replaceDraft });
model.refresh();
const view = mountSlashCompletion(document.querySelector<HTMLElement>("#composer")!, input, model);
input.addEventListener("compositionstart", () => { composing = true; });
input.addEventListener("compositionend", () => { composing = false; });
input.addEventListener("keydown", event => {
    if (event.key === "Enter" && !event.defaultPrevented && !event.repeat && !event.isComposing && !composing && event.keyCode !== 229 && !event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey) {
        event.preventDefault();
        document.querySelector("#submits")!.textContent = String(++submits);
    }
});
document.querySelector("#switch")!.addEventListener("click", () => { thread = thread === 1 ? 2 : 1; revision++; view.update(); });
document.querySelector("#refresh")!.addEventListener("click", () => { online = true; model.refresh(); });
document.querySelector("#hide")!.addEventListener("click", () => { hidden = true; view.update(); });
document.querySelector("#disconnect")!.addEventListener("click", () => { online = false; model.disconnect(); });
