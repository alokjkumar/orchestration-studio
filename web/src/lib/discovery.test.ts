import { describe, expect, it } from "vitest";
import { discoverSystems, parseJson } from "./discovery";
import { referencePresentation, referenceRaw, referenceText } from "./test-fixtures";

const scenarios = JSON.stringify({
  scenarios: [{ name: "happy", input: { amount: 100 }, expect: { outcome: { result: "accepted" } } }],
});

describe("discoverSystems", () => {
  it("groups files by directory and sorts by directory name", () => {
    const entries = discoverSystems({
      "zeta/system.json": referenceText(),
      "alpha/system.json": referenceText(),
      "alpha/scenarios.json": scenarios,
    });
    expect(entries.map((e) => e.dir)).toEqual(["alpha", "zeta"]);
    expect(entries[0]!.name).toBe(referenceRaw().name);
    expect(entries[0]!.system).not.toBeNull();
    expect(entries[0]!.scenarios.map((s) => s.name)).toEqual(["happy"]);
  });

  it("lists a system without scenarios.json and explains it", () => {
    const [entry] = discoverSystems({ "solo/system.json": referenceText() });
    expect(entry!.system).not.toBeNull();
    expect(entry!.scenarios).toEqual([]);
    expect(entry!.scenarioProblems[0]?.message).toMatch(/No scenarios\.json/);
  });

  it("ignores a directory with only scenarios.json", () => {
    expect(discoverSystems({ "half/scenarios.json": scenarios })).toEqual([]);
  });

  it("reports invalid JSON with a line number and keeps the system listed", () => {
    const [entry] = discoverSystems({ "broken/system.json": '{\n  "id": "x",\n  oops\n}' });
    expect(entry!.dir).toBe("broken");
    expect(entry!.system).toBeNull();
    expect(entry!.systemProblems[0]?.message).toMatch(/line 3/);
  });

  it("reports schema errors with their paths", () => {
    const raw = referenceRaw();
    raw.nodes[1].condition.op = "contains";
    const [entry] = discoverSystems({ "bad/system.json": JSON.stringify(raw) });
    expect(entry!.system).toBeNull();
    expect(entry!.definition).toBeTruthy();
    expect(entry!.systemProblems.map((p) => p.path)).toContain("nodes[1].condition.op");
  });

  it("reports invalid scenarios without blocking the system", () => {
    const [entry] = discoverSystems({
      "s/system.json": referenceText(),
      "s/scenarios.json": JSON.stringify({ scenarios: [{ name: "x", expect: { outcome: { result: "nope" } } }] }),
    });
    expect(entry!.system).not.toBeNull();
    expect(entry!.scenarioProblems[0]?.message).toMatch(/no outcome node produces result "nope"/);
  });

  it("picks up a newly added directory and drops a removed one", () => {
    const before = discoverSystems({ "a/system.json": referenceText() });
    const after = discoverSystems({ "a/system.json": referenceText(), "b/system.json": referenceText() });
    expect(before.map((e) => e.dir)).toEqual(["a"]);
    expect(after.map((e) => e.dir)).toEqual(["a", "b"]);
    expect(discoverSystems({ "b/system.json": referenceText() }).map((e) => e.dir)).toEqual(["b"]);
  });

  it("changes the revision only when content changes", () => {
    const one = discoverSystems({ "a/system.json": referenceText(), "a/scenarios.json": scenarios })[0]!;
    const same = discoverSystems({ "a/system.json": referenceText(), "a/scenarios.json": scenarios })[0]!;
    const edited = discoverSystems({ "a/system.json": referenceText(), "a/scenarios.json": scenarios + " " })[0]!;
    expect(same.revision).toBe(one.revision);
    expect(edited.revision).not.toBe(one.revision);
  });
});

describe("parseJson", () => {
  it("locates errors by line and column", () => {
    const result = parseJson('{\n "a": 1,\n}');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toMatch(/line 3/);
  });
});

describe("discoverSystems: presentation.json", () => {
  const base = { "ref/system.json": referenceText(), "ref/scenarios.json": scenarios };
  const presentation = JSON.stringify(referencePresentation());

  it("validates subprocesses against the definition", () => {
    const [entry] = discoverSystems({ ...base, "ref/presentation.json": presentation });
    expect(entry!.subprocesses.map((s) => s.id)).toEqual(["validate", "funds", "compliance", "settle"]);
    expect(entry!.presentationProblems).toEqual([]);
  });

  it("is optional", () => {
    const [entry] = discoverSystems(base);
    expect(entry!.subprocesses).toEqual([]);
    expect(entry!.presentationProblems).toEqual([]);
  });

  it("is excluded from the revision, so grouping edits never touch the session", () => {
    const [plain] = discoverSystems(base);
    const [grouped] = discoverSystems({ ...base, "ref/presentation.json": presentation });
    expect(grouped!.revision).toBe(plain!.revision);
    expect(grouped!.system).toEqual(plain!.system);
  });

  it("reports malformed JSON without blocking the system or its scenarios", () => {
    const [entry] = discoverSystems({ ...base, "ref/presentation.json": "{ oops" });
    expect(entry!.system).not.toBeNull();
    expect(entry!.scenarios).toHaveLength(1);
    expect(entry!.presentationProblems[0]).toMatchObject({ file: "presentation.json", path: "(file)" });
    expect(entry!.subprocesses).toEqual([]);
  });

  it("reports an invalid group with its location and keeps the valid ones", () => {
    const raw = referencePresentation();
    raw.subprocesses[1].nodes.push("ghost");
    const [entry] = discoverSystems({ ...base, "ref/presentation.json": JSON.stringify(raw) });
    expect(entry!.subprocesses.map((s) => s.id)).toEqual(["validate", "compliance", "settle"]);
    expect(entry!.presentationProblems).toEqual([
      { file: "presentation.json", path: "subprocesses[1] (funds).nodes[4]", message: 'unknown node "ghost" (not in system.json)' },
    ]);
  });
});
