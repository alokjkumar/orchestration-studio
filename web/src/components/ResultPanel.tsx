import type { ScenarioDefinition, SimulationResult, SystemDefinition, TraceEntry } from "../../../engine/types";
import type { Problem } from "../lib/discovery";
import type { DraftProblem } from "../lib/runConfig";
import { describeResponseSource, operationCallCounts } from "../lib/execution";
import { NODE_TYPE_META, componentColor, formatValue } from "../lib/format";
import { BRANCH_LABELS, describeCondition, describeValue, nodeBranches, operatorSymbol } from "../lib/graph";
import type { Subprocess } from "../lib/presentation";

export type RunState =
  | { kind: "result"; result: SimulationResult; expectation: { checked: boolean; failures: string[] } | null }
  | { kind: "blocked"; problems: DraftProblem[] }
  | { kind: "invalid-definition"; problems: Problem[] }
  | { kind: "none" };

export function OutcomeCard({ run, scenario }: { run: RunState; scenario: ScenarioDefinition | null }) {
  switch (run.kind) {
    case "none":
      return null;
    case "invalid-definition":
      return (
        <div className="result-card result-card--invalid" role="alert">
          <div className="result-card__kicker">Definition has errors · not simulated</div>
          <p>The system definition on disk is invalid, so no simulation is shown. The graph shows the last valid version.</p>
          <ProblemList problems={run.problems.map((p) => ({ where: `${p.file} › ${p.path}`, message: p.message }))} />
        </div>
      );
    case "blocked":
      return (
        <div className="result-card result-card--blocked" role="status">
          <div className="result-card__kicker">Not simulated</div>
          <p>
            Fix {run.problems.length} input problem{run.problems.length > 1 ? "s" : ""} to run the simulation.
          </p>
          <ProblemList problems={run.problems} />
        </div>
      );
    case "result": {
      const { result, expectation } = run;
      return (
        <div className={`result-card ${result.status === "completed" ? "result-card--outcome" : "result-card--error"}`} role="status">
          {result.status === "completed" ? (
            <>
              <div className="result-card__kicker">Business outcome</div>
              <div className="result-card__value">{result.outcome.result}</div>
              <div className="result-card__meta">
                {result.outcome.reason ? (
                  <>
                    reason <strong>{result.outcome.reason}</strong> ·{" "}
                  </>
                ) : null}
                {result.outcome.label} · {result.steps} steps
              </div>
            </>
          ) : (
            <>
              <div className="result-card__kicker">Simulation error · not a business outcome</div>
              <div className="result-card__value">{result.error.code}</div>
              <div className="result-card__meta">
                {result.error.message}
                {result.error.nodeId && (
                  <>
                    {" "}
                    (at node <code>{result.error.nodeId}</code>)
                  </>
                )}
              </div>
              {result.error.issues && <ProblemList problems={result.error.issues.map((i) => ({ where: i.path, message: i.message }))} />}
            </>
          )}
          {scenario && expectation && (
            <div className={`expectation ${!expectation.checked ? "expectation--na" : expectation.failures.length ? "expectation--fail" : "expectation--pass"}`}>
              {!expectation.checked
                ? `Scenario expectations apply to the unmodified scenario "${scenario.name}".`
                : expectation.failures.length === 0
                  ? `✓ Meets scenario "${scenario.name}" expectations`
                  : `✗ Does not meet scenario "${scenario.name}" expectations:`}
              {expectation.checked && expectation.failures.length > 0 && (
                <ul>
                  {expectation.failures.map((f) => (
                    <li key={f}>{f}</li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
      );
    }
  }
}

function ProblemList({ problems }: { problems: Array<{ where: string; message: string }> }) {
  return (
    <ul className="problems">
      {problems.map((p, i) => (
        <li key={i}>
          <code>{p.where}</code> {p.message}
        </li>
      ))}
    </ul>
  );
}

// ---------------------------------------------------------------------------
// Trace
// ---------------------------------------------------------------------------

export function TraceList({
  system,
  result,
  selectedNodeId,
  onSelect,
}: {
  system: SystemDefinition;
  result: SimulationResult;
  selectedNodeId: string | null;
  onSelect: (id: string) => void;
}) {
  if (result.trace.length === 0) return <p className="muted">No steps were executed.</p>;
  const operationCalls = operationCallCounts(result);
  return (
    <ol className="trace">
      {result.trace.map((entry) => (
        <li key={entry.step}>
          <button
            className={`trace__row trace__row--${entry.nodeType} ${entry.nodeId === selectedNodeId ? "is-selected" : ""}`}
            onClick={() => onSelect(entry.nodeId)}
          >
            <span className="trace__step">{entry.step}</span>
            <span className="trace__body">
              <span className="trace__title">
                <span className="trace__type">{NODE_TYPE_META[entry.nodeType].label}</span> {entry.label}
              </span>
              <TraceDetail entry={entry} system={system} operationCalls={operationCalls} />
            </span>
          </button>
        </li>
      ))}
      {result.status === "error" && (
        <li>
          <div className="trace__row trace__row--error">
            <span className="trace__step">✗</span>
            <span className="trace__body">
              <span className="trace__title">{result.error.code}</span>
              <span className="trace__detail">{result.error.message}</span>
            </span>
          </div>
        </li>
      )}
    </ol>
  );
}

/**
 * One trace entry's details. `operationCalls` (operation-level totals for the run) decides
 * whether to number a service call: "call #2" is shown only when the operation was called
 * more than once, and it is the operation's call number, not a count for this node.
 */
export function TraceDetail({
  entry,
  system,
  operationCalls,
  inlineRequest = true,
}: {
  entry: TraceEntry;
  system: SystemDefinition;
  operationCalls: Map<string, number>;
  /** The inspector shows the request as a table instead. */
  inlineRequest?: boolean;
}) {
  return (
    <>
      {entry.nodeType === "decision" && (
        <span className="trace__detail mono">
          {entry.left.ref ?? ""} <strong>{formatOperand(entry.left)}</strong> {operatorSymbol(entry.op)}{" "}
          {entry.right.ref ? `${entry.right.ref} ` : ""}
          <strong>{formatValue(entry.right.value)}</strong> → <strong className={`bool bool--${entry.result}`}>{String(entry.result)}</strong>
        </span>
      )}
      {entry.nodeType === "service" && (
        <span className="trace__detail">
          <span className="chip chip--small" style={{ ["--chip" as string]: componentColor(system.components.findIndex((c) => c.id === entry.target.id)) }}>
            {entry.target.label}
          </span>{" "}
          {entry.operation.label}
          {(operationCalls.get(entry.operation.id) ?? 0) > 1 && (
            <span className="badge badge--call" title="Operation-level call number in this run, counted across every step that calls this operation">
              call #{entry.invocation}
            </span>
          )}{" "}
          → <code>{JSON.stringify(entry.response)}</code> <span className="muted">({describeResponseSource(entry)})</span>
        </span>
      )}
      {entry.nodeType === "service" && entry.request && inlineRequest && (
        <span className="trace__detail trace__request mono" title={Object.entries(entry.request).map(([k, v]) => `${k} ← ${v.ref ?? "literal"}`).join("\n")}>
          request: {Object.entries(entry.request).map(([k, v], i) => (
            <span key={k}>
              {i > 0 ? ", " : ""}
              {k} = <strong>{formatValue(v.value)}</strong>
            </span>
          ))}
        </span>
      )}
      {entry.nodeType === "action" && (
        <span className="trace__detail mono">
          {entry.assignTo} = {entry.action}({entry.args.map(formatOperand).join(", ")}) = <strong>{entry.result}</strong>
        </span>
      )}
      {entry.nodeType === "outcome" && (
        <span className="trace__detail">
          result <strong>{entry.result}</strong>
          {entry.reason ? (
            <>
              {" "}
              · reason <strong>{entry.reason}</strong>
            </>
          ) : null}
        </span>
      )}
      {entry.stateChanges.map((c) => (
        <span key={c.key} className="trace__detail trace__change mono">
          state.{c.key}: {formatValue(c.before)} → <strong>{formatValue(c.after)}</strong>
        </span>
      ))}
      {entry.transition && entry.transition.via !== "next" && (
        <span className="trace__detail muted">
          took <strong>{entry.transition.via === "onTrue" ? "true" : "false"}</strong> branch → {entry.transition.to}
        </span>
      )}
    </>
  );
}

function formatOperand(operand: { value: unknown; type?: string }): string {
  if (operand.type && operand.type !== typeOf(operand.value)) return `(${operand.type})`;
  return formatValue(operand.value);
}

function typeOf(value: unknown): string {
  return value === null ? "null" : Array.isArray(value) ? "array" : typeof value;
}

// ---------------------------------------------------------------------------
// Node inspector
// ---------------------------------------------------------------------------

export function NodeInspector({
  system,
  nodeId,
  result,
}: {
  system: SystemDefinition;
  nodeId: string | null;
  result: SimulationResult | null;
}) {
  const node = system.nodes.find((n) => n.id === nodeId);
  if (!node) return <p className="muted">Select a node in the graph or the trace to inspect it.</p>;
  const entries = result?.trace.filter((e) => e.nodeId === node.id) ?? [];
  const operationCalls = result ? operationCallCounts(result) : new Map<string, number>();
  const component = system.components.findIndex((c) => c.id === node.component);
  const isErrorNode = result?.status === "error" && result.error.nodeId === node.id;

  return (
    <div className="inspector">
      <div className="inspector__type">{NODE_TYPE_META[node.type].label}</div>
      <h3>{node.label}</h3>
      <code className="muted">{node.id}</code>
      {node.description && <p>{node.description}</p>}
      <dl className="kv">
        {component >= 0 && (
          <Row k="Owned by">
            <span className="chip" style={{ ["--chip" as string]: componentColor(component) }}>
              {system.components[component]!.label}
            </span>
          </Row>
        )}
        {node.type === "service" && (
          <>
            <Row k="Calls">{system.components.find((c) => c.id === node.target)?.label ?? node.target}</Row>
            <Row k="Operation">{system.operations.find((o) => o.id === node.operation)?.label ?? node.operation}</Row>
            {node.request &&
              Object.entries(node.request).map(([field, source]) => (
                <Row key={field} k={`Sends ${field}`}>
                  <code>{describeValue(source)}</code>
                </Row>
              ))}
          </>
        )}
        {node.type === "decision" && (
          <>
            <Row k="Condition">
              <code>{describeCondition(node.condition)}</code>
            </Row>
            <Row k="If true">{node.onTrue}</Row>
            <Row k="If false">{node.onFalse}</Row>
          </>
        )}
        {node.type === "action" && (
          <Row k="Computes">
            <code>
              {node.assignTo} = {node.action}({node.args.map(describeValue).join(", ")})
            </code>
          </Row>
        )}
        {node.type === "stateUpdate" &&
          Object.entries(node.set).map(([key, v]) => (
            <Row key={key} k={`Sets ${key}`}>
              <code>{describeValue(v)}</code>
            </Row>
          ))}
        {node.type === "outcome" && (
          <>
            <Row k="Result">{node.result}</Row>
            {node.reason && (
              <Row k="Reason">
                <code>{describeValue(node.reason)}</code>
              </Row>
            )}
          </>
        )}
        {"next" in node && <Row k="Next">{node.next}</Row>}
      </dl>

      <h4>In this run</h4>
      {isErrorNode && result?.status === "error" && (
        <div className="result-card result-card--error">
          <strong>{result.error.code}</strong> {result.error.message}
        </div>
      )}
      {!result && <p className="muted">No current simulation.</p>}
      {result && entries.length === 0 && !isErrorNode && <p className="muted">Not executed in this run.</p>}
      {entries.length > 1 && <p className="muted">This step ran {entries.length} times.</p>}
      {entries.map((entry) => (
        <div key={entry.step} className="inspector__entry">
          <div className="inspector__step">
            Step {entry.step}
            {entry.nodeType === "service" && (operationCalls.get(entry.operation.id) ?? 0) > 1 && (
              <span className="muted"> · {entry.operation.label} call #{entry.invocation} (counted across all steps)</span>
            )}
          </div>
          <TraceDetail entry={entry} system={system} operationCalls={operationCalls} inlineRequest={false} />
          {entry.nodeType === "service" && (
            <>
              {entry.request && (
                <>
                  <div className="inspector__label">Request</div>
                  <table className="request-table">
                    <tbody>
                      {Object.entries(entry.request).map(([field, operand]) => (
                        <tr key={field}>
                          <td className="mono">{field}</td>
                          <td className="mono">{formatValue(operand.value)}</td>
                          <td className="muted mono">{operand.ref ?? "literal"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </>
              )}
              <div className="inspector__label">Response · {describeResponseSource(entry)}</div>
              <pre className="code-block">{JSON.stringify(entry.response, null, 2)}</pre>
            </>
          )}
        </div>
      ))}
    </div>
  );
}

function Row({ k, children }: { k: string; children: React.ReactNode }) {
  return (
    <div className="kv__row">
      <dt>{k}</dt>
      <dd>{children}</dd>
    </div>
  );
}

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

export function StateView({ system, result }: { system: SystemDefinition; result: SimulationResult }) {
  const keys = Object.keys(system.initialState);
  const final = result.finalState;
  return (
    <div>
      <table className="state-table">
        <thead>
          <tr>
            <th>Key</th>
            <th>Initial</th>
            <th>Final</th>
          </tr>
        </thead>
        <tbody>
          {keys.map((key) => {
            const before = system.initialState[key];
            const after = final ? final[key] : undefined;
            const changed = final !== null && after !== before;
            return (
              <tr key={key} className={changed ? "is-changed" : ""}>
                <td className="mono">{key}</td>
                <td className="mono">{formatValue(before)}</td>
                <td className="mono">{final ? formatValue(after) : "—"}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {!final && <p className="muted">Execution never started, so there is no final state.</p>}
      {result.stateChanges.length > 0 && (
        <>
          <h4>Changes in order</h4>
          <ol className="changes">
            {result.stateChanges.map((c, i) => (
              <li key={i} className="mono">
                step {c.step} · {c.nodeId}: {c.key} {formatValue(c.before)} → {formatValue(c.after)}
              </li>
            ))}
          </ol>
        </>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Subprocess inspector
// ---------------------------------------------------------------------------

export function SubprocessInspector({
  subprocess,
  system,
  result,
  collapsed,
  onSelectMember,
  onToggle,
}: {
  subprocess: Subprocess;
  system: SystemDefinition;
  result: SimulationResult | null;
  collapsed: boolean;
  onSelectMember: (id: string) => void;
  onToggle: (id: string) => void;
}) {
  const nodes = new Map(system.nodes.map((n) => [n.id, n]));
  const component = system.components.findIndex((c) => c.id === subprocess.component);
  const steps = (id: string) => result?.trace.filter((e) => e.nodeId === id).map((e) => e.step) ?? [];
  const members = new Set(subprocess.nodes);
  // Exits: every transition from a member to a non-member, grouped by target.
  const exits = new Map<string, Array<{ from: string; branch: string | null; taken: boolean }>>();
  for (const id of subprocess.nodes) {
    for (const { via, to } of nodeBranches(nodes.get(id)!)) {
      if (members.has(to)) continue;
      const taken = !!result?.trace.some((e) => e.nodeId === id && e.transition?.via === via && e.transition.to === to);
      exits.set(to, [...(exits.get(to) ?? []), { from: id, branch: BRANCH_LABELS[via], taken }]);
    }
  }
  const isErrorHere = result?.status === "error" && !!result.error.nodeId && members.has(result.error.nodeId);

  return (
    <div className="inspector">
      <div className="inspector__type">Subprocess · presentation only</div>
      <h3>{subprocess.label}</h3>
      <code className="muted">{subprocess.id}</code>
      {subprocess.description && <p>{subprocess.description}</p>}
      <button className="button button--small" onClick={() => onToggle(subprocess.id)}>
        {collapsed ? "Expand in diagram" : "Collapse in diagram"}
      </button>
      <dl className="kv">
        {component >= 0 && (
          <Row k="Owned by">
            <span className="chip" style={{ ["--chip" as string]: componentColor(component) }}>
              {system.components[component]!.label}
            </span>
          </Row>
        )}
        <Row k="Entry">{nodes.get(subprocess.entry)?.label ?? subprocess.entry}</Row>
      </dl>
      {isErrorHere && result?.status === "error" && (
        <div className="result-card result-card--error">
          <strong>{result.error.code}</strong> {result.error.message}
        </div>
      )}
      <h4>Steps inside ({subprocess.nodes.length})</h4>
      <ol className="members">
        {subprocess.nodes.map((id) => {
          const s = steps(id);
          return (
            <li key={id}>
              <button className={`trace__row ${s.length ? "" : "members__row--idle"}`} onClick={() => onSelectMember(id)}>
                <span className="trace__step">{s.length ? s.join(", ") : "–"}</span>
                <span className="trace__body">
                  <span className="trace__title">
                    <span className="trace__type">{NODE_TYPE_META[nodes.get(id)!.type].label}</span> {nodes.get(id)!.label}
                  </span>
                </span>
              </button>
            </li>
          );
        })}
      </ol>
      <h4>Exits</h4>
      <ul className="exits">
        {[...exits.entries()].map(([to, via]) => {
          const label = subprocess.exits.find((x) => x.to === to)?.label;
          return (
            <li key={to} className={via.some((v) => v.taken) ? "exits__taken" : ""}>
              → <strong>{nodes.get(to)?.label ?? to}</strong>
              {label && <span className="exits__label"> “{label}”</span>}
              <div className="muted">
                {via.map((v, i) => (
                  <div key={i}>
                    {v.taken ? "✓ taken: " : "from "}
                    {nodes.get(v.from)?.label}
                    {v.branch ? ` (${v.branch})` : ""}
                  </div>
                ))}
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
