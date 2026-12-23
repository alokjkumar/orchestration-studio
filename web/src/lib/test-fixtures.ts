/**
 * Fixtures for frontend unit tests. Uses the engine's frozen framework fixture and
 * small inline systems, never the editable definitions in systems/ (only the
 * generic smoke test reads those).
 */
import { readFileSync } from "node:fs";
import { validateSystem } from "../../../engine/schema";
import type { SystemDefinition } from "../../../engine/types";

const REFERENCE_PATH = new URL("../../../tests/fixtures/reference-flow.json", import.meta.url);

/** Raw text of the frozen reference flow (uses every node type). */
export function referenceText(): string {
  return readFileSync(REFERENCE_PATH, "utf8");
}

export function referenceRaw(): any {
  return JSON.parse(referenceText());
}

export function validated(raw: unknown): SystemDefinition {
  const v = validateSystem(raw);
  if (!v.ok) throw new Error(JSON.stringify(v.errors));
  return v.system;
}

/** A tiny system whose decision sends BOTH branches to the same node. */
export function sameTargetSystem(): any {
  return {
    id: "same-target",
    name: "Same target",
    components: [{ id: "svc", label: "Service" }],
    operations: [{ id: "lookup", component: "svc", label: "Lookup", response: { status: "ok", score: 10 } }],
    input: {
      n: { type: "integer", label: "N", default: 1 },
      name: { type: "string", label: "Name" },
    },
    initialState: { counter: 0 },
    nodes: [
      { id: "start", type: "trigger", label: "Start", next: "call" },
      { id: "call", type: "service", label: "Call", component: "svc", target: "svc", operation: "lookup", next: "check" },
      {
        id: "check",
        type: "decision",
        label: "N positive?",
        condition: { left: { ref: "input.n" }, op: "gt", right: { value: 0 } },
        onTrue: "done",
        onFalse: "done",
      },
      { id: "done", type: "outcome", label: "Done", result: "done" },
    ],
  };
}
