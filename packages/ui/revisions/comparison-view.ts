import { compareArtifactText, revisionPresentation, validateArtifactRevisions } from "./presentation.ts";
import type { ComparisonLine } from "./presentation.ts";

export type RevisionPair = Readonly<{ artifactId: string; leftRevisionId: string; rightRevisionId: string }>;
export type RevisionSelection = Readonly<{ show: (input: unknown) => boolean; unavailable: () => void }>;
export type RevisionComparisonView = Readonly<{ select: (pair: RevisionPair) => RevisionSelection; clear: () => void }>;

const identifier = /^[A-Za-z0-9_-]{1,128}$/u;
let instance = 0;

function field(value: unknown, key: string): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new TypeError("Expected display record");
  const prototype = Object.getPrototypeOf(value);
  const property = Object.getOwnPropertyDescriptor(value, key);
  if ((prototype !== Object.prototype && prototype !== null) || !property || !("value" in property)) {
    throw new TypeError("Expected own display data");
  }
  return property.value;
}

function pairValues(value: RevisionPair): RevisionPair {
  const artifactId = field(value, "artifactId");
  const leftRevisionId = field(value, "leftRevisionId");
  const rightRevisionId = field(value, "rightRevisionId");
  if (typeof artifactId !== "string" || typeof leftRevisionId !== "string" || typeof rightRevisionId !== "string"
    || !identifier.test(artifactId) || !identifier.test(leftRevisionId) || !identifier.test(rightRevisionId) || leftRevisionId === rightRevisionId) {
    throw new TypeError("Select two different visible revisions");
  }
  return { artifactId, leftRevisionId, rightRevisionId };
}

