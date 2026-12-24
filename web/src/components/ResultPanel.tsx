import { isNodeVisit } from "../../../engine/simulator";
import type { EvaluatedCondition, Operand, ScenarioDefinition, SimulationResult, SystemDefinition, TraceEntry, Transition } from "../../../engine/types";
import type { Problem } from "../lib/discovery";
import type { DraftProblem } from "../lib/runConfig";
import { describeResponseSource, operationCallCounts } from "../lib/execution";
import { NODE_TYPE_META, componentColor, formatValue, traceEntryMeta } from "../lib/format";
import { describeCondition, describeValue, nodeBranches, operatorSymbol } from "../lib/graph";
import type { Subprocess } from "../lib/presentation";

export type RunState =
  | {
      kind: "result";
      result: SimulationResult;
      expectation: { checked: boolean; failures: string[] } | null;
      /** Number of injected events when this is a resumed run (not the scenario's own run). */
      continued?: number;
    }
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
      const tone = result.status === "completed" ? "outcome" : result.status === "suspended" ? "suspended" : "error";
      return (
        <div className={`result-card result-card--${tone}`} role="status">
          {result.status === "suspended" ? (
            <>
              <div className="result-card__kicker">Suspended · waiting for an event</div>
              <div className="result-card__value">⏸ {result.waiting.event.label}</div>
              <div className="result-card__meta">
                at <strong>{result.waiting.label}</strong> · {result.steps} steps so far · send the event below to continue
              </div>
            </>
          ) : result.status === "completed" ? (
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
                ? run.continued
                  ? `Scenario expectations don't apply to a run continued with injected events.`
                  : `Scenario expectations apply to the unmodified scenario "${scenario.name}".`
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
        <li key={entry.step} className={entry.nodeType === "resume" ? "trace__lifecycle" : undefined}>
          <button
            className={`trace__row trace__row--${entry.nodeType} ${entry.nodeId === selectedNodeId ? "is-selected" : ""}`}
            onClick={() => onSelect(entry.nodeId)}
            title={entry.nodeType === "resume" ? "Lifecycle step: the suspended run received its event. Not a second execution of the wait step." : undefined}
          >
            <span className="trace__step">{entry.step}</span>
            <span className="trace__body">
              <span className="trace__title">
                <span className="trace__type">{traceEntryMeta(entry.nodeType).label}</span> {entry.label}
              </span>
              <TraceDetail entry={entry} system={system} operationCalls={operationCalls} />
            </span>
          </button>
        </li>
      ))}
      {result.status === "suspended" && (
        <li>
          <div className="trace__row trace__row--waiting">
            <span className="trace__step">⏸</span>
            <span className="trace__body">
              <span className="trace__title">Waiting for “{result.waiting.event.label}”</span>
              <span className="trace__detail">The run is suspended at {result.waiting.label}. Nothing after this has run yet.</span>
            </span>
          </div>
        </li>
      )}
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
      {entry.nodeType === "decision" && entry.form === "binary" && (
        <span className="trace__detail mono">
          <EvaluatedConditionView condition={entry.condition} /> → <strong className={`bool bool--${entry.result}`}>{String(entry.result)}</strong>
        </span>
      )}
      {entry.nodeType === "decision" && entry.form === "match" && (
        <span className="trace__detail mono">
          {entry.value.ref} = <strong>{entry.value.missing ? "(absent)" : formatValue(entry.value.value)}</strong>
        </span>
      )}
      {entry.nodeType === "decision" && entry.form === "rules" && (
        <span className="trace__detail mono trace__rules">
          {entry.rules.map((rule) => (
            <span key={rule.index} className="trace__rule">
              rule {rule.index + 1}: <EvaluatedConditionView condition={rule.condition} /> →{" "}
              <strong className={`bool bool--${rule.result}`}>{String(rule.result)}</strong>
            </span>
          ))}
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
          {entry.retry && (
            <span className={`badge badge--attempt${entry.retry.exhausted ? " badge--exhausted" : ""}`} title="Attempt within this visit of the step (its retry policy)">
              attempt {entry.retry.attempt}/{entry.retry.maxAttempts}
              {entry.retry.exhausted ? " · retries exhausted" : ""}
            </span>
          )}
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
      {entry.nodeType === "wait" && (
        <span className="trace__detail">
          ⏸ suspended · waiting for <strong>{entry.event.label}</strong>
        </span>
      )}
      {entry.nodeType === "resume" && (
        <span className="trace__detail">
          ▶ received <strong>{entry.event.label}</strong> (suspended at step {entry.suspendedAtStep}) <code>{JSON.stringify(entry.payload)}</code>
        </span>
      )}
      {(entry.nodeType === "stateUpdate" || entry.nodeType === "outcome") &&
        Object.entries(entry.values ?? {})
          .filter(([, operand]) => operand.fn)
          .map(([key, operand]) => (
            <span key={`computed-${key}`} className="trace__detail mono">
              {key} = {describeOperandTree(operand)} = <strong>{formatValue(operand.value)}</strong>
            </span>
          ))}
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
          took <strong>{describeBranch(entry.transition, system, entry.nodeId)}</strong> → {entry.transition.to}
        </span>
      )}
    </>
  );
}

