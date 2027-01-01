export const LIMITS = Object.freeze({ draft: 32000, line: 512, commands: 64, args: 6, choices: 12, totalChoices: 256, id: 128, label: 120, detail: 200, value: 128 });
export type Scope = Readonly<{
    viewer: string;
    workspace: string;
    thread: string;
    revision: string;
}>;
export type Selection = Readonly<{
    start: number;
    end: number;
}>;
export type Draft = Readonly<{
    text: string;
    selection: Selection;
}>;
export type Choice = Readonly<{
    id: string;
    label: string;
    value: string;
}>;
export type Argument = Readonly<{
    name: string;
    kind: "text" | "integer" | "choice";
    required: boolean;
    choices: readonly Choice[];
}>;
export type Command = Readonly<{
    id: string;
    name: string;
    label: string;
    description: string;
    available: boolean;
    reason: string;
    args: readonly Argument[];
}>;
export type Snapshot = Readonly<{
    scope: Scope;
    enabled: boolean;
    draft: Draft;
    commands: readonly Command[];
}>;
export type EditRequest = Readonly<{
    scope: Scope;
    before: Draft;
    after: Draft;
    commandId: string;
    expectedCommand: Command;
    argumentIndex: number | null;
    choiceId: string | null;
}>;
export type Host = {
    current(): Snapshot | null;
    replaceDraft(request: EditRequest): boolean;
};
export type Row = Readonly<{
    key: string;
    kind: "command" | "choice";
    label: string;
    usage: string;
    description: string;
    available: boolean;
    reason: string;
}>;
export type Hint = Readonly<{
    commandName: string;
    name: string;
    kind: Argument["kind"];
    required: boolean;
    index: number;
    total: number;
}>;
export type View = Readonly<{
    generation: number;
    scope: Scope | null;
    active: boolean;
    rows: readonly Row[];
    selectedKey: string | null;
    hint: Hint | null;
}>;
type Candidate = Readonly<{
    row: Row;
    start: number;
    end: number;
    replacement: string;
    command: Command;
    argumentIndex: number | null;
    choiceId: string | null;
}>;
type Completion = {
    candidates: Candidate[];
    hint: Hint | null;
};
type Token = {
    start: number;
    end: number;
    quoted: boolean;
    closed: boolean;
};
const invalid = () => { throw Error("Invalid slash completion input"); };
function need(ok: unknown): asserts ok { if (!ok)
    invalid(); }
