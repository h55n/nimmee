import { createCommandPalette } from "./model.ts";
import { mountCommandPalette } from "./view.ts";
import type { Snapshot } from "./model.ts";

const workspace = document.querySelector<HTMLElement>("#workspace")!;
const destination = document.querySelector<HTMLElement>("#destination")!;
const connection = document.querySelector<HTMLButtonElement>("#connection")!;
const remote = document.querySelector<HTMLButtonElement>("#remote")!;
let other = false, online = true, shortcuts = true, revision = 0;
const commands = [
  { id: "home", label: "Open home", description: "Show the workspace", available: true, reason: "" },
  { id: "search", label: "Find café <literal>", description: "Search this conversation", available: true, reason: "" },
  { id: "computer", label: "Open computer", description: "Control a host", available: false, reason: "No authorized host" },
];
const otherCommands = [ { id: "library", label: "Open library", description: "Browse authorized files", available: true, reason: "" } ];
function current(): Snapshot | null {
  return online ? { scope: { viewer: "demo-viewer", workspace: other ? "library-demo" : "design-demo", revision: "r" + revision,
    context: "home" }, commands: other ? otherCommands : commands, shortcuts } : null;
}
const model = createCommandPalette({ current, async dispatch(request, signal) {
  const now = current();
  if (signal.aborted || !now || JSON.stringify(now.scope) !== JSON.stringify(request.scope) ||
      !now.commands.some(c => c.id === request.commandId && c.available)) throw new Error("Scope changed");
  const command = now.commands.find(c => c.id === request.commandId)!;
  destination.textContent = "Opened: " + command.label;
} });
model.refresh();
mountCommandPalette(workspace, model);
function reset() { revision++; destination.textContent = "No command opened."; }
document.querySelector("#switch")!.addEventListener("click", () => { other = !other; reset(); model.refresh(); });
connection.addEventListener("click", () => {
  online = !online; reset();
  if (online) model.refresh(); else model.disconnect();
  connection.textContent = online ? "Disconnect" : "Reconnect";
});
remote.addEventListener("click", () => {
  shortcuts = !shortcuts; reset(); model.refresh();
  remote.textContent = shortcuts ? "Suspend shortcuts" : "Resume shortcuts";
});