/** The branch a transition took, in words: "true", "case “Already registered”", "otherwise", … */
function describeBranch(transition: Transition, system: SystemDefinition, nodeId: string): string {
  const node = system.nodes.find((n) => n.id === nodeId);
  const branch = node ? nodeBranches(node).find((b) => b.via === transition.via && b.index === transition.index && b.to === transition.to) : undefined;
  switch (transition.via) {
    case "onTrue":
      return "true branch";
    case "onFalse":
      return "false branch";
    case "case":
      return `case ${(transition.index ?? 0) + 1}${branch?.label ? ` “${branch.label}”` : ""}`;
    case "rule":
      return `rule ${(transition.index ?? 0) + 1}${branch?.label ? ` “${branch.label}”` : ""}`;
    case "otherwise":
      return branch?.label && branch.label !== "otherwise" ? `otherwise “${branch.label}”` : "otherwise";
    case "retry":
      return "retry";
    default:
      return transition.via;
  }
}

/** An evaluated condition inline, with the parts skipped by short-circuiting greyed out. */
export function EvaluatedConditionView({ condition }: { condition: EvaluatedCondition }) {
  if (!condition.evaluated) {
    return (
      <span className="trace__skipped" title="Not evaluated: the result was already decided">
        {describeCondition(condition.condition, true)}
      </span>
    );
  }
  if ("all" in condition || "any" in condition) {
    const parts = "all" in condition ? condition.all : condition.any;
    const word = "all" in condition ? " and " : " or ";
    return (
      <>
        (
        {parts.map((part, i) => (
          <span key={i}>
            {i > 0 ? word : ""}
            <EvaluatedConditionView condition={part} />
          </span>
        ))}
        )
      </>
    );
  }
  if ("not" in condition) {
    return (
      <>
        not <EvaluatedConditionView condition={condition.not} />
      </>
    );
  }
  return (
    <>
      {condition.left.ref ?? ""} <strong>{formatOperand(condition.left)}</strong> {operatorSymbol(condition.op)}{" "}
      {condition.right.ref ? `${condition.right.ref} ` : ""}
      <strong>{formatValue(condition.right.value)}</strong>
    </>
  );
}

