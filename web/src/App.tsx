import { useReactFlow } from "@xyflow/react";
import { ArrowDown, ArrowRight, ChevronsDownUp, ChevronsUpDown, Columns3, CornerDownRight, Focus, Monitor, Moon, Network, PanelLeftClose, PanelLeftOpen, PanelRightClose, PanelRightOpen, Route, Rows3, Scan, Spline, Sun, Workflow as WorkflowIcon } from "lucide-react";
import { useEffect, useMemo, useReducer, useState, useSyncExternalStore } from "react";
import { checkExpectations, simulate } from "../../engine/simulator";
import type { Checkpoint, DeliveredEvent } from "../../engine/types";
import { ContinuationBar, EventInjector, EventsPanel } from "./components/EventsPanel";
import { InputsPanel } from "./components/InputsPanel";
import { MocksPanel } from "./components/MocksPanel";
import { NodeCard, OutcomeBanner, ScenarioDrawer } from "./components/PresenterChrome";
import { NodeInspector, OutcomeCard, StateView, SubprocessInspector, TraceList, type RunState } from "./components/ResultPanel";
import { Legend, WorkflowGraph } from "./components/WorkflowGraph";
import { presentGraph } from "./lib/collapse";
import { mergeOutcomes } from "./lib/outcomes";
import { resolveSelection } from "./lib/selection";
import { discoverSystems, type Problem } from "./lib/discovery";
import { mapExecution } from "./lib/execution";
import { buildGraph } from "./lib/graph";
import { validatePresentation } from "./lib/presentation";
import type { Notice } from "./lib/reconcile";
import { isModified, toEngineScenario, type EventDraft, type InputDraft, type MockDraft, type RunConfig } from "./lib/runConfig";
import {
  continuationDiscarded,
  findScenario,
  injectEvent,
  isCurrent,
  openSession,
  restartSimulation,
  syncSession,
  withConfig,
  type Session,
} from "./lib/session";
import { workspaceStore } from "./lib/store";
import { browserStorage } from "./browserStorage";
import { ExportMenu, type ExportContext } from "./components/ExportMenu";
import { PanelResizer } from "./components/PanelResizer";
import { clampPanelWidth, DEFAULT_PANEL_WIDTHS, type PanelSide, type PanelWidths } from "./lib/panelSizes";
import { applyThemePreference, readThemePreference, writeThemePreference, type ThemePreference } from "./lib/theme";
import { collapsedSet, currentPrefs, initialViewState, isCollapsed, viewReducer, type Mode } from "./lib/viewState";

type Tab = "trace" | "node" | "state";

interface TimedNotice extends Notice {
  at: string;
}

