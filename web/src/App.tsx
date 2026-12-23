import { useReactFlow } from "@xyflow/react";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { checkExpectations, simulate } from "../../engine/simulator";
import { InputsPanel } from "./components/InputsPanel";
import { MocksPanel } from "./components/MocksPanel";
import { NodeInspector, OutcomeCard, StateView, TraceList, type RunState } from "./components/ResultPanel";
import { Legend, WorkflowGraph, type ViewMode } from "./components/WorkflowGraph";
import { discoverSystems } from "./lib/discovery";
import { mapExecution } from "./lib/execution";
import { buildGraph } from "./lib/graph";
import type { Direction } from "./lib/layout";
import type { Notice } from "./lib/reconcile";
import { isModified, toEngineScenario, type InputDraft, type MockDraft } from "./lib/runConfig";
import { findScenario, isCurrent, openSession, syncSession, type Session } from "./lib/session";
import { rawFilesStore } from "./lib/store";

type Tab = "trace" | "node" | "state";

interface TimedNotice extends Notice {
  at: string;
}

function readHash(): { dir: string | null; scenario: string | null } {
  const [dir, scenario] = window.location.hash.replace(/^#\/?/, "").split("/").map(decodeURIComponent);
  return { dir: dir || null, scenario: scenario || null };
}

export function App() {
  const files = useSyncExternalStore(rawFilesStore.subscribe, rawFilesStore.get);
  const entries = useMemo(() => discoverSystems(files), [files]);

  const [selectedDir, setSelectedDir] = useState<string | null>(() => readHash().dir);
  const [session, setSession] = useState<Session | null>(null);
  const [notices, setNotices] = useState<TimedNotice[]>([]);
  const [direction, setDirection] = useState<Direction>("TB");
  const [viewMode, setViewMode] = useState<ViewMode>("full");
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("trace");
  const [advanced, setAdvanced] = useState(false);
  const [leftOpen, setLeftOpen] = useState(true);
  const [rightOpen, setRightOpen] = useState(true);
  const { fitView } = useReactFlow();

  const announce = (items: Notice[]) => {
    if (items.length === 0) return;
    const at = new Date().toLocaleTimeString();
    setNotices(items.map((n) => ({ ...n, at })));
  };

  // A selected system that disappeared from disk: fall back and say so.
  if (selectedDir && entries.length > 0 && !entries.some((e) => e.dir === selectedDir)) {
    setSelectedDir(entries[0]!.dir);
    announce([{ kind: "discarded", message: `System "${selectedDir}" is no longer in systems/; showing "${entries[0]!.name}".` }]);
  }
  const entry = entries.find((e) => e.dir === selectedDir) ?? entries[0];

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
    const hash = `#/${encodeURIComponent(session.dir)}${session.scenarioName ? `/${encodeURIComponent(session.scenarioName)}` : ""}`;
    if (window.location.hash !== hash) history.replaceState(null, "", hash);
  }, [session]);

  const run: RunState = useMemo(() => {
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

  const result = run.kind === "result" ? run.result : null;
  const overlay = useMemo(() => (result ? mapExecution(result) : null), [result]);
  const graph = useMemo(() => (session ? buildGraph(session.system, current && entry ? entry.warnings : []) : null), [session?.system, current, entry]);
  const problems = run.kind === "blocked" ? Object.fromEntries(run.problems.map((p) => [p.where, p.message])) : {};

  if (entries.length === 0) {
    return (
      <div className="empty">
        <h1>Orchestration Studio</h1>
        <p>No systems found. Add a directory under <code>systems/</code> containing a <code>system.json</code>; it will appear here automatically.</p>
      </div>
    );
  }

  const selectSystem = (dir: string) => {
    setSelectedDir(dir);
    setSelectedNodeId(null);
    setNotices([]);
  };
  const selectScenario = (name: string) => {
    if (!entry) return;
    setSession(openSession(entry, name));
    setNotices([]);
  };
  const reset = () => session && setSession({ ...session, config: session.baseline });
  const setInput = (key: string, draft: InputDraft) =>
    session && setSession({ ...session, config: { ...session.config, inputs: { ...session.config.inputs, [key]: draft } } });
  const setExtra = (key: string, text: string | null) => {
    if (!session) return;
    const extraInputs = { ...session.config.extraInputs };
    if (text === null) delete extraInputs[key];
    else extraInputs[key] = text;
    setSession({ ...session, config: { ...session.config, extraInputs } });
  };
  const setMock = (id: string, draft: MockDraft) =>
    session && setSession({ ...session, config: { ...session.config, mocks: { ...session.config.mocks, [id]: draft } } });
  const selectNode = (id: string | null) => {
    setSelectedNodeId(id);
    if (id) setTab("node");
  };
  const focusNode = (id: string) => {
    setSelectedNodeId(id);
    void fitView({ nodes: [{ id }], maxZoom: 1.1, duration: 300, padding: "30%" });
  };
  const fitPath = () => {
    if (!overlay || overlay.pathNodes.size === 0) return;
    void fitView({ nodes: [...overlay.pathNodes].map((id) => ({ id })), padding: "32px", duration: 300 });
  };

  const modified = session ? isModified(session.config, session.baseline) : false;
  const system = session?.system;
  const hasPath = !!overlay && overlay.pathNodes.size > 0;

  return (
    <div className={`app ${leftOpen ? "" : "app--left-closed"} ${rightOpen ? "" : "app--right-closed"}`}>
      <header className="topbar">
        <div className="brand">Orchestration Studio</div>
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
        {modified && (
          <span className="modified">
            <span className="badge badge--edited">Modified</span>
            <button className="button button--small" onClick={reset} disabled={!current}>
              Reset to scenario
            </button>
          </span>
        )}
        <div className="status">
          {entry?.system ? (
            <span className="status__ok">
              ● Valid · {entry.system.nodes.length} nodes · {entry.system.components.length} components
              {entry.warnings.length > 0 && <span className="status__warn"> · ⚠ {entry.warnings.length} warning(s)</span>}
            </span>
          ) : (
            <span className="status__bad">● Definition has errors</span>
          )}
        </div>
      </header>

      {scenario?.description && current && <div className="scenario-description">{scenario.description}</div>}

      {notices.length > 0 && (
        <div className={`notices ${notices.some((n) => n.kind === "discarded") ? "notices--warn" : ""}`} role="status">
          <div className="notices__title">Definition updated · {notices[0]!.at}</div>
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
      )}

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
        {session && system && (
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
          </fieldset>
        )}
      </aside>

      <main className="canvas" aria-label="Workflow diagram">
        <div className="toolbar" role="toolbar" aria-label="Diagram controls">
          <button className="icon-button" onClick={() => setLeftOpen(!leftOpen)} title="Toggle simulation panel">
            {leftOpen ? "⟨" : "⟩"}
          </button>
          <button className="button button--small" onClick={() => void fitView({ padding: "32px", duration: 300 })}>
            Fit workflow
          </button>
          <button className="button button--small" onClick={fitPath} disabled={!hasPath || viewMode === "path"}>
            Fit executed path
          </button>
          <div className="segmented" role="radiogroup" aria-label="View">
            <button role="radio" aria-checked={viewMode === "full"} className={viewMode === "full" ? "is-active" : ""} onClick={() => setViewMode("full")}>
              Full workflow
            </button>
            <button
              role="radio"
              aria-checked={viewMode === "path"}
              className={viewMode === "path" ? "is-active" : ""}
              onClick={() => setViewMode("path")}
              disabled={!hasPath}
            >
              Executed path only
            </button>
          </div>
          <div className="segmented" role="radiogroup" aria-label="Layout direction">
            <button role="radio" aria-checked={direction === "TB"} className={direction === "TB" ? "is-active" : ""} onClick={() => setDirection("TB")}>
              Vertical
            </button>
            <button role="radio" aria-checked={direction === "LR"} className={direction === "LR" ? "is-active" : ""} onClick={() => setDirection("LR")}>
              Horizontal
            </button>
          </div>
          <span className="toolbar__spacer" />
          <button className="icon-button" onClick={() => setRightOpen(!rightOpen)} title="Toggle results panel">
            {rightOpen ? "⟩" : "⟨"}
          </button>
        </div>

        {entry && !entry.system && (
          <div className="stale-banner" role="alert">
            <strong>Out of date:</strong> <code>systems/{entry.dir}/system.json</code> currently has errors.{" "}
            {graph ? "Showing the last valid version; simulation is paused." : "Nothing to show until it is valid."}
          </div>
        )}

        {graph ? (
          <WorkflowGraph
            graph={graph}
            overlay={current ? overlay : null}
            direction={direction}
            viewMode={viewMode}
            selectedNodeId={selectedNodeId}
            onSelectNode={selectNode}
            fitKey={`${session?.dir}:${graph.nodes.length}`}
            stale={!current}
          />
        ) : (
          <div className="graph graph--empty">
            {entry?.systemProblems.map((p, i) => (
              <div key={i}>
                <code>{p.path}</code> {p.message}
              </div>
            ))}
          </div>
        )}
        {graph && <Legend components={graph.components} />}
      </main>

      <aside className="panel panel--right" aria-label="Execution details">
        <div className="panel-section">
          <OutcomeCard run={run} scenario={scenario} />
        </div>
        <div className="tabs" role="tablist">
          {(["trace", "node", "state"] as const).map((t) => (
            <button key={t} role="tab" aria-selected={tab === t} className={tab === t ? "is-active" : ""} onClick={() => setTab(t)}>
              {t === "trace" ? "Trace" : t === "node" ? "Node" : "State"}
            </button>
          ))}
        </div>
        <div className="panel-section panel-section--scroll">
          {tab === "trace" && (result && system ? <TraceList system={system} result={result} selectedNodeId={selectedNodeId} onSelect={focusNode} /> : <p className="muted">No current simulation.</p>)}
          {tab === "node" && system && <NodeInspector system={system} nodeId={selectedNodeId} result={current ? result : null} />}
          {tab === "state" && (result && system ? <StateView system={system} result={result} /> : <p className="muted">No current simulation.</p>)}
        </div>
      </aside>
    </div>
  );
}
