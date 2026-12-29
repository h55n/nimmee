import test from "node:test";
import assert from "node:assert/strict";
import {
  createState, openWorkspace, selectPath, backToSetup, selectRoom,
  setDraft, sendDraft, decide, setTheme,
} from "../shell-state.mjs";

const open = (s, path) => openWorkspace(selectPath(s, path));
const approval = state => ({ id: state.approval.id, version: state.approval.version, decision: "approve" });
const initial = () => open(createState(), "local");

test("approval is valid one millisecond before expiry and refused at and after expiry", () => {
  const state = initial();
  const expiresAt = Date.parse(state.approval.expires);
  assert.equal(decide(state, approval(state), expiresAt - 1).approval.status, "approved");
  assert.strictEqual(decide(state, approval(state), expiresAt), state);
  assert.strictEqual(decide(state, { ...approval(state), decision: "deny" }, expiresAt + 1), state);
});

test("local, managed and existing-server previews discard previous messages, drafts and decisions", () => {
  let state = setTheme(initial(), "dark");
  for (const path of ["hosted", "server", "local"]) {
    state = sendDraft(setDraft(state, "Synthetic previous workspace message"));
    state = decide(state, approval(state), Date.parse(state.approval.expires) - 1);
    assert.equal(state.approval.status, "approved");
    state = setDraft(selectRoom(state, "atlas"), "Synthetic previous workspace draft");
    const closed = backToSetup(state);
    assert.equal(closed.theme, "dark");
    assert.equal(closed.drafts.atlas, "");
    assert.ok(!closed.messages.studio.some(x => x.local));
    state = open(closed, path);
    assert.equal(state.roomId, "studio");
    assert.equal(state.status, "ready");
    assert.equal(state.theme, "dark");
    assert.equal(state.approval.status, "pending");
    assert.deepEqual(state.drafts, { studio: "", atlas: "", iris: "" });
    assert.ok(!state.messages.studio.some(x => x.local));
  }
});

test("stale decision from an old workspace cannot mutate a new session even with a matching version", () => {
  const prior = initial();
  const captured = approval(prior);
  const live = open(backToSetup(prior), "hosted");
  const validTime = Date.parse(live.approval.expires) - 1;
  assert.equal(captured.version, live.approval.version);
  assert.strictEqual(decide(live, captured, validTime), live);
  assert.notEqual(live.approval.id, captured.id);
  assert.equal(decide(live, approval(live), validTime).approval.status, "approved");
  const sameMode = open(backToSetup(live), "hosted");
  assert.strictEqual(decide(sameMode, approval(live), validTime), sameMode);
});