/** URL hash: #/<dir>/<scenario>?mode=presenter */
function readHash(): { dir: string | null; scenario: string | null; mode: Mode } {
  const [path = "", query = ""] = window.location.hash.replace(/^#\/?/, "").split("?");
  const [dir, scenario] = path.split("/").map(decodeURIComponent);
  const mode = new URLSearchParams(query).get("mode") === "presenter" ? "presenter" : "workspace";
  return { dir: dir || null, scenario: scenario || null, mode };
}

export function App() {
  const workspaceState = useSyncExternalStore(workspaceStore.subscribe, workspaceStore.get);
  const { files, unreadable, workspace } = workspaceState;
  const entries = useMemo(() => discoverSystems(files, unreadable), [files, unreadable]);
  /**
   * Live: the files on screen were confirmed by the workspace on the current connection.
   * Otherwise they may be out of date, and a suspended run is not resumed against them.
   */
  const live = workspaceState.status === "live";

  const [selectedDir, setSelectedDir] = useState<string | null>(() => readHash().dir);
  const [session, setSession] = useState<Session | null>(null);
  const [notices, setNotices] = useState<TimedNotice[]>([]);
  const [view, dispatch] = useReducer(viewReducer, undefined, () => initialViewState(readHash().mode));
  const prefs = currentPrefs(view);
  const presenter = view.mode === "presenter";
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [theme, setThemeState] = useState<ThemePreference>(() => readThemePreference(browserStorage()));
  const setTheme = (next: ThemePreference) => {
    setThemeState(next);
    writeThemePreference(browserStorage(), next);
    applyThemePreference(document.documentElement, next);
  };
  /** Counts Expand all / Collapse all, which re-fit the diagram (single toggles keep their place). */
  const [bulkToggles, setBulkToggles] = useState(0);
  const bulk = (type: "expandAll" | "collapseAll") => {
    dispatch({ type });
    setBulkToggles((n) => n + 1);
  };
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("trace");
  const [advanced, setAdvanced] = useState(false);
  const [leftOpen, setLeftOpen] = useState(true);
  const [rightOpen, setRightOpen] = useState(true);
  const [minimapOpen, setMinimapOpen] = useState(true);
  /** Workspace side-panel widths; null is the stylesheet's default. Display only. */
  const [panelWidths, setPanelWidths] = useState<PanelWidths>(DEFAULT_PANEL_WIDTHS);
  const setPanelWidth = (side: PanelSide) => (width: number | null) => setPanelWidths((w) => (w[side] === width ? w : { ...w, [side]: width }));
  const panelStyle = {
    ...(panelWidths.left !== null ? { "--left-w": `${panelWidths.left}px` } : {}),
    ...(panelWidths.right !== null ? { "--right-w": `${panelWidths.right}px` } : {}),
  } as React.CSSProperties;
  // A narrower window must not squeeze the diagram: re-clamp resized panels to fit.
  useEffect(() => {
    if (panelWidths.left === null && panelWidths.right === null) return;
    const onResize = () =>
      setPanelWidths((w) => {
        const widthOf = (side: PanelSide) => document.querySelector<HTMLElement>(`.panel--${side}`)?.getBoundingClientRect().width ?? 0;
        const left = w.left === null ? null : clampPanelWidth("left", w.left, window.innerWidth, widthOf("right"));
        const right = w.right === null ? null : clampPanelWidth("right", w.right, window.innerWidth, left ?? widthOf("left"));
        return left === w.left && right === w.right ? w : { left, right };
      });
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [panelWidths.left === null && panelWidths.right === null]);
  const { fitView, getViewport } = useReactFlow();

  const announce = (items: Notice[]) => {
    if (items.length === 0) return;
    const at = new Date().toLocaleTimeString();
    setNotices(items.map((n) => ({ ...n, at })));
  };

  // The system on screen stays selected while others are added, changed or removed. It changes
  // by itself only when it disappears from disk: fall back and say so (lib/selection.ts).
  const selection = resolveSelection(selectedDir, entries);
  if (selection.dir !== selectedDir) {
    setSelectedDir(selection.dir);
    if (selection.notice) announce([selection.notice]);
  }
  const entry = entries.find((e) => e.dir === selection.dir);

  // Bring the session up to date with the files on disk. This runs during render, so a
  // changed definition is never shown with a stale configuration or result. The first
  // session honours a scenario named in the URL hash.
  const [initialScenario] = useState(() => readHash().scenario);
  const synced =
    session === null && entry?.system && initialScenario
      ? { session: openSession(entry, initialScenario), notices: [] }
      : syncSession(session, entry);
  if (synced.session !== session) {
    setSession(synced.session);
    announce(synced.notices);
  }

  const current = isCurrent(session, entry);
  const scenario = current && entry && session ? findScenario(entry, session.scenarioName) : null;

  useEffect(() => {
    if (!session) return;
    const hash = `#/${encodeURIComponent(session.dir)}${session.scenarioName ? `/${encodeURIComponent(session.scenarioName)}` : ""}${presenter ? "?mode=presenter" : ""}`;
    if (window.location.hash !== hash) history.replaceState(null, "", hash);
  }, [session, presenter]);

  // The LIVE run: always computed from the definition and configuration on screen.
  const liveRun: RunState = useMemo(() => {
    if (!entry) return { kind: "none" };
    if (!entry.system) return { kind: "invalid-definition", problems: entry.systemProblems };
    if (!session || !current) return { kind: "none" };
    const converted = toEngineScenario(session.system, session.config);
    if (!converted.ok) return { kind: "blocked", problems: converted.problems };
    const result = simulate(entry.definition, converted.scenario);
    const modified = isModified(session.config, session.baseline);
    return {
      kind: "result",
      result,
      expectation: scenario ? { checked: !modified, failures: modified ? [] : checkExpectations(result, scenario.expect) } : null,
    };
  }, [entry, session, current, scenario]);
  const liveResult = liveRun.kind === "result" ? liveRun.result : null;

  // A run the user continued by injecting events replaces the live run on screen. It is
  // only ever shown while the definition is current (the session drops it on any change).
  const continuation = current ? (session?.continuation ?? null) : null;
  const run: RunState =
    continuation && liveRun.kind === "result"
      ? { kind: "result", result: continuation.result, expectation: liveRun.expectation && { checked: false, failures: [] }, continued: continuation.injected.length }
      : liveRun;

  const result = run.kind === "result" ? run.result : null;
  const overlay = useMemo(() => (result ? mapExecution(result) : null), [result]);
  const graph = useMemo(() => (session ? buildGraph(session.system, current && entry ? entry.warnings : []) : null), [session?.system, current, entry]);

  // Presentation metadata, validated against the definition on screen (the last valid
  // one while the file on disk is broken). Never passed to the engine.
  const presentation = useMemo(() => {
    if (!session || !entry || entry.dir !== session.dir) return { subprocesses: [], problems: [] as Problem[] };
    if (entry.presentationRaw === undefined) return { subprocesses: [], problems: entry.presentationProblems };
    const v = validatePresentation(session.system, entry.presentationRaw);
    return { subprocesses: v.subprocesses, problems: v.problems.map((p): Problem => ({ file: "presentation.json", path: p.path, message: p.message })) };
  }, [session?.system, session?.dir, entry]);
  const subprocessIds = useMemo(() => presentation.subprocesses.map((s) => s.id), [presentation]);
  const collapsedKey = [...collapsedSet(prefs.collapse, subprocessIds)].join(",");
  const mergeResults = presenter && prefs.mergeOutcomes;
  const presented = useMemo(() => {
    if (!graph) return null;
    const collapsed = presentGraph(graph, presentation.subprocesses, new Set(collapsedKey ? collapsedKey.split(",") : []));
    return mergeResults ? mergeOutcomes(collapsed) : collapsed;
  }, [graph, presentation, collapsedKey, mergeResults]);
  useEffect(() => {
    // Only once the definition on screen is current, so a briefly invalid file never
    // forgets the user's expand/collapse choices.
    if (current) dispatch({ type: "prune", validIds: subprocessIds });
  }, [subprocessIds, current]);
  const problems = run.kind === "blocked" ? Object.fromEntries(run.problems.map((p) => [p.where, p.message])) : {};

  if (entries.length === 0) {
    return (
      <div className="empty">
        <h1>Orchestration Studio</h1>
        {workspaceState.position === null ? (
          <p>{workspaceState.status === "connecting" ? "Connecting to the workspace…" : "The workspace is not reachable. Is orchestration-studio still running?"}</p>
        ) : (
          <p>
            No systems found. Add a directory under <code>{workspace ? `${workspace.root}/systems/` : "systems/"}</code> containing a <code>system.json</code>; it will appear here
            automatically.
          </p>
        )}
        {!live && workspaceState.position !== null && <p className="hint">Disconnected from the workspace; reconnecting…</p>}
      </div>
    );
  }

  const selectSystem = (dir: string) => {
    setSelectedDir(dir);
    setSelectedNodeId(null);
    setNotices([]);
  };
  /** Every configuration change starts a fresh run: a resumed run is discarded, and the user is told. */
  const setConfig = (config: RunConfig, cause = "You changed the run configuration") => {
    if (!session) return;
    if (session.continuation) announce([continuationDiscarded(session.continuation, cause)]);
    setSession(withConfig(session, config));
  };
  const selectScenario = (name: string) => {
    if (!entry) return;
    setNotices(session?.continuation ? [{ ...continuationDiscarded(session.continuation, "You selected another scenario"), at: new Date().toLocaleTimeString() }] : []);
    setSession(openSession(entry, name));
  };
  const reset = () => session && setConfig(session.baseline, "You reset to the scenario");
  const restart = () => session && setSession(restartSimulation(session));
  const setInput = (key: string, draft: InputDraft) => session && setConfig({ ...session.config, inputs: { ...session.config.inputs, [key]: draft } });
  const setExtra = (key: string, text: string | null) => {
    if (!session) return;
    const extraInputs = { ...session.config.extraInputs };
    if (text === null) delete extraInputs[key];
    else extraInputs[key] = text;
    setConfig({ ...session.config, extraInputs });
  };
  const setMock = (id: string, draft: MockDraft) => session && setConfig({ ...session.config, mocks: { ...session.config.mocks, [id]: draft } });
  const setEvents = (events: EventDraft[]) => session && setConfig({ ...session.config, events });
  /** Deliver an event to the suspended run on screen; returns the engine's rejection, if any. */
  const sendEvent = (from: Checkpoint, event: DeliveredEvent) => {
    if (!session || !entry || !current || !live) return null;
    const outcome = injectEvent(session, entry.definition, liveResult, from, event);
    if (outcome.kind === "accepted") setSession(outcome.session);
    return outcome.kind === "rejected" ? outcome.rejection : null;
  };
  const selectNode = (id: string | null) => {
    setSelectedNodeId(id);
    if (id) setTab("node");
  };
  // The node shown as selected in the diagram: a member inside a collapsed subprocess
  // is shown as its subprocess.
  const shownSelection = selectedNodeId ? (presented?.ownerOf.get(selectedNodeId) ?? selectedNodeId) : null;
  const focusNode = (id: string) => {
    setSelectedNodeId(id);
    const shown = presented?.ownerOf.get(id) ?? id;
    void fitView({ nodes: [{ id: shown }], maxZoom: 1.1, duration: 300, padding: "30%" });
  };
  const fitPath = () => {
    if (!overlay || overlay.pathNodes.size === 0 || !presented) return;
    const ids = new Set([...overlay.pathNodes].map((id) => presented.ownerOf.get(id) ?? id));
    void fitView({ nodes: [...ids].map((id) => ({ id })), padding: "32px", duration: 300 });
  };
  const toggleSubprocess = (id: string) => dispatch({ type: "toggleSubprocess", id });
  const showMember = (id: string) => {
    const sp = presentation.subprocesses.find((s) => s.nodes.includes(id));
    if (sp && isCollapsed(prefs.collapse, sp.id)) toggleSubprocess(sp.id);
    setSelectedNodeId(id);
    setTab("node");
  };

  const modified = session ? isModified(session.config, session.baseline) : false;
  const system = session?.system;
  const hasPath = !!overlay && overlay.pathNodes.size > 0;
  const exportContext: ExportContext | null =
    graph && session
      ? {
          system: session.dir,
          scenario: session.scenarioName ?? null,
          graph,
          subprocesses: presentation.subprocesses,
          overlay: current ? overlay : null,
          view,
          hasPath: current && hasPath,
          screenView: () => {
            const el = document.querySelector<HTMLElement>(".canvas .graph");
            if (!el) return null;
            const { width, height } = el.getBoundingClientRect();
            return { viewport: getViewport(), width: Math.round(width), height: Math.round(height) };
          },
        }
      : null;
  const exportDisabled = !graph ? "Nothing to export yet" : !current ? "Export is available once the definition is valid again" : null;
  const hasSubprocesses = presentation.subprocesses.length > 0;
  const selectedSubprocess = presentation.subprocesses.find((s) => s.id === selectedNodeId) ?? null;
  const selectedPresented = presenter && shownSelection ? (presented?.nodes.find((n) => n.id === shownSelection) ?? null) : null;

  const simulationControls = session && system && (
    <fieldset disabled={!current} className="plain">
      <InputsPanel
        system={system}
        config={session.config}
        baseline={session.baseline}
        advanced={advanced}
        problems={problems}
        onChange={setInput}
        onExtraChange={setExtra}
      />
      <MocksPanel system={system} config={session.config} baseline={session.baseline} advanced={advanced} problems={problems} onChange={setMock} />
      <EventsPanel system={system} config={session.config} baseline={session.baseline} advanced={advanced} problems={problems} onChange={setEvents} />
    </fieldset>
  );

  // Sending an event to the suspended run on screen, and restarting after injection.
  const injector = (compact: boolean) =>
    system &&
    result?.status === "suspended" &&
    (!live ? (
      <div className="hint" role="status">
        Delivering events is paused until the workspace reconnects and the definition is confirmed.
      </div>
    ) : (
      <EventInjector
        key={`${result.waiting.nodeId}:${result.steps}:${continuation?.injected.length ?? 0}`}
        system={system}
        waiting={result.waiting}
        checkpoint={result.checkpoint}
        advanced={advanced}
        compact={compact}
        onSend={sendEvent}
      />
    ));
  const continuationBar = (compact: boolean) => continuation && <ContinuationBar continuation={continuation} onRestart={restart} compact={compact} />;

  const toolbar = (
    <div className="toolbar" role="toolbar" aria-label="Diagram controls">
      {!presenter && (
        <button className="icon-button" onClick={() => setLeftOpen(!leftOpen)} data-tooltip={leftOpen ? "Hide simulation panel" : "Show simulation panel"} aria-label={leftOpen ? "Hide simulation panel" : "Show simulation panel"} aria-expanded={leftOpen}>
          {leftOpen ? <PanelLeftClose {...ICON} /> : <PanelLeftOpen {...ICON} />}
        </button>
      )}
      {/* Only the controls between the panel toggles wrap; the toggles stay on the ends of the top row. */}
      <div className="toolbar__controls">
        <div className="segmented segmented--icons" role="radiogroup" aria-label="Layout">
          <Seg on={prefs.layout === "flow"} onClick={() => dispatch({ type: "setLayout", layout: "flow" })} label="Workflow" title="Workflow: steps in flow order">
            <WorkflowIcon {...ICON} />
          </Seg>
          <Seg on={prefs.layout === "swimlanes"} onClick={() => dispatch({ type: "setLayout", layout: "swimlanes" })} label="Swimlanes" title="Swimlanes: one lane per component, each step in its owner's lane">
            {prefs.direction === "TB" ? <Columns3 {...ICON} /> : <Rows3 {...ICON} />}
          </Seg>
        </div>
        <div className="segmented segmented--icons" role="radiogroup" aria-label="Subprocesses">
          <Seg
            on={hasSubprocesses && prefs.collapse.default === "collapsed" && prefs.collapse.overrides.length === 0}
            disabled={!hasSubprocesses}
            onClick={() => bulk("collapseAll")}
            label="Collapse all"
            title={hasSubprocesses ? "Collapse all subprocesses into single steps" : NO_SUBPROCESSES}
          >
            <ChevronsDownUp {...ICON} />
          </Seg>
          <Seg
            on={hasSubprocesses && prefs.collapse.default === "expanded" && prefs.collapse.overrides.length === 0}
            disabled={!hasSubprocesses}
            onClick={() => bulk("expandAll")}
            label="Expand all"
            title={hasSubprocesses ? "Expand all subprocesses to show their steps" : NO_SUBPROCESSES}
          >
            <ChevronsUpDown {...ICON} />
          </Seg>
        </div>
        <div className="segmented segmented--icons" role="radiogroup" aria-label="View">
          <Seg on={!prefs.pathOnly} onClick={() => dispatch({ type: "setPathOnly", pathOnly: false })} label="Full workflow" title="Full workflow: every step, with the executed path highlighted">
            <Network {...ICON} />
          </Seg>
          <Seg on={prefs.pathOnly} disabled={!hasPath} onClick={() => dispatch({ type: "setPathOnly", pathOnly: true })} label="Executed path only" title={hasPath ? "Executed path only: hide the steps that didn't run" : "Executed path only (available once a run has a path)"}>
            <Route {...ICON} />
          </Seg>
        </div>
        <div className="segmented segmented--icons" role="radiogroup" aria-label="Layout direction">
          <Seg on={prefs.direction === "TB"} onClick={() => dispatch({ type: "setDirection", direction: "TB" })} label="Vertical" title="Vertical layout: top to bottom">
            <ArrowDown {...ICON} />
          </Seg>
          <Seg on={prefs.direction === "LR"} onClick={() => dispatch({ type: "setDirection", direction: "LR" })} label="Horizontal" title="Horizontal layout: left to right">
            <ArrowRight {...ICON} />
          </Seg>
        </div>
        <div className="segmented segmented--icons" role="radiogroup" aria-label="Arrow style">
          <Seg on={prefs.edgeStyle === "curved"} onClick={() => dispatch({ type: "setEdgeStyle", edgeStyle: "curved" })} label="Curved arrows">
            <Spline {...ICON} />
          </Seg>
          <Seg on={prefs.edgeStyle === "rectangular"} onClick={() => dispatch({ type: "setEdgeStyle", edgeStyle: "rectangular" })} label="Rectangular arrows">
            <CornerDownRight {...ICON} />
          </Seg>
        </div>
        <button className="button button--small button--icon" onClick={() => void fitView({ padding: "32px", duration: 300 })} aria-label="Fit" data-tooltip="Fit the whole diagram in view">
          <Scan {...ICON} />
        </button>
        {!presenter && (
          <button className="button button--small button--icon" onClick={fitPath} disabled={!hasPath || prefs.pathOnly} aria-label="Fit executed path" data-tooltip={prefs.pathOnly ? "Fit executed path (already showing only the path: use Fit)" : hasPath ? "Zoom to the executed path" : "Fit executed path (available once a run has a path)"}>
            <Focus {...ICON} />
          </button>
        )}
        <span className="toolbar__spacer" />
        {presenter && (
          <>
            <label className="toggle" title="Show step numbers and technical detail on the diagram">
              <input type="checkbox" checked={prefs.details} onChange={(e) => dispatch({ type: "setDetails", details: e.target.checked })} /> Show details
            </label>
            <label className="toggle" title="Draw outcomes with the same result (e.g. every “rejected”) as one end point, listing its reasons and highlighting the one reached.">
              <input type="checkbox" checked={prefs.mergeOutcomes} onChange={(e) => dispatch({ type: "setMergeOutcomes", mergeOutcomes: e.target.checked })} /> Group outcomes by
              result
            </label>
            <button className={`button button--small ${drawerOpen ? "is-active" : ""}`} onClick={() => setDrawerOpen(!drawerOpen)} aria-expanded={drawerOpen}>
              ⚙ Adjust scenario
            </button>
          </>
        )}
      </div>
      {!presenter && (
        <button className="icon-button" onClick={() => setRightOpen(!rightOpen)} data-tooltip={rightOpen ? "Hide results panel" : "Show results panel"} aria-label={rightOpen ? "Hide results panel" : "Show results panel"} aria-expanded={rightOpen}>
          {rightOpen ? <PanelRightClose {...ICON} /> : <PanelRightOpen {...ICON} />}
        </button>
      )}
    </div>
  );

  const presentationNotice = presentation.problems.length > 0 && (
    <details className="presentation-banner" role="alert">
      <summary>
        ⚠ <code>presentation.json</code>: {presentation.problems.some((p) => !p.path.startsWith("subprocesses[")) ? "file has errors; showing the full workflow without subprocesses" : `${new Set(presentation.problems.map((p) => p.path.split(".")[0])).size} subprocess(es) can't be shown and are drawn as ordinary steps`}
      </summary>
      <ul className="problems">
        {presentation.problems.map((p, i) => (
          <li key={i}>
            <code>{p.path}</code> {p.message}
          </li>
        ))}
      </ul>
    </details>
  );

  const diagram = graph && presented && (
    <WorkflowGraph
      graph={presented}
      baseGraph={graph}
      overlay={current ? overlay : null}
      direction={prefs.direction}
      edgeStyle={prefs.edgeStyle}
      layout={prefs.layout}
      pathOnly={prefs.pathOnly}
      presenter={presenter}
      details={prefs.details}
      selectedNodeId={shownSelection}
      onSelectNode={selectNode}
      onToggleSubprocess={toggleSubprocess}
      fitKey={`${session?.dir}:${view.mode}:${bulkToggles}`}
      stale={!current || !live}
      minimap={minimapOpen}
      onToggleMinimap={() => setMinimapOpen((open) => !open)}
    />
  );

  const topbar = (
    <header className="topbar">
      <div className="brand" title={workspace ? `Workspace: ${workspace.root}\nOrchestration Studio ${workspace.frameworkVersion}` : undefined}>
        Orchestration Studio
        {workspace && (
          <span className="brand__workspace">
            {workspace.name} <span className="brand__version">v{workspace.frameworkVersion}</span>
          </span>
        )}
      </div>
      <label className="picker">
        <span>System</span>
        <select value={entry?.dir} onChange={(e) => selectSystem(e.target.value)}>
          {entries.map((e) => (
            <option key={e.dir} value={e.dir}>
              {e.system ? e.name : `⚠ ${e.name} (invalid)`}
            </option>
          ))}
        </select>
      </label>
      <label className="picker">
        <span>Scenario</span>
        <select value={session?.scenarioName ?? ""} onChange={(e) => selectScenario(e.target.value)} disabled={!current || entry!.scenarios.length === 0}>
          {current && entry!.scenarios.length === 0 && <option value="">No scenarios (system defaults)</option>}
          {/* While the definition is invalid, keep showing the scenario being worked on. */}
          {!current && <option value={session?.scenarioName ?? ""}>{session?.scenarioName ?? "—"}</option>}
          {current &&
            entry!.scenarios.map((s) => (
              <option key={s.name} value={s.name} title={s.description}>
                {s.name}
              </option>
            ))}
        </select>
      </label>
      {modified && !presenter && (
        <span className="modified">
          <span className="badge badge--edited">Modified</span>
          <button className="button button--small" onClick={reset} disabled={!current}>
            Reset to scenario
          </button>
        </span>
      )}
      <div className="status">
        {!presenter &&
          (entry?.system ? (
            <span className="status__ok" title={`Valid: ${entry.system.nodes.length} nodes, ${entry.system.components.length} components`}>
              ● Valid
              <span className="status__counts">
                {" "}
                · {entry.system.nodes.length} nodes · {entry.system.components.length} components
              </span>
              {entry.warnings.length > 0 && <span className="status__warn"> · ⚠ {entry.warnings.length} warning(s)</span>}
            </span>
          ) : (
            <span className="status__bad">● Definition has errors</span>
          ))}
      </div>
      <div className="segmented segmented--mode" role="radiogroup" aria-label="Mode">
        <Seg on={!presenter} onClick={() => dispatch({ type: "setMode", mode: "workspace" })}>
          Workspace
        </Seg>
        <Seg on={presenter} onClick={() => dispatch({ type: "setMode", mode: "presenter" })}>
          Presenter
        </Seg>
      </div>
      <ExportMenu context={exportContext} disabledReason={exportDisabled} />
      <div className="segmented segmented--icons segmented--theme" role="radiogroup" aria-label="Colour theme">
        <Seg on={theme === "system"} onClick={() => setTheme("system")} label="Auto theme" title="Auto theme: follow the browser or system setting">
          <Monitor {...ICON} />
        </Seg>
        <Seg on={theme === "light"} onClick={() => setTheme("light")} label="Light theme">
          <Sun {...ICON} />
        </Seg>
        <Seg on={theme === "dark"} onClick={() => setTheme("dark")} label="Dark theme">
          <Moon {...ICON} />
        </Seg>
      </div>
    </header>
  );

  const noticeList = notices.length > 0 && (
    <div className={`notices ${notices.some((n) => n.kind === "discarded") ? "notices--warn" : ""}`} role="status">
      <div className="notices__title">{notices.some((n) => n.message.endsWith("was updated on disk.")) ? "Definition updated" : "Simulation updated"} · {notices[0]!.at}</div>
      <ul>
        {notices.map((n, i) => (
          <li key={i} className={`notice notice--${n.kind}`}>
            {n.kind === "discarded" ? "⚠ " : ""}
            {n.message}
          </li>
        ))}
      </ul>
      <button className="link notices__close" onClick={() => setNotices([])} aria-label="Dismiss">
        dismiss
      </button>
    </div>
  );

  const staleBanner = (
    <>
      {!live && (
        <div className="stale-banner stale-banner--connection" role="alert">
          <strong>Disconnected from the workspace:</strong> the definition and simulation shown may be out of date. Reconnecting…
          {continuation || result?.status === "suspended" ? " Events cannot be delivered until the latest definition is confirmed." : ""}
        </div>
      )}
      {entry && !entry.system && (
        <div className="stale-banner" role="alert">
          <strong>Out of date:</strong>{" "}
          {entry.systemProblems.length > 0 && entry.systemProblems.every((p) => p.file === "system.json") ? (
            <>
              <code>systems/{entry.dir}/system.json</code> currently has errors.
            </>
          ) : (
            <>
              <code>systems/{entry.dir}/</code> currently has problems ({entry.systemProblems.map((p) => p.file).join(", ")}).
            </>
          )}{" "}
          {graph ? "Showing the last valid version; simulation is paused." : "Nothing to show until it is valid."}
        </div>
      )}
    </>
  );

  const emptyGraph = !graph && (
    <div className="graph graph--empty">
      {entry?.systemProblems.map((p, i) => (
        <div key={i}>
          <code>{p.path}</code> {p.message}
        </div>
      ))}
    </div>
  );

  if (presenter) {
    return (
      <div className="app app--presenter">
        {topbar}
        {noticeList}
        <main className="canvas" aria-label="Workflow diagram">
          {toolbar}
          {/* The run's outcome and the scenario, read just above the diagram they describe. */}
          <div className="presenter-banner-row">
            <OutcomeBanner run={run} scenario={scenario} modified={modified} onReset={reset} canReset={current} extra={continuationBar(true)} />
            {scenario?.description && current && <div className="presenter-scenario">{scenario.description}</div>}
          </div>
          {staleBanner}
          {presentationNotice}
          <div className="canvas__body">
            {diagram}
            {emptyGraph}
            {result?.status === "suspended" && <div className="presenter-inject">{injector(true)}</div>}
            {selectedPresented && <NodeCard node={selectedPresented} onClose={() => setSelectedNodeId(null)} onExpand={toggleSubprocess} />}
            <ScenarioDrawer open={drawerOpen} onClose={() => setDrawerOpen(false)}>
              <label className="toggle drawer__advanced">
                <input type="checkbox" checked={advanced} onChange={(e) => setAdvanced(e.target.checked)} /> Advanced options
              </label>
              {simulationControls}
            </ScenarioDrawer>
          </div>
          {graph && <Legend components={graph.components} presenter swimlanes={prefs.layout === "swimlanes"} hasSubprocesses={hasSubprocesses} />}
        </main>
      </div>
    );
  }

  return (
    <div className={`app ${leftOpen ? "" : "app--left-closed"} ${rightOpen ? "" : "app--right-closed"}`} style={panelStyle}>
      {topbar}

      {noticeList}

      <aside className="panel panel--left" aria-label="Simulation controls">
        <div className="panel__header">
          <span>Simulation</span>
          <label className="toggle">
            <input type="checkbox" checked={advanced} onChange={(e) => setAdvanced(e.target.checked)} /> Advanced options
          </label>
        </div>
        {entry && entry.scenarioProblems.length > 0 && entry.system && (
          <div className="panel-section">
            <div className="result-card result-card--blocked">
              <div className="result-card__kicker">scenarios.json</div>
              {entry.scenarioProblems.map((p, i) => (
                <div key={i}>
                  <code>{p.path}</code> {p.message}
                </div>
              ))}
              <p className="hint">Running with system defaults.</p>
            </div>
          </div>
        )}
        {simulationControls}
      </aside>
      {leftOpen && <PanelResizer side="left" label="Resize simulation panel" width={panelWidths.left} onChange={setPanelWidth("left")} />}

      <main className="canvas" aria-label="Workflow diagram">
        {toolbar}
        {scenario?.description && current && <div className="scenario-description">{scenario.description}</div>}
        {staleBanner}
        {presentationNotice}
        <div className="canvas__body">
          {diagram}
          {emptyGraph}
        </div>
        {graph && <Legend components={graph.components} presenter={false} swimlanes={prefs.layout === "swimlanes"} hasSubprocesses={hasSubprocesses} />}
      </main>

      {rightOpen && <PanelResizer side="right" label="Resize results panel" width={panelWidths.right} onChange={setPanelWidth("right")} />}
      <aside className="panel panel--right" aria-label="Execution details">
        <div className="panel-section">
          <OutcomeCard run={run} scenario={scenario} />
          {continuationBar(false)}
          {injector(false)}
        </div>
        <div className="tabs" role="tablist">
          {(["trace", "node", "state"] as const).map((t) => (
            <button key={t} role="tab" aria-selected={tab === t} className={tab === t ? "is-active" : ""} onClick={() => setTab(t)}>
              {t === "trace" ? "Trace" : t === "node" ? (selectedSubprocess ? "Subprocess" : "Node") : "State"}
            </button>
          ))}
        </div>
        <div className="panel-section panel-section--scroll">
          {tab === "trace" && (result && system ? <TraceList system={system} result={result} selectedNodeId={selectedNodeId} onSelect={focusNode} /> : <p className="muted">No current simulation.</p>)}
          {tab === "node" &&
            system &&
            (selectedSubprocess ? (
              <SubprocessInspector
                subprocess={selectedSubprocess}
                system={system}
                result={current ? result : null}
                collapsed={isCollapsed(prefs.collapse, selectedSubprocess.id)}
                onSelectMember={showMember}
                onToggle={toggleSubprocess}
              />
            ) : (
              <NodeInspector system={system} nodeId={selectedNodeId} result={current ? result : null} />
            ))}
          {tab === "state" && (result && system ? <StateView system={system} result={result} /> : <p className="muted">No current simulation.</p>)}
        </div>
      </aside>
    </div>
  );
}

/** Toolbar icons: one size and stroke, hidden from screen readers (the button carries the name). */
const ICON = { size: 16, strokeWidth: 2, "aria-hidden": true } as const;
const NO_SUBPROCESSES = "This system has no valid subprocesses in presentation.json";

/**
 * One option of a segmented control. An icon-only option passes `label`, its accessible
 * name, which is also its tooltip (TooltipLayer) unless `title` says more.
 */
function Seg({ on, disabled, onClick, title, label, children }: { on: boolean; disabled?: boolean; onClick: () => void; title?: string; label?: string; children: React.ReactNode }) {
  return (
    <button role="radio" aria-checked={on} className={on ? "is-active" : ""} disabled={disabled} onClick={onClick} title={label ? undefined : title} data-tooltip={label ? (title ?? label) : undefined} aria-label={label}>
      {children}
    </button>
  );
}
