import test from "node:test";
import assert from "node:assert/strict";
import { createState, paths, selectPath, openWorkspace, backToSetup, selectRoom, setStatus, setDraft, sendDraft,
  decide, fixtureApproval, setTheme, budgetStatus, money, usage } from "../shell-state.mjs";
const workspace = () => openWorkspace(selectPath(createState(), "local"));
const approve = { id: fixtureApproval.id, version: fixtureApproval.version, decision: "approve" };

test("D-001: all three setup paths navigate forward and back, no invalid path", () => {
  const initial = createState();
  assert.equal(openWorkspace(initial), initial);
  assert.equal(selectPath(initial, "unsupported"), initial);
  for (const path of paths) {
    const selected = selectPath(initial, path.id);
    assert.equal(selected.screen, "path");
    assert.equal(selected.mode, path.id);
    assert.equal(openWorkspace(selected).screen, "workspace");
    assert.equal(backToSetup(selected).mode, null);
  }
});
test("drafts stay scoped to a room and are kept across status changes", () => {
  let s = setDraft(workspace(), "One draft");
  s = selectRoom(s, "atlas");
  s = setDraft(s, "Separate draft");
  assert.equal(selectRoom(s, "studio").drafts.studio, "One draft");
  assert.equal(setStatus(s, "offline").drafts.atlas, "Separate draft");
  assert.equal(selectRoom(s, "__proto__"), s);
  assert.equal(setDraft(s, "x".repeat(20001)), s);
});
test("offline and unavailable states do not enqueue sends or decisions", () => {
  for (const status of ["loading", "offline", "error", "restricted", "empty"]) {
    const s = setStatus(setDraft(workspace(), "Draft"), status);
    assert.equal(sendDraft(s), s);
    assert.equal(decide(s, approve), s);
  }
});
test("send appends one local message and consumes the draft, not a provider response", () => {
  const s = sendDraft(setDraft(workspace(), "<img src=x onerror=alert(1)>"));
  assert.equal(s.drafts.studio, "");
  assert.equal(s.messages.studio.at(-1).text, "<img src=x onerror=alert(1)>");
  assert.equal(s.messages.studio.at(-1).local, true);
  assert.equal(sendDraft(s), s);
});
test("first valid preview decision wins; invalid ID, version and scope fail closed", () => {
  const s = workspace();
  assert.equal(decide(s, { ...approve, id: "wrong-id" }), s);
  assert.equal(decide(s, { ...approve, version: approve.version + 1 }), s);
  assert.equal(decide(s, { ...approve, decision: "always" }), s);
  const otherRoom = selectRoom(s, "atlas");
  assert.equal(decide(otherRoom, approve), otherRoom);
  const approved = decide(s, approve);
  assert.equal(approved.approval.status, "approved");
  assert.equal(approved.approval.version, 2);
  assert.equal(decide(approved, approve), approved);
  const denied = decide(s, { ...approve, decision: "deny" });
  assert.equal(denied.approval.status, "denied");
  assert.equal(decide(denied, { ...approve, version: 2 }), denied);
  assert.equal(createState().approval.status, "pending");
});
test("usage calculates exact included spend less reservations without floating money", () => {
  assert.deepEqual(budgetStatus(usage.weekly), { remaining: 925000, committed: 325000, exhausted: false, percent: 26 });
  assert.equal(budgetStatus({ includedMicros: 25, usedMicros: 24, heldMicros: 2 }).remaining, 0);
  assert.equal(budgetStatus({ includedMicros: 0, usedMicros: 0, heldMicros: 0 }).percent, 100);
  assert.throws(() => budgetStatus({ includedMicros: -1, usedMicros: 0, heldMicros: 0 }), TypeError);
  assert.throws(() => budgetStatus({ includedMicros: 0, usedMicros: 0.5, heldMicros: 0 }), TypeError);
  assert.equal(money(45000), "$0.045");
});
test("theme values are restricted to the three choices", () => {
  const s = createState();
  for (const theme of ["light", "dark", "system"]) assert.equal(setTheme(s, theme).theme, theme);
  assert.equal(setTheme(s, "unsupported"), s);
});