export function mountRevisionComparison(root: HTMLElement): RevisionComparisonView {
  const document = root.ownerDocument;
  function element<K extends keyof HTMLElementTagNameMap>(tag: K, value?: string): HTMLElementTagNameMap[K] {
    const node = document.createElement(tag);
    if (value !== undefined) node.textContent = value;
    return node;
  }

  let prefix: string;
  do { prefix = "nimmee-revision-comparison-" + ++instance; }
  while (["-heading", "-preview", "-source", "-preview-tab", "-source-tab"].some(suffix => document.getElementById(prefix + suffix)));

  const section = element("section");
  section.className = "nrc";
  const heading = element("h2", "Revision comparison");
  heading.id = prefix + "-heading";
  heading.tabIndex = -1;
  section.setAttribute("aria-labelledby", heading.id);
  const status = element("p");
  status.setAttribute("role", "status");
  const content = element("div");
  section.append(heading, status, content);
  root.replaceChildren(section);

  let active: object | undefined;
  function reset(message: string): void {
    const restoreFocus = content.contains(document.activeElement);
    content.replaceChildren();
    status.textContent = message;
    if (restoreFocus) heading.focus({ preventScroll: true });
  }

  function render(selection: object, pair: RevisionPair, input: unknown): boolean {
    const list = validateArtifactRevisions(field(input, "artifact"));
    function readSource(key: string, revisionId: string) {
      const record = field(input, key);
      const artifactId = field(record, "artifactId");
      const actualRevision = field(record, "revisionId");
      const text = field(record, "text");
      if (artifactId !== pair.artifactId || actualRevision !== revisionId || typeof text !== "string") throw new TypeError("Unexpected source");
      return { artifactId, revisionId, text };
    }
    if (list.artifactId !== pair.artifactId) return false;
    const leftRecord = readSource("left", pair.leftRevisionId), rightRecord = readSource("right", pair.rightRevisionId);
    const result = compareArtifactText(list, leftRecord, rightRecord);
    if (result.status === "blocked" || active !== selection) return false;

    const title = element("h3", list.title);
    title.dir = "auto";
    const summary = element("p", result.accessibleSummary);
    const tablist = element("div");
    tablist.className = "nrc-tabs";
    tablist.setAttribute("role", "tablist");
    tablist.setAttribute("aria-label", "Revision view");
    const previewTab = element("button", "Preview"), sourceTab = element("button", "Source");
    const preview = element("div"), source = element("div");

    for (const [tab, panel, suffix] of [[previewTab, preview, "preview"], [sourceTab, source, "source"]] as const) {
      tab.type = "button";
      tab.id = prefix + "-" + suffix + "-tab";
      tab.setAttribute("role", "tab");
      tablist.append(tab);
      panel.id = prefix + "-" + suffix;
      panel.setAttribute("role", "tabpanel");
      panel.setAttribute("aria-labelledby", tab.id);
      tab.setAttribute("aria-controls", panel.id);
    }

    function scroller(label: string): HTMLElement {
      const pane = element("div");
      pane.className = "nrc-scroll";
      pane.tabIndex = 0;
      pane.setAttribute("role", "region");
      pane.setAttribute("aria-label", label);
      return pane;
    }

    const comparison = scroller("Comparison lines");
    comparison.classList.add("nrc-comparison");
    const pairHeading = element("p");
    const labels = revisionPresentation(list);
    const leftLabel = labels.find(entry => entry.revision.id === result.left.id)?.label;
    const rightLabel = labels.find(entry => entry.revision.id === result.right.id)?.label;
    if (!leftLabel || !rightLabel) return false;
    for (const [side, label] of [["Left", leftLabel], ["Right", rightLabel]]) {
      const row = element("span");
      const name = element("bdi", label);
      row.append(side + ": ", name);
      pairHeading.append(row);
    }
    pairHeading.className = "nrc-pair";
    const rows = element("ul");
    rows.className = "nrc-rows";
    function addLine(node: HTMLElement, row: ComparisonLine): void {
      const label = element("span", row.label);
      label.className = "nrc-line-label";
      const text = element("code", row.text);
      text.dir = "auto";
      node.append(label, text);
    }

    for (const row of result.rows) {
      const item = element("li");
      item.className = "nrc-row";
      item.dataset.kind = row.kind;
      if (row.kind === "omitted") item.textContent = row.label;
      else addLine(item, row);
      rows.append(item);
    }
    comparison.append(result.rows.length > 0 ? rows : element("p", "Both selected sources are empty."));
    preview.append(comparison);
    if (result.status === "partial") {
      preview.prepend(element("p", "Partial comparison. Total change counts are unavailable. Lines not compared may include other changes."));
    }
    source.className = "nrc-source";
    const sourcePanes: HTMLElement[] = [];
    for (const [side, label, value] of [["Left", leftLabel, leftRecord.text], ["Right", rightLabel, rightRecord.text]] as const) {
      const wrapper = element("div");
      const name = element("h4");
      name.append(side + " source: ", element("bdi", label));
      const pane = scroller(side + " source");
      sourcePanes.push(pane);
      const pre = element("pre", value);
      pre.dir = "auto";
      pane.append(value ? pre : element("p", "Empty source."));
      wrapper.append(name, pane);
      source.append(wrapper);
    }

    const panes = [[comparison], sourcePanes];
    const positions = panes.map(group => group.map(() => ({ top: 0, left: 0 })));
    let current: number | undefined;
    const tabs = [previewTab, sourceTab], panels = [preview, source];
    function switchTab(index: number, focus: boolean): void {
      if (current !== undefined && current !== index) {
        positions[current] = panes[current].map(pane => ({ top: pane.scrollTop, left: pane.scrollLeft }));
      }
      const changed = current !== index;
      current = index;
      for (let i = 0; i < tabs.length; i++) {
        tabs[i].setAttribute("aria-selected", String(i === index));
        tabs[i].tabIndex = i === index ? 0 : -1;
        panels[i].hidden = i !== index;
      }
      if (changed) for (let i = 0; i < panes[index].length; i++) {
        panes[index][i].scrollTop = positions[index][i].top;
        panes[index][i].scrollLeft = positions[index][i].left;
      }
      if (focus) tabs[index].focus();
    }

    for (let i = 0; i < tabs.length; i++) {
      const tab = tabs[i];
      tab.addEventListener("click", () => switchTab(i, true));
      tab.addEventListener("keydown", event => {
        if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
        const index = event.key === "Home" ? 0 : event.key === "End" ? 1
          : event.key === "ArrowLeft" || event.key === "ArrowRight" ? 1 - i : -1;
        if (index < 0) return;
        event.preventDefault();
        switchTab(index, true);
      });
    }

    if (active !== selection) return false;
    content.replaceChildren(title, pairHeading, summary, tablist, preview, source);
    switchTab(0, false);
    status.textContent = "Comparison ready.";
    return true;
  }

  function select(input: RevisionPair): RevisionSelection {
    const selection = {};
    active = selection;
    reset("Choose two visible revisions to compare.");
    let pair: RevisionPair;
    try { pair = pairValues(input); }
    catch (error) {
      if (active === selection) active = undefined;
      throw error;
    }
    if (active === selection) status.textContent = "Waiting for the selected revisions.";
    return Object.freeze({
      show(input: unknown): boolean {
        if (active !== selection) return false;
        let displayed = false;
        try { displayed = render(selection, pair, input); }
        catch { displayed = false; }
        if (active !== selection) return false;
        active = undefined;
        if (!displayed) reset("Unable to show the selected comparison.");
        return displayed;
      },
      unavailable(): void {
        if (active !== selection) return;
        active = undefined;
        reset("Unable to show the selected comparison.");
      },
    });
  }

  function clear(): void {
    active = undefined;
    reset("Choose two visible revisions to compare.");
  }

  clear();
  return Object.freeze({ select, clear });
}
