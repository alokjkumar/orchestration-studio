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

const SERVICE_INTERACTIONS_PATH = new URL("../../../tests/fixtures/service-interactions.json", import.meta.url);

/**
 * The frozen service-interactions fixture: request payloads, a lookup retried on one node,
 * and a submit retried through a second node that calls the same operation.
 */
export function serviceInteractionsRaw(): any {
  return JSON.parse(readFileSync(SERVICE_INTERACTIONS_PATH, "utf8"));
}

const MODELLING_CONSTRUCTS_PATH = new URL("../../../tests/fixtures/modelling-constructs.json", import.meta.url);

/** The frozen modelling-constructs fixture: contracts, every decision form, a retry, computed values and an outcome set. */
export function modellingConstructsRaw(): any {
  return JSON.parse(readFileSync(MODELLING_CONSTRUCTS_PATH, "utf8"));
}

/** A valid grouping of the fixture's submit attempts (both submit nodes) into one subprocess. */
export function serviceInteractionsPresentation(): any {
  return {
    subprocesses: [
      {
        id: "submit-with-retries",
        label: "Submit with retries",
        nodes: [
          "count-submit-attempt",
          "submit-request",
          "count-resubmit-attempt",
          "resubmit-request",
          "check-submit-readable",
          "check-submit-accepted",
          "check-submit-retryable",
          "check-submit-attempts-left",
          "check-receipt-present",
        ],
      },
    ],
  };
}

const ASYNC_FLOW_PATH = new URL("../../../tests/fixtures/async-flow.json", import.meta.url);

/**
 * The frozen async-flow fixture: a submission that suspends for an approval event (which
 * can ask for a resubmission, so the same event is awaited again) and then for a second signal.
 */
export function asyncFlowRaw(): any {
  return JSON.parse(readFileSync(ASYNC_FLOW_PATH, "utf8"));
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
    operations: [
      { id: "lookup", component: "svc", label: "Lookup", response: { status: { ok: { fields: { score: { type: "integer" } } } } }, default: { status: "ok", score: 10 } },
    ],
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

/**
 * A tiny system with an N-way match (two cases share a target) and a rules decision,
 * for the multi-way edge tests.
 */
export function multiWaySystem(): any {
  return {
    id: "multi-way",
    name: "Multi-way",
    components: [{ id: "svc", label: "Service" }],
    operations: [
      {
        id: "lookup",
        component: "svc",
        label: "Lookup",
        response: { status: { found: { fields: { score: { type: "integer" } } }, missing: {}, unavailable: {}, timeout: {} } },
        default: { status: "found", score: 10 },
      },
    ],
    input: { amount: { type: "integer", label: "Amount", default: 1 } },
    initialState: {},
    nodes: [
      { id: "start", type: "trigger", label: "Start", next: "call" },
      { id: "call", type: "service", label: "Call", component: "svc", target: "svc", operation: "lookup", next: "route" },
      {
        id: "route",
        type: "decision",
        label: "What did it say?",
        match: { ref: "responses.lookup.status" },
        cases: [
          { is: "found", to: "assess", label: "Found" },
          { is: "missing", to: "failed" },
          { is: ["unavailable", "timeout"], to: "failed" },
        ],
      },
      {
        id: "assess",
        type: "decision",
        label: "Assess",
        rules: [
          { when: { all: [{ left: { ref: "responses.lookup.score" }, op: "gte", right: { value: 80 } }, { left: { ref: "input.amount" }, op: "gt", right: { value: 0 } }] }, to: "failed" },
          { when: { left: { ref: "input.amount" }, op: "gt", right: { value: 100 } }, to: "done", label: "Large" },
        ],
        otherwise: { to: "done" },
      },
      { id: "done", type: "outcome", label: "Done", result: "done" },
      { id: "failed", type: "outcome", label: "Failed", result: "failed" },
    ],
  };
}

/** Inline subprocess metadata for the frozen reference flow (valid under every rule). */
export function referencePresentation(): any {
  return {
    subprocesses: [
      {
        id: "validate",
        label: "Validate request",
        nodes: ["check-amount", "check-currency", "reject-invalid-amount", "reject-unsupported-currency"],
        exits: [{ to: "rejected", label: "Invalid request" }],
      },
      { id: "funds", label: "Confirm funds", nodes: ["get-balance", "record-balance", "check-funds", "reject-insufficient-funds"] },
      {
        id: "compliance",
        label: "Screen for compliance",
        nodes: ["screen-compliance", "check-compliance-timeout", "check-compliance-passed", "reject-compliance-timeout", "reject-compliance-failed"],
        exits: [{ to: "rejected", label: "Compliance failed" }],
      },
      {
        id: "settle",
        label: "Reserve funds",
        nodes: ["reserve-funds", "check-reservation", "calculate-remaining-balance", "mark-accepted", "reject-ledger-failure"],
      },
    ],
  };
}
