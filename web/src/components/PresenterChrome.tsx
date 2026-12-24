/**
 * Presenter-mode chrome: a concise outcome banner, a scenario drawer that reuses the
 * Workspace input and mock editors (bound to the same session), and a small card for
 * the selected node. Display only: everything shown comes from the engine's result
 * and the definition.
 */
import type { ReactNode } from "react";
import type { ScenarioDefinition } from "../../../engine/types";
import { isSubprocess, type PresentedNode } from "../lib/collapse";
import type { RunState } from "./ResultPanel";

/** "high_fraud_risk" → "high fraud risk": display only, the value itself is unchanged. */
export function readable(text: string): string {
  return text.replace(/_/g, " ");
}

export function OutcomeBanner({
  run,
  scenario,
  modified,
  onReset,
  canReset,
  extra,
}: {
  run: RunState;
  scenario: ScenarioDefinition | null;
  modified: boolean;
  onReset: () => void;
  canReset: boolean;
  /** E.g. the "Resumed · Restart simulation" bar. */
  extra?: ReactNode;
}) {
  let body: ReactNode;
  let tone = "neutral";
  let kicker = "Outcome";
  switch (run.kind) {
    case "none":
      body = <span className="banner__muted">No simulation</span>;
      break;
    case "invalid-definition":
      tone = "invalid";
      body = <span>The definition currently has errors; showing the last valid diagram.</span>;
      break;
    case "blocked":
      tone = "invalid";
      body = <span>Not simulated: {run.problems.length} input problem{run.problems.length > 1 ? "s" : ""} (open “Adjust scenario”).</span>;
      break;
    case "result": {
      const { result, expectation } = run;
      if (result.status === "error") {
        tone = "error";
        body = (
          <>
            <span className="banner__value">Simulation error</span>
            <span className="banner__reason">{result.error.message}</span>
          </>
        );
      } else if (result.status === "suspended") {
        tone = "waiting";
        kicker = "Waiting";
        body = (
          <>
            <span className="banner__value">⏸ {result.waiting.event.label}</span>
            <span className="banner__reason">at {result.waiting.label}</span>
          </>
        );
      } else {
        tone = "outcome";
        body = (
          <>
            <span className="banner__value">{result.outcome.label}</span>
            {result.outcome.reason && <span className="banner__reason">{readable(result.outcome.reason)}</span>}
          </>
        );
      }
      if (scenario && expectation?.checked) {
        body = (
          <>
            {body}
            <span className={`banner__check ${expectation.failures.length ? "banner__check--fail" : "banner__check--pass"}`}>
              {expectation.failures.length ? "✗ differs from scenario" : "✓ as expected"}
            </span>
          </>
        );
      }
    }
  }
  return (
    <div className={`banner banner--${tone}`} role="status" aria-live="polite">
      <span className="banner__kicker">{kicker}</span>
      {body}
      {extra}
      {modified && (
        <span className="banner__modified">
          <span className="badge badge--edited">Modified</span>
          <button className="button button--small" onClick={onReset} disabled={!canReset}>
            Reset
          </button>
        </span>
      )}
    </div>
  );
}

export function ScenarioDrawer({ open, onClose, children }: { open: boolean; onClose: () => void; children: ReactNode }) {
  if (!open) return null;
  return (
    <aside className="drawer" aria-label="Adjust scenario">
      <div className="panel__header">
        <span>Adjust scenario</span>
        <button className="link" onClick={onClose}>
          close
        </button>
      </div>
      <div className="drawer__body">{children}</div>
    </aside>
  );
}

export function NodeCard({ node, onClose, onExpand }: { node: PresentedNode; onClose: () => void; onExpand: (id: string) => void }) {
  return (
    <div className="node-card" role="dialog" aria-label={node.label}>
      <button className="link node-card__close" onClick={onClose} aria-label="Close">
        ✕
      </button>
      <div className="node-card__label">{node.label}</div>
      {node.description && <p>{node.description}</p>}
      {!isSubprocess(node) && node.merged && (
        <>
          <p className="muted">Every way the workflow can end “{node.result}”:</p>
          <ul>
            {node.merged.map((m) => (
              <li key={m.id}>
                {m.label}
                {m.reason && <span className="muted"> · {m.reason}</span>}
              </li>
            ))}
          </ul>
        </>
      )}
      {isSubprocess(node) && (
        <button className="button button--small" onClick={() => onExpand(node.id)}>
          Show the {node.members.length} steps inside
        </button>
      )}
    </div>
  );
}
