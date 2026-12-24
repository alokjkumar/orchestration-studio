/**
 * The selected system, and its session, are unaffected by changes to other systems; only the
 * disappearance of the selected system changes the selection, with a notice.
 */
import { describe, expect, it } from "vitest";
import { discoverSystems } from "./discovery";
import type { RawFiles } from "./store";
import { resolveSelection } from "./selection";
import { openSession, syncSession, withConfig } from "./session";
import { referenceRaw, referenceText } from "./test-fixtures";

const scenarios = (name: string) => JSON.stringify({ scenarios: [{ name, input: { amount: 100 }, expect: { outcome: { result: "accepted" } } }] });
const named = (name: string) => JSON.stringify({ ...referenceRaw(), name });

/** Follows the interface: resolve the selection for each snapshot, then sync the session to it. */
function follow(snapshots: RawFiles[], initialDir: string | null = null) {
  let dir = initialDir;
  let session = null as ReturnType<typeof openSession>;
  const steps = [];
  for (const files of snapshots) {
    const entries = discoverSystems(files);
    const selection = resolveSelection(dir, entries);
    dir = selection.dir;
    const entry = entries.find((e) => e.dir === dir);
    const before = session;
    session = syncSession(session, entry).session;
    steps.push({ dir, notice: selection.notice, session, sameSession: before !== null && session === before });
  }
  return steps;
}

describe("resolveSelection", () => {
  const entries = discoverSystems({ "beta/system.json": named("Beta"), "delta/system.json": named("Delta") });

  it("shows the first system when nothing is chosen, and keeps a valid choice", () => {
    expect(resolveSelection(null, entries)).toEqual({ dir: "beta", notice: null });
    expect(resolveSelection("delta", entries)).toEqual({ dir: "delta", notice: null });
  });

  it("keeps the choice while there are no systems", () => {
    expect(resolveSelection("delta", [])).toEqual({ dir: "delta", notice: null });
    expect(resolveSelection(null, [])).toEqual({ dir: null, notice: null });
  });

  it("falls back to the first remaining system, with a notice, when the selected one disappears", () => {
    const selection = resolveSelection("gone", entries);
    expect(selection.dir).toBe("beta");
    expect(selection.notice).toEqual({ kind: "discarded", message: 'System "gone" is no longer in systems/; showing "Beta" instead.' });
  });
});

describe("the selected system and its session, as other systems change", () => {
  const base: RawFiles = { "middle/system.json": referenceText(), "middle/scenarios.json": scenarios("happy") };

  it("is not replaced by a system added later whose name sorts first (no explicit choice)", () => {
    const steps = follow([base, { ...base, "aaa-new/system.json": named("Added") }]);
    expect(steps.map((s) => s.dir)).toEqual(["middle", "middle"]);
    expect(steps[1]!.sameSession).toBe(true);
    expect(steps[1]!.notice).toBeNull();
  });

  it("keeps the same session when unrelated systems are added, modified and removed", () => {
    const withOther = { ...base, "other/system.json": named("Other") };
    const steps = follow([base, withOther, { ...withOther, "other/system.json": named("Other, renamed") }, base]);
    expect(steps.map((s) => s.dir)).toEqual(["middle", "middle", "middle", "middle"]);
    expect(steps.slice(1).every((s) => s.sameSession)).toBe(true);
    expect(steps.every((s) => s.notice === null)).toBe(true);
  });

  it("keeps the user's run configuration while other systems change", () => {
    const opened = openSession(discoverSystems(base)[0]!)!;
    const edited = withConfig(opened, { ...opened.config, inputs: { ...opened.config.inputs, amount: { mode: "value", text: "4242" } } });
    expect(edited).not.toBe(opened);
    const next = discoverSystems({ ...base, "aaa-new/system.json": named("Added") });
    const selection = resolveSelection("middle", next);
    const synced = syncSession(edited, next.find((e) => e.dir === selection.dir)).session;
    expect(synced).toBe(edited);
    expect(synced?.config.inputs.amount).toEqual({ mode: "value", text: "4242" });
  });

  it("honours an explicit choice (e.g. from the URL) over directory order", () => {
    const steps = follow([{ ...base, "zeta/system.json": named("Zeta") }, { ...base, "zeta/system.json": named("Zeta"), "aaa/system.json": named("A") }], "zeta");
    expect(steps.map((s) => s.dir)).toEqual(["zeta", "zeta"]);
  });

  it("falls back with a notice, and a new session, only when the selected system is removed", () => {
    const steps = follow([{ ...base, "other/system.json": named("Other") }, { "other/system.json": named("Other") }], "middle");
    expect(steps[1]!.dir).toBe("other");
    expect(steps[1]!.notice?.message).toMatch(/"middle" is no longer in systems\/; showing "Other" instead/);
    expect(steps[1]!.session?.dir).toBe("other");
  });

  it("keeps the selection while the selected system is briefly invalid", () => {
    const steps = follow([{ ...base, "aaa/system.json": named("A") }, { ...base, "aaa/system.json": named("A"), "middle/system.json": "{ broken" }], "middle");
    expect(steps.map((s) => s.dir)).toEqual(["middle", "middle"]);
    expect(steps[1]!.notice).toBeNull();
  });
});