/** A computed operand with its resolved arguments: "state.availableBalance (10000) − input.amount (2500)". */
function describeOperandTree(operand: Operand, nested = false): string {
  if (!operand.fn || !operand.args) return operand.ref ? `${operand.ref} (${formatValue(operand.value)})` : formatValue(operand.value);
  const [a, b] = operand.args;
  const text = `${describeOperandTree(a!, true)} ${operand.fn === "add" ? "+" : "−"} ${describeOperandTree(b!, true)}`;
  return nested ? `(${text})` : text;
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
  // Visits only: a wait node's resumption is shown with the visit it ends, not as a second run.
  const allEntries = result?.trace.filter((e) => e.nodeId === node.id) ?? [];
  const entries = allEntries.filter(isNodeVisit);
  const resumeOf = (step: number) => allEntries.find((e) => e.nodeType === "resume" && e.suspendedAtStep === step);
  const awaited = node.type === "wait" ? system.events.find((e) => e.id === node.event) : undefined;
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
        {node.type === "decision" && node.condition && (
          <>
            <Row k="Condition">
              <code>{describeCondition(node.condition)}</code>
            </Row>
            <Row k="If true">{node.onTrue}</Row>
            <Row k="If false">{node.onFalse}</Row>
          </>
        )}
        {node.type === "decision" && node.match && (
          <>
            <Row k="Matches">
              <code>{node.match.ref}</code>
            </Row>
            {nodeBranches(node).map((b) => (
              <Row key={`${b.via}-${b.index ?? ""}`} k={b.via === "otherwise" ? "Otherwise" : `Case ${(b.index ?? 0) + 1}`}>
                {b.label} → {b.to}
              </Row>
            ))}
          </>
        )}
        {node.type === "decision" && node.rules && (
          <>
            {node.rules.map((rule, i) => (
              <Row key={i} k={`Rule ${i + 1}`}>
                {rule.label ? `${rule.label}: ` : ""}
                <code>{describeCondition(rule.when)}</code> → {rule.to}
              </Row>
            ))}
            <Row k="Otherwise">
              {node.otherwise?.label ? `${node.otherwise.label} → ` : ""}
              {node.otherwise?.to}
            </Row>
          </>
        )}
        {node.type === "stateUpdate" &&
          Object.entries(node.set).map(([key, v]) => (
            <Row key={key} k={`Sets ${key}`}>
              <code>{describeValue(v)}</code>
            </Row>
          ))}
        {node.type === "wait" && (
          <>
            <Row k="Waits for">{awaited?.label ?? node.event}</Row>
            {Object.entries(awaited?.payload ?? {}).map(([key, field]) => (
              <Row key={key} k={`Payload ${key}`}>
                {field.label} <span className="muted">({field.type})</span>
              </Row>
            ))}
          </>
        )}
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
          {entry.nodeType === "wait" &&
            (() => {
              const resumed = resumeOf(entry.step);
              if (resumed?.nodeType !== "resume") {
                return result?.status === "suspended" && result.waiting.nodeId === node.id && result.steps === entry.step ? (
                  <div className="inspector__label">Waiting now</div>
                ) : null;
              }
              return (
                <>
                  <div className="inspector__label">
                    Resumed at step {resumed.step} · {resumed.event.label}
                  </div>
                  <pre className="code-block">{JSON.stringify(resumed.payload, null, 2)}</pre>
                </>
              );
            })()}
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
  const steps = (id: string) => result?.trace.filter((e) => e.nodeId === id && isNodeVisit(e)).map((e) => e.step) ?? [];
  const members = new Set(subprocess.nodes);
  // Exits: every transition from a member to a non-member, grouped by target.
  const exits = new Map<string, Array<{ from: string; branch: string | null; taken: boolean }>>();
  for (const id of subprocess.nodes) {
    for (const { via, index, to, label } of nodeBranches(nodes.get(id)!)) {
      if (members.has(to)) continue;
      const taken = !!result?.trace.some((e) => e.nodeId === id && e.transition?.via === via && e.transition.index === index && e.transition.to === to);
      exits.set(to, [...(exits.get(to) ?? []), { from: id, branch: label, taken }]);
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
      {result?.status === "suspended" && members.has(result.waiting.nodeId) && (
        <div className="result-card result-card--suspended">
          ⏸ Waiting inside, at <strong>{result.waiting.label}</strong>, for <strong>{result.waiting.event.label}</strong>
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
