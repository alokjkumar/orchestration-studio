/**
 * View preferences: how the diagram is shown, never what is simulated. Kept apart from
 * the simulation Session, so switching mode or layout cannot reset inputs, mocks or the
 * selected scenario. Each mode remembers its own preferences: Presenter starts with
 * subprocesses collapsed and details hidden; Workspace starts as milestone 1 left it.
 */
import type { EdgeStyle } from "./edgeRouting";
import type { Direction } from "./layout";

export type Mode = "workspace" | "presenter";
export type LayoutKind = "flow" | "swimlanes";

export interface CollapseState {
  /** What Expand all / Collapse all chose last; new subprocesses follow it. */
  default: "expanded" | "collapsed";
  /** Subprocesses individually toggled away from the default. */
  overrides: string[];
}

export interface ViewPrefs {
  layout: LayoutKind;
  direction: Direction;
  /** How arrows are drawn: curved, or horizontal and vertical runs. */
  edgeStyle: EdgeStyle;
  pathOnly: boolean;
  collapse: CollapseState;
  /** Step counts and technical detail on nodes. */
  details: boolean;
  /** Draw outcomes with the same result as one terminal (Presenter only; display only). */
  mergeOutcomes: boolean;
}

export interface ViewState {
  mode: Mode;
  prefs: Record<Mode, ViewPrefs>;
}

export const DEFAULT_PREFS: Record<Mode, ViewPrefs> = {
  workspace: { layout: "flow", direction: "TB", edgeStyle: "curved", pathOnly: false, collapse: { default: "expanded", overrides: [] }, details: true, mergeOutcomes: false },
  presenter: { layout: "flow", direction: "TB", edgeStyle: "curved", pathOnly: false, collapse: { default: "collapsed", overrides: [] }, details: false, mergeOutcomes: true },
};

export function initialViewState(mode: Mode = "workspace"): ViewState {
  return { mode, prefs: { workspace: DEFAULT_PREFS.workspace, presenter: DEFAULT_PREFS.presenter } };
}

export type ViewAction =
  | { type: "setMode"; mode: Mode }
  | { type: "setLayout"; layout: LayoutKind }
  | { type: "setDirection"; direction: Direction }
  | { type: "setEdgeStyle"; edgeStyle: EdgeStyle }
  | { type: "setPathOnly"; pathOnly: boolean }
  | { type: "setDetails"; details: boolean }
  | { type: "setMergeOutcomes"; mergeOutcomes: boolean }
  | { type: "expandAll" }
  | { type: "collapseAll" }
  | { type: "toggleSubprocess"; id: string }
  /** After a live edit: forget toggles for subprocesses that no longer exist. */
  | { type: "prune"; validIds: readonly string[] };

export function viewReducer(state: ViewState, action: ViewAction): ViewState {
  if (action.type === "setMode") return state.mode === action.mode ? state : { ...state, mode: action.mode };
  if (action.type === "prune") return pruneOverrides(state, action.validIds);
  const prefs = state.prefs[state.mode];
  const update = (next: Partial<ViewPrefs>): ViewState => ({ ...state, prefs: { ...state.prefs, [state.mode]: { ...prefs, ...next } } });
  switch (action.type) {
    case "setLayout":
      return update({ layout: action.layout });
    case "setDirection":
      return update({ direction: action.direction });
    case "setEdgeStyle":
      return update({ edgeStyle: action.edgeStyle });
    case "setPathOnly":
      return update({ pathOnly: action.pathOnly });
    case "setDetails":
      return update({ details: action.details });
    case "setMergeOutcomes":
      return update({ mergeOutcomes: action.mergeOutcomes });
    case "expandAll":
      return update({ collapse: { default: "expanded", overrides: [] } });
    case "collapseAll":
      return update({ collapse: { default: "collapsed", overrides: [] } });
    case "toggleSubprocess": {
      const has = prefs.collapse.overrides.includes(action.id);
      const overrides = has ? prefs.collapse.overrides.filter((id) => id !== action.id) : [...prefs.collapse.overrides, action.id];
      return update({ collapse: { ...prefs.collapse, overrides } });
    }
  }
}

export function currentPrefs(state: ViewState): ViewPrefs {
  return state.prefs[state.mode];
}

export function isCollapsed(collapse: CollapseState, id: string): boolean {
  return collapse.overrides.includes(id) !== (collapse.default === "collapsed");
}

/** The collapsed subprocesses among those currently valid; unknown ids are ignored. */
export function collapsedSet(collapse: CollapseState, validIds: readonly string[]): Set<string> {
  return new Set(validIds.filter((id) => isCollapsed(collapse, id)));
}

/** Drop overrides for subprocesses that no longer exist (after a live edit). */
export function pruneOverrides(state: ViewState, validIds: readonly string[]): ViewState {
  const valid = new Set(validIds);
  let changed = false;
  const prefs = { ...state.prefs };
  for (const mode of ["workspace", "presenter"] as const) {
    const overrides = prefs[mode].collapse.overrides.filter((id) => valid.has(id));
    if (overrides.length !== prefs[mode].collapse.overrides.length) {
      changed = true;
      prefs[mode] = { ...prefs[mode], collapse: { ...prefs[mode].collapse, overrides } };
    }
  }
  return changed ? { ...state, prefs } : state;
}
