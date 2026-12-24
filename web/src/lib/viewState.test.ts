import { describe, expect, it } from "vitest";
import { collapsedSet, currentPrefs, initialViewState, isCollapsed, pruneOverrides, viewReducer, type ViewAction, type ViewState } from "./viewState";

const run = (state: ViewState, ...actions: ViewAction[]) => actions.reduce(viewReducer, state);

describe("view state", () => {
  it("starts Workspace expanded with details and Presenter collapsed without", () => {
    const s = initialViewState();
    expect(s.mode).toBe("workspace");
    expect(currentPrefs(s)).toMatchObject({ layout: "flow", details: true, collapse: { default: "expanded" } });
    expect(currentPrefs(run(s, { type: "setMode", mode: "presenter" }))).toMatchObject({ details: false, collapse: { default: "collapsed" } });
  });

  it("keeps each mode's own preferences across mode switches", () => {
    const s = run(
      initialViewState(),
      { type: "setLayout", layout: "swimlanes" },
      { type: "setMode", mode: "presenter" },
      { type: "setPathOnly", pathOnly: true },
      { type: "toggleSubprocess", id: "verify" },
      { type: "setMode", mode: "workspace" },
    );
    expect(currentPrefs(s)).toMatchObject({ layout: "swimlanes", pathOnly: false });
    const back = run(s, { type: "setMode", mode: "presenter" });
    expect(currentPrefs(back)).toMatchObject({ layout: "flow", pathOnly: true, collapse: { default: "collapsed", overrides: ["verify"] } });
  });

  it("starts with curved arrows and keeps the arrow style per mode", () => {
    const s = run(initialViewState(), { type: "setEdgeStyle", edgeStyle: "rectangular" });
    expect(currentPrefs(s).edgeStyle).toBe("rectangular");
    const presenter = run(s, { type: "setMode", mode: "presenter" });
    expect(currentPrefs(presenter).edgeStyle).toBe("curved");
    expect(currentPrefs(run(presenter, { type: "setMode", mode: "workspace" })).edgeStyle).toBe("rectangular");
  });

  it("never holds simulation state: it has no session, inputs or mocks", () => {
    const s = run(initialViewState(), { type: "setMode", mode: "presenter" });
    expect(Object.keys(s).sort()).toEqual(["mode", "prefs"]);
    expect(Object.keys(currentPrefs(s)).sort()).toEqual(["collapse", "details", "direction", "edgeStyle", "layout", "mergeOutcomes", "pathOnly"]);
  });

  it("groups outcomes by result in Presenter only, by default, and remembers the choice per mode", () => {
    expect(currentPrefs(initialViewState()).mergeOutcomes).toBe(false);
    let s = run(initialViewState(), { type: "setMode", mode: "presenter" });
    expect(currentPrefs(s).mergeOutcomes).toBe(true);
    s = run(s, { type: "setMergeOutcomes", mergeOutcomes: false });
    s = run(s, { type: "setMode", mode: "workspace" });
    expect(currentPrefs(s).mergeOutcomes).toBe(false);
    expect(currentPrefs(run(s, { type: "setMode", mode: "presenter" })).mergeOutcomes).toBe(false);
  });

  it("toggles individual subprocesses relative to expand all / collapse all", () => {
    let s = run(initialViewState(), { type: "toggleSubprocess", id: "a" });
    expect(isCollapsed(currentPrefs(s).collapse, "a")).toBe(true);
    expect(isCollapsed(currentPrefs(s).collapse, "b")).toBe(false);
    s = run(s, { type: "collapseAll" });
    expect([...collapsedSet(currentPrefs(s).collapse, ["a", "b"])]).toEqual(["a", "b"]);
    s = run(s, { type: "toggleSubprocess", id: "b" });
    expect([...collapsedSet(currentPrefs(s).collapse, ["a", "b"])]).toEqual(["a"]);
    s = run(s, { type: "expandAll" });
    expect([...collapsedSet(currentPrefs(s).collapse, ["a", "b"])]).toEqual([]);
  });

  it("ignores and prunes subprocesses that no longer exist", () => {
    const s = run(initialViewState(), { type: "toggleSubprocess", id: "gone" }, { type: "toggleSubprocess", id: "kept" });
    expect([...collapsedSet(currentPrefs(s).collapse, ["kept"])]).toEqual(["kept"]);
    expect(currentPrefs(pruneOverrides(s, ["kept"])).collapse.overrides).toEqual(["kept"]);
    expect(pruneOverrides(s, ["kept", "gone"])).toBe(s);
  });

  it("returns the same state for a no-op mode switch", () => {
    const s = initialViewState();
    expect(viewReducer(s, { type: "setMode", mode: "workspace" })).toBe(s);
  });
});