const id = (v: unknown): v is string => typeof v === "string" && v.length <= LIMITS.id && /^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(v);
const name = (v: unknown): v is string => typeof v === "string" && /^[a-z][a-z0-9-]{0,31}$/.test(v);
const text = (v: unknown, max: number): v is string => typeof v === "string" && v.length <= max && !/[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069\uD800-\uDFFF]/u.test(v);
const normalize = (v: string) => v.normalize("NFC").toLowerCase();
function own(v: unknown, keys: readonly string[]): Record<string, unknown> {
    need(v !== null && typeof v === "object" && (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null));
    const d = Object.getOwnPropertyDescriptors(v), copy: Record<string, unknown> = Object.create(null);
    need(Reflect.ownKeys(d).length === keys.length);
    for (const k of keys) {
        need(Object.hasOwn(d, k) && Object.hasOwn(d[k], "value"));
        copy[k] = d[k].value;
    }
    return copy;
}
function list(v: unknown, max: number): unknown[] {
    need(Array.isArray(v) && Object.getPrototypeOf(v) === Array.prototype);
    const n = Object.getOwnPropertyDescriptor(v, "length")?.value;
    need(Number.isSafeInteger(n) && n >= 0 && n <= max);
    const d = Object.getOwnPropertyDescriptors(v as object);
    need(Reflect.ownKeys(d).length === n + 1);
    return Array.from({ length: n }, (_, i) => { need(Object.hasOwn(d, String(i)) && Object.hasOwn(d[i], "value")); return d[i].value; });
}
function offset(v: unknown, s: string): v is number {
    return typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= s.length &&
        !(v > 0 && v < s.length && s.charCodeAt(v - 1) >= 0xd800 && s.charCodeAt(v - 1) <= 0xdbff && s.charCodeAt(v) >= 0xdc00 && s.charCodeAt(v) <= 0xdfff);
}
function draftOf(value: unknown): Draft {
    const d = own(value, ["text", "selection"]);
    need(typeof d.text === "string" && d.text.length <= LIMITS.draft && !/[\u0000\r\uD800-\uDFFF]/u.test(d.text));
    const s = own(d.selection, ["start", "end"]);
    need(offset(s.start, d.text) && offset(s.end, d.text) && s.start <= s.end);
    return Object.freeze({ text: d.text, selection: Object.freeze({ start: s.start, end: s.end }) });
}
export function validateSnapshot(raw: unknown): Snapshot | null {
    try {
        const r = own(raw, ["scope", "enabled", "draft", "commands"]), s = own(r.scope, ["viewer", "workspace", "thread", "revision"]);
        need(id(s.viewer) && id(s.workspace) && id(s.thread) && id(s.revision) && typeof r.enabled === "boolean");
        const scope = Object.freeze({ viewer: s.viewer, workspace: s.workspace, thread: s.thread, revision: s.revision });
        const ids = new Set<string>(), names = new Set<string>();
        let total = 0;
        const commands = list(r.commands, LIMITS.commands).map(rawCommand => {
            const c = own(rawCommand, ["id", "name", "label", "description", "available", "reason", "args"]);
            need(id(c.id) && name(c.name) && !ids.has(c.id) && !names.has(c.name) && text(c.label, LIMITS.label) && !!c.label.trim() &&
                text(c.description, LIMITS.detail) && typeof c.available === "boolean" && text(c.reason, LIMITS.detail) && (c.available ? c.reason === "" : !!c.reason.trim()));
            ids.add(c.id);
            names.add(c.name);
            let optional = false;
            const argNames = new Set<string>();
            const args = list(c.args, LIMITS.args).map(rawArg => {
                const a = own(rawArg, ["name", "kind", "required", "choices"]);
                need(name(a.name) && !argNames.has(a.name) && (a.kind === "text" || a.kind === "integer" || a.kind === "choice") && typeof a.required === "boolean" && !(optional && a.required));
                argNames.add(a.name);
                optional ||= !a.required;
                const choiceIds = new Set<string>(), values = new Set<string>(), labels = new Set<string>();
                const choices = list(a.choices, LIMITS.choices).map(rawChoice => {
                    const x = own(rawChoice, ["id", "label", "value"]);
                    need(id(x.id) && !choiceIds.has(x.id) && text(x.label, LIMITS.label) && !!x.label.trim() && text(x.value, LIMITS.value) && !!x.value.trim() && !values.has(normalize(x.value)) && !labels.has(normalize(x.label)));
                    choiceIds.add(x.id);
                    values.add(normalize(x.value));
                    labels.add(normalize(x.label));
                    need(++total <= LIMITS.totalChoices);
                    return Object.freeze({ id: x.id, label: x.label, value: x.value });
                });
                need(a.kind === "choice" ? choices.length > 0 : choices.length === 0);
                return Object.freeze({ name: a.name, kind: a.kind, required: a.required, choices: Object.freeze(choices) });
            });
            return Object.freeze({ id: c.id, name: c.name, label: c.label, description: c.description, available: c.available, reason: c.reason, args: Object.freeze(args) });
        });
        return Object.freeze({ scope, enabled: r.enabled, draft: draftOf(r.draft), commands: Object.freeze(commands) });
    }
    catch {
        return null;
    }
}
const sameScope = (a: Scope, b: Scope) => a.viewer === b.viewer && a.workspace === b.workspace && a.thread === b.thread && a.revision === b.revision;
const sameDraft = (a: Draft, b: Draft) => a.text === b.text && a.selection.start === b.selection.start && a.selection.end === b.selection.end;
const same = (a: Snapshot, b: Snapshot) => JSON.stringify(a) === JSON.stringify(b);
const space = (c: string | undefined) => c === " " || c === "\t";
function fenced(before: string): boolean {
    let fence: {
        char: string;
        length: number;
    } | null = null;
    for (const line of before.split("\n")) {
        const m = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
        if (!m)
            continue;
        if (fence) {
            if (m[1][0] === fence.char && m[1].length >= fence.length && !m[2].trim())
                fence = null;
        }
        else
            fence = { char: m[1][0], length: m[1].length };
    }
    return fence !== null;
}
function tokens(line: string, start: number): Token[] | null {
    const result: Token[] = [];
    let i = start;
    while (i < line.length) {
        while (space(line[i]))
            i++;
        if (i === line.length)
            break;
        const begin = i;
        let quoted = false, closed = true;
        if (line[i] === '"') {
            quoted = true;
            closed = false;
            i++;
            while (i < line.length) {
                const ch = line[i++];
                if (ch === '"') {
                    closed = true;
                    break;
                }
                if (ch === "\\") {
                    if (line[i] !== '"' && line[i] !== "\\")
                        return null;
                    i++;
                }
            }
            if (closed && i < line.length && !space(line[i]))
                return null;
        }
        else {
            while (i < line.length && !space(line[i])) {
                const ch = line[i++];
                if (ch === '"' || ch === "'" || ch === "\\")
                    return null;
            }
        }
        result.push({ start: begin, end: i, quoted, closed });
        if (result.length > LIMITS.args + 1)
            return null;
    }
    return result;
}
function prefix(line: string, t: Token, caret: number): string | null {
    if (!t.quoted)
        return line.slice(t.start, caret);
    const raw = line.slice(t.start + 1, Math.min(caret, t.closed ? t.end - 1 : t.end));
    let value = "";
    for (let i = 0; i < raw.length; i++) {
        if (raw[i] === "\\") {
            if (i + 1 >= raw.length)
                return null;
            value += raw[++i];
        }
        else
            value += raw[i];
    }
    return value;
}
const usage = (cmd: Command) => "/" + cmd.name + cmd.args.map(a => " " + (a.required ? "<" : "[") + a.name + (a.kind === "text" ? "" : ":" + a.kind) + (a.required ? ">" : "]")).join("");
const key = (...parts: (string | number)[]) => JSON.stringify(parts);
const quote = (value: string) => /^[A-Za-z0-9._:-]+$/.test(value) ? value : '"' + value.replace(/["\\]/g, "\\$&") + '"';
function completion(s: Snapshot): Completion | null {
    const { text: body, selection } = s.draft;
    if (!s.enabled || selection.start !== selection.end)
        return null;
    const caret = selection.start, start = caret === 0 ? 0 : body.lastIndexOf("\n", caret - 1) + 1;
    const next = body.indexOf("\n", caret), end = next === -1 ? body.length : next;
    const line = body.slice(start, end), relative = caret - start;
    if (line.length > LIMITS.line || /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/u.test(line) || fenced(body.slice(0, start)))
        return null;
    const match = /^ {0,3}\//.exec(line);
    if (!match)
        return null;
    const slash = match[0].length - 1;
    let stop = slash + 1;
    while (stop < line.length && !space(line[stop]))
        stop++;
    const token = line.slice(slash + 1, stop);
    if (!/^[A-Za-z0-9-]{0,32}$/.test(token) || relative < slash + 1)
        return null;
    if (relative <= stop) {
        const query = normalize(line.slice(slash + 1, relative));
        const candidates = s.commands.filter(c => c.name.startsWith(query)).map(c => ({
            row: Object.freeze({ key: key("command", c.id), kind: "command" as const, label: c.label, usage: usage(c), description: c.description, available: c.available, reason: c.reason }),
            start: start + slash, end: start + stop, replacement: "/" + c.name, command: c, argumentIndex: null, choiceId: null
        }));
        return { candidates, hint: null };
    }
    const command = s.commands.find(c => c.name === normalize(token));
    if (!command?.available)
        return null;
    const parsed = tokens(line, stop);
    if (!parsed || parsed.some(t => !t.closed && relative !== t.end))
        return null;
    const active = parsed.find(t => relative >= t.start && relative <= t.end);
    const index = active ? parsed.indexOf(active) : parsed.filter(t => t.end < relative).length;
    const arg = command.args[index];
    if (!arg)
        return null;
    const query = active ? prefix(line, active, relative) : "";
    if (query === null)
        return null;
    const begin = start + (active?.start ?? relative), finish = start + (active?.end ?? relative);
    const candidates = arg.kind === "choice" ? arg.choices.filter(c => normalize(c.value).startsWith(normalize(query)) || normalize(c.label).startsWith(normalize(query))).map(c => ({
        row: Object.freeze({ key: key("choice", command.id, index, c.id), kind: "choice" as const, label: c.label, usage: quote(c.value), description: arg.name, available: true, reason: "" }),
        start: begin, end: finish, replacement: quote(c.value), command, argumentIndex: index, choiceId: c.id
    })) : [];
    return { candidates, hint: Object.freeze({ commandName: command.name, name: arg.name, kind: arg.kind, required: arg.required, index, total: command.args.length }) };
}
function replacement(s: Snapshot, c: Candidate): Draft | null {
    const current = s.draft.text;
    const hasSpace = space(current[c.end]);
    const insert = c.replacement + (hasSpace ? "" : " ");
    const next = current.slice(0, c.start) + insert + current.slice(c.end);
    if (next.length > LIMITS.draft)
        return null;
    const caret = c.start + insert.length + (hasSpace ? 1 : 0);
    try {
        return draftOf({ text: next, selection: { start: caret, end: caret } });
    }
    catch {
        return null;
    }
}
export function createSlashCompletion(host: Host) {
    let snapshot: Snapshot | null = null, connected = false, disposed = false, composing = false, dismissed = false, selectedKey: string | null = null, generation = 0;
    const listeners = new Set<(v: View) => void>();
    const read = () => { try {
        return validateSnapshot(host.current());
    }
    catch {
        return null;
    } };
    function close() { if (connected || snapshot)
        generation++; connected = false; snapshot = null; dismissed = false; selectedKey = null; }
    function sync(explicit = false) {
        if (disposed || !connected)
            return false;
        const fresh = read();
        if (!fresh || !fresh.enabled || (!explicit && snapshot && !sameScope(snapshot.scope, fresh.scope))) {
            close();
            return false;
        }
        if (!snapshot || !same(snapshot, fresh)) {
            snapshot = fresh;
            dismissed = false;
            selectedKey = null;
            generation++;
        }
        return true;
    }
    function view(): View {
        if (!sync() || !snapshot)
            return Object.freeze({ generation, scope: null, active: false, rows: Object.freeze([]), selectedKey: null, hint: null });
        const result = composing || dismissed ? null : completion(snapshot);
        const rows = result?.candidates.map(c => c.row) ?? [];
        if (!rows.some(r => r.key === selectedKey && r.available))
            selectedKey = rows.find(r => r.available)?.key ?? null;
        return Object.freeze({ generation, scope: snapshot.scope, active: !!result, rows: Object.freeze(rows), selectedKey, hint: result?.hint ?? null });
    }
    function notify() { const v = view(); for (const listener of listeners)
        listener(v); }
    function refresh() { if (disposed)
        return false; connected = true; snapshot = null; dismissed = false; selectedKey = null; const ok = sync(true); notify(); return ok && connected; }
    function disconnect() { close(); notify(); }
    function dismiss() { if (!dismissed)
        generation++; dismissed = true; selectedKey = null; notify(); }
    function setComposing(value: boolean) { if (disposed)
        return; if (composing !== value)
        generation++; composing = value; selectedKey = null; notify(); }
    function move(step: -1 | 1) {
        if (step !== -1 && step !== 1)
            return false;
        const available = view().rows.filter(r => r.available);
        if (!available.length)
            return false;
        const i = available.findIndex(r => r.key === selectedKey);
        selectedKey = available[(i + step + available.length) % available.length].key;
        notify();
        return true;
    }
    function rejectFresh(fresh: Snapshot | null, old: Snapshot) {
        if (!fresh || !fresh.enabled || !sameScope(fresh.scope, old.scope))
            close();
        else {
            snapshot = fresh;
            selectedKey = null;
            dismissed = false;
            generation++;
        }
        notify();
        return false;
    }
    function accept(proposal: Readonly<{
        key: string | null;
        generation: number;
    }>) {
        if (disposed || !connected || !snapshot || composing || dismissed || !proposal.key || proposal.generation !== generation)
            return false;
        const chosen = proposal.key;
        const old = snapshot;
        const candidate = completion(old)?.candidates.find(c => c.row.key === chosen && c.row.available);
        if (!candidate)
            return false;
        const fresh = read();
        if (!fresh || !same(old, fresh))
            return rejectFresh(fresh, old);
        const next = replacement(old, candidate);
        if (!next)
            return false;
        const final = read();
        if (!final || !same(old, final))
            return rejectFresh(final, old);
        let accepted = false;
        try {
            accepted = host.replaceDraft(Object.freeze({ scope: old.scope, before: old.draft, after: next, commandId: candidate.command.id, expectedCommand: candidate.command, argumentIndex: candidate.argumentIndex, choiceId: candidate.choiceId })) === true;
        }
        catch {
            accepted = false;
        }
        const actual = read();
        if (!actual || !actual.enabled || !sameScope(old.scope, actual.scope)) {
            close();
            notify();
            return false;
        }
        snapshot = actual;
        selectedKey = null;
        generation++;
        dismissed = !accepted || !sameDraft(actual.draft, next);
        notify();
        return accepted && sameDraft(actual.draft, next);
    }
    return { view, refresh, disconnect, dismiss, move, accept, setComposing,
        subscribe(fn: (v: View) => void) { if (disposed)
            return () => { }; listeners.add(fn); fn(view()); return () => { listeners.delete(fn); }; },
        dispose() { disposed = true; close(); listeners.clear(); }
    };
}
