import { describe, expect, it } from "vitest";
import { discoverSystems } from "./discovery";
import { isCurrent, openSession, syncSession } from "./session";
import { referenceRaw } from "./test-fixtures";

function files(mutateSystem?: (raw: any) => void, scenarios?: unknown) {
  const raw = referenceRaw();
  mutateSystem?.(raw);
  return discoverSystems({
    "ref/system.json": JSON.stringify(raw),
    "ref/scenarios.json": JSON.stringify(
      scenarios ?? {
        scenarios: [
          { name: "first", input: { amount: 100 }, expect: { outcome: { result: "accepted" } } },
          { name: "second", input: { amount: 200 }, expect: { outcome: { result: "accepted" } } },
        ],
      },
    ),
  })[0]!;
}

describe("session lifecycle", () => {
  it("opens on the first scenario", () => {
    const session = openSession(files())!;
    expect(session.scenarioName).toBe("first");
    expect(session.config.inputs.amount).toEqual({ mode: "value", text: "100" });
  });

  it("is unchanged when the revision is unchanged", () => {
    const entry = files();
    const session = openSession(entry);
    expect(syncSession(session, entry).session).toBe(session);
    expect(isCurrent(session, entry)).toBe(true);
  });

  it("reconciles on change and announces it", () => {
    const session = openSession(files())!;
    const changed = files((raw) => (raw.nodes[0].label = "Receive payment"));
    expect(isCurrent(session, changed)).toBe(false);
    const { session: next, notices } = syncSession(session, changed);
    expect(isCurrent(next, changed)).toBe(true);
    expect(next!.system.nodes[0]!.label).toBe("Receive payment");
    expect(notices[0]!.message).toMatch(/updated on disk/);
  });

  it("keeps the last valid definition while the file is invalid, but is not current", () => {
    const session = openSession(files())!;
    const broken = discoverSystems({ "ref/system.json": "{ broken" })[0]!;
    const { session: kept } = syncSession(session, broken);
    expect(kept).toBe(session);
    expect(isCurrent(kept, broken)).toBe(false);
  });

  it("recovers when the file becomes valid again", () => {
    const session = openSession(files())!;
    const broken = discoverSystems({ "ref/system.json": "{ broken" })[0]!;
    const recovered = files((raw) => (raw.input.amount.default = 1));
    const afterBroken = syncSession(session, broken).session;
    const { session: next } = syncSession(afterBroken, recovered);
    expect(isCurrent(next, recovered)).toBe(true);
  });

  it("falls back to the first scenario and discards overrides when the selected scenario disappears", () => {
    const entry = files();
    const session = { ...openSession(entry)!, scenarioName: "second" };
    session.config = { ...session.config, inputs: { ...session.config.inputs, amount: { mode: "value", text: "5" } } };
    const without = files(undefined, { scenarios: [{ name: "first", input: { amount: 100 }, expect: { outcome: { result: "accepted" } } }] });
    const { session: next, notices } = syncSession(session, without);
    expect(next!.scenarioName).toBe("first");
    expect(next!.config).toEqual(next!.baseline);
    expect(notices.some((n) => n.kind === "discarded" && /"second" no longer exists/.test(n.message))).toBe(true);
    expect(notices.some((n) => /Reloaded from scenario file/.test(n.message))).toBe(false);
  });

  it("opens a fresh session when another system is selected", () => {
    const session = openSession(files())!;
    const other = discoverSystems({ "other/system.json": JSON.stringify(referenceRaw()) })[0]!;
    expect(syncSession(session, other).session!.dir).toBe("other");
  });
});
