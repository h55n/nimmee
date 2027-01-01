import { planSelection, presentPlan } from "./presentation.ts";
import type { PlanPresentation } from "./presentation.ts";
export type PlanRead = Readonly<{ show: (input: unknown) => boolean; unavailable: () => void }>;
export type PlanInspector = Readonly<{ select: (input: unknown) => PlanRead; clear: () => void }>;
let instance = 0;
export function mountPlanInspector(root: HTMLElement): PlanInspector {
  const document = root.ownerDocument;
  function element<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string): HTMLElementTagNameMap[K] {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    return node;
  }
  const section = element("section"); section.className = "ndp";
  const heading = element("h2", "Delegation plan");
  do { heading.id = "nimmee-delegation-plan-" + ++instance; } while (document.getElementById(heading.id));
  heading.tabIndex = -1; section.setAttribute("aria-labelledby", heading.id);
  const status = element("p", "Select a plan to inspect."); status.setAttribute("role", "status");
  let content = element("div"); section.append(heading, status, content); root.replaceChildren(section);
  let active: symbol | undefined; let lifecycle=0;
  function reset(message: string): void {
    const epoch=++lifecycle, old=content, restore=old.contains(document.activeElement);
    content=element("div"); section.append(content); old.remove();
    if(epoch!==lifecycle)return; status.textContent=message;
    if(restore&&epoch===lifecycle)heading.focus({preventScroll:true});
  }
  function clear(): void { active = undefined; reset("Select a plan to inspect."); }
  function render(value: PlanPresentation,generation:symbol): boolean {
    const target=content,epoch=lifecycle;
    const title = element("h3", value.kind === "anchor" ? "Root plan" : "Recorded handoff offer");
    const detail = element("p", "Read-only plan metadata. This record does not establish delivery, execution, permission, cancellation or completion.");
    const attributes = element("dl"); attributes.className = "ndp-attributes";
    const field = (label: string, text: string) => {
      const group = element("div"), term = element("dt", label), definition = element("dd");
      definition.append(element("bdi", text)); group.append(term, definition); attributes.append(group);
    };
    field("Original requester", value.requesterId); field("Assigned agent", value.agentId);
    field("Parent plan ID", value.parentId ?? "None (root)"); field("Handoff depth", String(value.depth));
    field("Plan version", String(value.version)); field("Recorded deadline (UTC)", value.deadline);
    const isRoot = value.kind === "anchor";
    field(isRoot ? "Allowed reads in root plan" : "Read requirements declared in offer", String(value.readCount));
    const readNote = isRoot
      ? "The root plan records which reads an offer may request, not whether access is current. No source was opened and no access was granted here."
      : "The offer records the reads it requests. It does not grant access or show that any source was opened.";
    const note = element("p", readNote + " Handoff budget, availability, peer replies and final result are not provided in this view.");
    const briefTitle = element("h3", "Recorded request");
    const brief = element("div", value.kind === "anchor" ? "No request text is recorded on the root plan." : value.brief);
    brief.className = "ndp-request"; brief.tabIndex = 0; brief.dir = "auto";
    brief.setAttribute("role", "region"); brief.setAttribute("aria-label", "Recorded request");
    const dismiss = element("button", "Close plan"); dismiss.type = "button"; dismiss.addEventListener("click",()=>{if(active===generation&&target===content)clear();});
    if(active!==generation||target!==content||epoch!==lifecycle)return false;
    target.replaceChildren(title,detail,attributes,note,briefTitle,brief,dismiss);
    if(active!==generation||target!==content||epoch!==lifecycle)return false;
    status.textContent="Selected plan snapshot.";return true;
  }
  section.addEventListener("keydown", event => {
    if (event.key === "Escape" && active !== undefined) { event.preventDefault(); clear(); }
  });
  return Object.freeze({ clear, select(input: unknown): PlanRead {
    const generation = Symbol(); active = generation; reset("Waiting for the selected plan.");
    let selection;
    const unavailable = () => {
      if (active !== generation) return;
      active = undefined; reset("Plan unavailable. Select the plan again to request a current authorized snapshot.");
    };
    try { selection = planSelection(input); } catch { unavailable(); }
    const expected = selection; let received = false;
    return Object.freeze({ unavailable, show(value: unknown): boolean {
      if (active !== generation || !expected || received) return false;
      const presentation = presentPlan(expected, value);
      if (active !== generation || received) return false;
      if (!presentation) { unavailable(); return false; }
      received = true; return render(presentation,generation);
    } });
  } });
}
