import { test } from "node:test";
import assert from "node:assert/strict";
import {isDeepStrictEqual} from "node:util";
import { handleSendKey } from "../composer/model.ts";
import type { Draft, Snapshot, Host, Command, EditRequest, createSlashCompletion } from "./model.ts";
const scope = { viewer: "fixture-viewer", workspace: "fixture-workspace", thread: "fixture-thread", revision: "rev-1" };
const commands: readonly Command[] = [
    { id: "sum", name: "summarize", label: "Summarize", description: "Summarize selected context", available: true, reason: "", args: [{ name: "topic", kind: "text", required: true, choices: [] }] },
    { id: "route", name: "route", label: "Route", description: "Choose a presentation format", available: true, reason: "", args: [
            { name: "format", kind: "choice", required: true, choices: [{ id: "table", value: "table", label: "Table" }, { id: "hi", value: "हिंदी 😊", label: "हिंदी" }, { id: "quoted", value: 'A "note" \\ draft', label: "Quoted value" }] },
            { name: "count", kind: "integer", required: false, choices: [] }
        ] },
    { id: "review", name: "review", label: "Review", description: "Review available material", available: true, reason: "", args: [] },
    { id: "restricted", name: "report", label: "Report", description: "Unavailable context", available: false, reason: "Select a report first", args: [] },
];
const draft = (text: string, caret = text.length, end = caret): Draft => ({ text, selection: { start: caret, end } });
function fixture(text: string, caret = text.length, end = caret) {
    let current: Snapshot | null = { scope, enabled: true, draft: draft(text, caret, end), commands };
    const calls: EditRequest[] = [];
    const host: Host = {
        current: () => current,
        replaceDraft: (request) => {
            calls.push(request);
            if (!current || !current.enabled || JSON.stringify(current.scope) !== JSON.stringify(request.scope) ||
                JSON.stringify(current.draft) !== JSON.stringify(request.before) ||
                !current.commands.some(c => c.available && isDeepStrictEqual(c, request.expectedCommand)))
                return false;
            current = { ...current, draft: request.after };
            return true;
        }
    };
    return { host, calls, get: () => current!, set: (next: Snapshot | null) => { current = next; }, text: (value: string, at = value.length, to = at) => { if (current)
            current = { ...current, draft: draft(value, at, to) }; } };
}
async function setup(text: string, caret = text.length, end = caret) {
    const f = fixture(text, caret, end), { createSlashCompletion } = await import("./model.ts");
    const c = createSlashCompletion(f.host);
    c.refresh();
    return { f, c };
}
type Controller = ReturnType<typeof createSlashCompletion>;
const row = (c: Controller, label: string) => c.view().rows.find(r => r.label === label)?.key ?? assert.fail("missing row " + label);
const choice = (c: Controller, label?: string) => { const v = c.view(); return { key: label === undefined ? v.selectedKey : v.rows.find(r => r.label === label)?.key ?? assert.fail("missing row " + label), generation: v.generation }; };
const choose = (c: Controller, label?: string) => c.accept(choice(c, label));
test("selected command replaces only active slash token, preserves suffix, Unicode and caret; never sends", async () => {
    assert.equal(handleSendKey("enter", { key: "Enter", shift: false, ctrl: false, alt: false, meta: false, composing: false, repeat: false, mac: false }), "submit");
    const text = "पूर्व 😊\n  /sumzz existing\nKeep this line";
    const { f, c } = await setup(text, text.indexOf("sum") + 3);
    assert.equal(c.view().rows.length, 1);
    assert.match(c.view().rows[0].usage, /<topic>/);
    assert.equal(choose(c, "Summarize"), true);
    const expected = "पूर्व 😊\n  /summarize existing\nKeep this line";
    assert.deepEqual(f.get().draft, draft(expected, expected.indexOf("existing")));
    assert.equal(f.calls.length, 1);
    assert.equal(f.calls[0].commandId, "sum");
    assert.ok(Object.isFrozen(f.calls[0].after));
    assert.equal(c.view().hint?.name, "topic");
    assert.equal(c.view().rows.length, 0);
});
test("literal visible prefix, stable ids and disabled rows excluded from keyboard choice", async () => {
    const { f, c } = await setup("/r");
    assert.deepEqual(c.view().rows.map(r => [r.label, r.available]), [["Route", true], ["Review", true], ["Report", false]]);
    assert.equal(c.view().selectedKey, row(c, "Route"));
    assert.equal(c.move(1), true);
    assert.equal(c.view().selectedKey, row(c, "Review"));
    assert.equal(c.move(1), true);
    assert.equal(c.view().selectedKey, row(c, "Route"));
    assert.equal(choose(c, "Report"), false);
    assert.equal(f.calls.length, 0);
    assert.equal(choose(c), true);
    assert.equal(f.get().draft.text, "/route ");
    assert.deepEqual(c.view().rows.map(r => r.label), ["Table", "हिंदी", "Quoted value"]);
});
test("no suggestion in literal text, paths, code fences, ambiguous tokens or noncollapsed selections", async () => {
    const { f, c } = await setup("/s");
    for (const text of ["prefix /s", "https://example.invalid", "/usr/local", "//route", "\\/route", "    /route", "\`\`\`ts\n/route", "~~~\n/route", "/route a\"b", "x".repeat(513) + "/r"]) {
        f.text(text);
        assert.equal(c.view().active, false, text);
        assert.equal(choose(c), false);
    }
    f.text("/route", 2, 4);
    assert.equal(c.view().active, false);
    f.text("😊\n/route", 1);
    assert.equal(c.view().active, false);
    f.text("\`\`\`js\ncode\n\`\`\`\n/s");
    assert.equal(c.view().active, false);
    c.refresh();
    assert.equal(c.view().active, true);
    assert.equal(f.calls.length, 0);
});
test("ordered argument hints and literal choice completion preserve following args and escape exact values", async () => {
    const { f, c } = await setup("/route ह 9", 8);
    assert.equal(c.view().hint?.name, "format");
    assert.equal(c.view().hint?.required, true);
    assert.deepEqual(c.view().rows.map(r => r.label), ["हिंदी"]);
    assert.equal(choose(c, "हिंदी"), true);
    const expected = '/route "हिंदी 😊" 9';
    assert.deepEqual(f.get().draft, draft(expected, expected.lastIndexOf("9")));
    assert.equal(c.view().hint?.name, "count");
    assert.equal(c.view().hint?.kind, "integer");
    assert.equal(c.view().hint?.required, false);
    assert.equal(c.view().rows.length, 0);
    f.text('/route "A');
    assert.equal(c.view().rows[0].label, "Quoted value");
    assert.equal(choose(c), true);
    assert.equal(f.get().draft.text, '/route "A \\"note\\" \\\\ draft" ');
    assert.equal(c.view().hint?.name, "count");
});
test("text and integer hints do not insert or dispatch, unknown exact command has no arguments", async () => {
    const { f, c } = await setup("/summarize ");
    assert.equal(c.view().hint?.kind, "text");
    assert.equal(c.view().hint?.name, "topic");
    assert.equal(choose(c), false);
    f.text("/route table ");
    assert.equal(c.view().hint?.kind, "integer");
    assert.equal(choose(c), false);
    f.text("/route table 7 extra");
    assert.equal(c.view().active, false);
    f.text("/unknown ");
    assert.equal(c.view().active, false);
    assert.equal(f.calls.length, 0);
});
test("a stale shown row cannot mutate changed text, caret, disabled context or command descriptors", async () => {
    const { f, c } = await setup("/s");
    const id = choice(c, "Summarize");
    f.text("/r");
    assert.equal(c.accept(id), false);
    assert.equal(f.calls.length, 0);
    const displayed = choice(c, "Route");
    f.text("/r", 1);
    assert.equal(c.accept(displayed), false);
    assert.equal(f.calls.length, 0);
    f.text("/r");
    const stale = choice(c, "Route");
    f.set({ ...f.get(), commands: commands.filter(v => v.id !== "route") });
    assert.equal(c.accept(stale), false);
    assert.equal(f.calls.length, 0);
    assert.ok(c.view().rows.every(r => r.label !== "Route"));
    f.set({ ...f.get(), enabled: false });
    assert.equal(c.view().active, false);
    assert.equal(choose(c), false);
    assert.equal(f.calls.length, 0);
});
test("revoked or changed scope latches closed until explicit authorized refresh", async () => {
    const { f, c } = await setup("/r");
    const before = choice(c, "Route");
    f.set({ ...f.get(), scope: { ...scope, thread: "different", revision: "rev-2" } });
    assert.equal(c.accept(before), false);
    assert.equal(c.view().active, false);
    assert.equal(f.calls.length, 0);
    c.refresh();
    assert.equal(c.view().active, true);
    f.set(null);
    assert.equal(c.view().active, false);
    assert.equal(choose(c), false);
    f.set({ scope, commands, enabled: true, draft: draft("/r") });
    assert.equal(c.view().active, false);
    c.refresh();
    assert.equal(c.view().active, true);
    c.disconnect();
    assert.equal(c.view().active, false);
});
test("strict shape and independent bounded identities reject ambiguity, hidden fields and accessors before showing rows", async () => {
    const { f, c } = await setup("/r");
    const good = f.get();
    let reads = 0;
    const lazy = Object.defineProperty({ ...commands[0] }, "name", { get() { reads++; return "summarize"; } });
    for (const invalid of [
        [...commands, { ...commands[0], id: "other" }], [...commands, { ...commands[0], name: "newname" }],
        [{ ...commands[1], args: [...commands[1].args, { ...commands[1].args[0], name: "other", required: true }] }],
        [{ ...commands[1], args: [{ ...commands[1].args[0], choices: [...commands[1].args[0].choices, { ...commands[1].args[0].choices[0], id: "dup" }] }] }],
        [{ ...commands[1], args: [{ ...commands[1].args[0], choices: [...commands[1].args[0].choices, { id: "same-label", label: "TABLE", value: "different" }] }] }],
        [{ ...commands[0], hidden: true }], [lazy], Array(65).fill(commands[0]), Array(1000000), [...commands, , commands[1]],
        [{ ...commands[1], args: [{ ...commands[1].args[0], choices: [{ id: "x", label: "bad", value: "bad\nvalue" }] }] }],
        [{ ...commands[1], args: [{ ...commands[1].args[0], choices: [{ id: "x", label: "bad\u202e", value: "a" }] }] }],
    ]) {
        f.set({ ...good, commands: invalid as readonly Command[] });
        c.refresh();
        assert.equal(c.view().active, false);
        assert.equal(c.view().rows.length, 0);
    }
    assert.equal(reads, 0);
    assert.equal(f.calls.length, 0);
});
test("composition and Escape do not mutate input, same dismissed context stays closed until edit", async () => {
    const { f, c } = await setup("/r");
    const id = choice(c, "Route");
    c.setComposing(true);
    assert.equal(c.view().active, false);
    assert.equal(c.accept(id), false);
    c.setComposing(false);
    assert.equal(c.view().active, true);
    c.dismiss();
    assert.equal(c.view().active, false);
    assert.equal(c.view().active, false);
    assert.equal(choose(c), false);
    f.text("/ro");
    assert.equal(c.view().active, true);
    assert.equal(choose(c), true);
    assert.equal(f.calls.length, 1);
});
test("fresh second read detects authority changes at selection and host CAS refuses without retry", async () => {
    const { createSlashCompletion } = await import("./model.ts");
    const f = fixture("/r"), base = f.host;
    let armed = false, reads = 0;
    const model = createSlashCompletion({ current: () => {
            if (armed && ++reads === 2)
                return { ...f.get(), scope: { ...scope, revision: "rev-2" } };
            return base.current();
        }, replaceDraft: base.replaceDraft });
    model.refresh();
    const k = choice(model, "Route");
    armed = true;
    assert.equal(model.accept(k), false);
    assert.equal(f.calls.length, 0);
    let rejected = 0;
    const refused = createSlashCompletion({ current: base.current, replaceDraft: () => { rejected++; return false; } });
    refused.refresh();
    assert.equal(choose(refused), false);
    assert.equal(rejected, 1);
    assert.equal(f.get().draft.text, "/r");
});
test("bounded text replacement never splits surrogate or truncates existing suffix", async () => {
    const { f, c } = await setup("/r" + " ".repeat(31998), 2);
    assert.equal(c.view().active, false);
    f.text("a".repeat(31990) + "\n/s", 31993);
    const key = choice(c, "Summarize");
    assert.equal(c.accept(key), false);
    assert.equal(f.calls.length, 0);
    f.text("\ud800\n/r");
    assert.equal(c.view().active, false);
});
test("an old presentation stamp cannot insert a still-present ID after refresh or changed data", async () => {
    const { f, c } = await setup("/r");
    const old = choice(c, "Route");
    f.text("/ro");
    assert.equal(c.view().rows[0].label, "Route");
    assert.equal(c.accept(old), false);
    assert.equal(f.calls.length, 0);
    const changed = choice(c, "Route");
    c.refresh();
    assert.equal(c.accept(changed), false);
    const revoked = choice(c, "Route");
    c.setComposing(true);
    c.setComposing(false);
    assert.equal(c.accept(revoked), false);
    assert.equal(f.calls.length, 0);
    assert.equal(choose(c, "Route"), true);
});
test("the atomic host boundary receives the exact immutable command and rejects a same-ID descriptor race", async () => {
    const { createSlashCompletion } = await import("./model.ts");
    const f = fixture("/route ta");
    const model = createSlashCompletion({ current: f.host.current, replaceDraft: request => {
            assert.ok(Object.isFrozen(request.expectedCommand));
            assert.ok(Object.isFrozen(request.expectedCommand.args[0].choices[0]));
            assert.equal(request.expectedCommand.args[0].choices[0].value, "table");
            f.set({ ...f.get(), commands: commands.map(c => c.id === "route" ? { ...c, args: [{ ...c.args[0], choices: c.args[0].choices.map(v => v.id === "table" ? { ...v, value: "grid" } : v) }, c.args[1]] } : c) });
            return f.host.replaceDraft(request);
        } });
    model.refresh();
    assert.equal(choose(model, "Table"), false);
    assert.equal(f.calls.length, 1);
    assert.equal(f.get().draft.text, "/route ta");
    assert.equal(model.view().active, false);
});
test("an interior caret in an unterminated quote cannot erase the unseen suffix", async () => {
    const text = '/route "Ta preserve this';
    const { f, c } = await setup(text, '/route "Ta'.length);
    assert.equal(c.view().active, false);
    assert.equal(choose(c), false);
    assert.deepEqual(f.get().draft, draft(text, '/route "Ta'.length));
    assert.equal(f.calls.length, 0);
    f.text('/route "Ta\nsecond line', '/route "Ta'.length);
    assert.equal(choose(c, "Table"), true);
    assert.equal(f.get().draft.text, "/route table \nsecond line");
});
test("directional marks and Unicode line separators cannot enter displayed definitions or active syntax", async () => {
    const { f, c } = await setup("/r");
    const good = f.get();
    for (const mark of ["\u061c", "\u200e", "\u200f", "\u2028", "\u2029"]) {
        f.set({ ...good, commands: [{ ...commands[0], label: "Visible" + mark }] });
        c.refresh();
        assert.equal(c.view().active, false);
        f.set({ ...good, commands: [{ ...commands[1], args: [{ ...commands[1].args[0], choices: [{ id: "bad", label: "Safe", value: "value" + mark }] }] }] });
        c.refresh();
        assert.equal(c.view().active, false);
        f.set(good);
        c.refresh();
        f.text("/route " + mark);
        assert.equal(c.view().active, false);
    }
    assert.equal(f.calls.length, 0);
});
