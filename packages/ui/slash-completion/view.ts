import type { View, createSlashCompletion } from "./model.ts";
type Model = ReturnType<typeof createSlashCompletion>;
let sequence = 0;
export function mountSlashCompletion(container: HTMLElement, input: HTMLTextAreaElement, model: Model) {
    const doc = container.ownerDocument, id = "nimmee-slash-" + ++sequence;
    const panel = doc.createElement("section"), list = doc.createElement("ul"), status = doc.createElement("p");
    panel.className = "nimmee-slash-completion";
    panel.hidden = true;
    list.id = id + "-list";
    list.setAttribute("role", "listbox");
    list.setAttribute("aria-label", "Slash completions");
    status.id = id + "-status";
    status.setAttribute("role", "status");
    status.setAttribute("aria-live", "polite");
    status.setAttribute("aria-atomic", "true");
    panel.append(list, status);
    container.append(panel);
    const attributes = ["aria-controls", "aria-describedby", "aria-activedescendant", "aria-autocomplete", "aria-haspopup"];
    const previous = new Map(attributes.map(a => [a, input.getAttribute(a)]));
    input.setAttribute("aria-controls", [previous.get("aria-controls"), list.id].filter(Boolean).join(" "));
    input.setAttribute("aria-describedby", [previous.get("aria-describedby"), status.id].filter(Boolean).join(" "));
    input.setAttribute("aria-autocomplete", "list");
    input.setAttribute("aria-haspopup", "listbox");
    let composing = false, latest: View | null = null, shown = false, disposed = false;
    function render(view: View) {
        if (disposed)
            return;
        const visible = doc.activeElement === input && !composing && view.active && (view.rows.length > 0 || view.hint !== null);
        if (shown === visible && latest?.generation === view.generation && latest?.selectedKey === view.selectedKey)
            return;
        shown = visible;
        latest = view;
        panel.hidden = !visible;
        list.hidden = !visible || !view.rows.length;
        input.removeAttribute("aria-activedescendant");
        const fragment = doc.createDocumentFragment();
        let active: HTMLElement | null = null;
        if (visible)
            for (const [i, row] of view.rows.entries()) {
                const option = doc.createElement("li");
                option.id = id + "-option-" + i;
                option.setAttribute("role", "option");
                option.setAttribute("aria-selected", String(row.key === view.selectedKey));
                option.setAttribute("aria-disabled", String(!row.available));
                const title = doc.createElement("strong"), usage = doc.createElement("code"), detail = doc.createElement("span");
                title.textContent = row.label;
                usage.textContent = row.usage;
                detail.textContent = row.description;
                option.append(title, usage, detail);
                if (!row.available) {
                    const reason = doc.createElement("small");
                    reason.textContent = row.reason;
                    option.append(reason);
                }
                else
                    option.addEventListener("click", () => {
                        if (!disposed && doc.activeElement === input && !composing && shown)
                            model.accept({ key: row.key, generation: view.generation });
                        render(model.view());
                    });
                option.addEventListener("pointerdown", event => event.preventDefault());
                if (row.key === view.selectedKey)
                    active = option;
                fragment.append(option);
            }
        list.replaceChildren(fragment);
        if (active) {
            input.setAttribute("aria-activedescendant", active.id);
            active.scrollIntoView({ block: "nearest" });
        }
        const hint = view.hint;
        status.textContent = !visible ? "" : hint ?
            "Argument " + (hint.index + 1) + " of " + hint.total + ": " + hint.name + " · " + hint.kind + " · " + (hint.required ? "required" : "optional") +
                (view.rows.length ? ". " + view.rows.length + " choices." : "") :
            view.rows.filter(r => r.available).length + " available of " + view.rows.length + " matching commands.";
    }
    function update() { render(model.view()); }
    function keydown(event: KeyboardEvent) {
        if (event.defaultPrevented || composing || event.isComposing || event.keyCode === 229 || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey || !shown || !latest)
            return;
        const selected = latest;
        if (event.key === "Escape") {
            event.preventDefault();
            event.stopImmediatePropagation();
            model.dismiss();
            return;
        }
        if (event.key === "Enter" && selected.rows.length) {
            event.preventDefault();
            event.stopImmediatePropagation();
            if (!event.repeat && selected.selectedKey)
                model.accept({ key: selected.selectedKey, generation: selected.generation });
            update();
            return;
        }
        if ((event.key === "ArrowDown" || event.key === "ArrowUp") && selected.rows.some(r => r.available)) {
            event.preventDefault();
            event.stopImmediatePropagation();
            model.move(event.key === "ArrowDown" ? 1 : -1);
            update();
        }
    }
    function startComposition() { composing = true; model.setComposing(true); update(); }
    function finishComposition() { composing = false; model.setComposing(false); update(); }
    function onInput(event: Event) { if ((event as InputEvent).isComposing && !composing)
        startComposition();
    else
        update(); }
    const events = [["input", onInput], ["select", update], ["click", update], ["keyup", update], ["focus", update], ["blur", update],
        ["compositionstart", startComposition], ["compositionend", finishComposition]] as const;
    for (const [event, listener] of events)
        input.addEventListener(event, listener);
    input.addEventListener("keydown", keydown, true);
    doc.addEventListener("selectionchange", update);
    const unsubscribe = model.subscribe(render);
    return { update, dispose() {
            if (disposed)
                return;
            disposed = true;
            unsubscribe();
            for (const [event, listener] of events)
                input.removeEventListener(event, listener);
            input.removeEventListener("keydown", keydown, true);
            doc.removeEventListener("selectionchange", update);
            for (const [attribute, value] of previous)
                if (value === null)
                    input.removeAttribute(attribute);
                else
                    input.setAttribute(attribute, value);
            panel.remove();
        } };
}
