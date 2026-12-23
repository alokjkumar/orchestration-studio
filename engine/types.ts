/**
 * Types for system definitions (inferred from the Zod schemas) and for
 * simulation results. The trace types are the contract the future
 * visualisation layer will consume.
 */
import type { z } from "zod";
import type {
  ACTION_NAMES,
  ERROR_CODES,
  INPUT_TYPES,
  NodeSchema,
  OPERATORS,
  PrimitiveSchema,
  ScenarioRunSchema,
  ScenarioSchema,
  SystemSchema,
} from "./schema";

// ---------------------------------------------------------------------------
// Definitions
// ---------------------------------------------------------------------------

export type SystemDefinition = z.output<typeof SystemSchema>;
export type Node = z.output<typeof NodeSchema>;
export type NodeType = Node["type"];
export type NodeOfType<T extends NodeType> = Extract<Node, { type: T }>;
export type Component = SystemDefinition["components"][number];
export type Operation = SystemDefinition["operations"][number];
export type InputField = SystemDefinition["input"][string];
export type InputType = (typeof INPUT_TYPES)[number];
export type Operator = (typeof OPERATORS)[number];
export type ActionName = (typeof ACTION_NAMES)[number];
export type Primitive = z.output<typeof PrimitiveSchema>;
export type ValueSource = { ref: string } | { value: Primitive };
export type JsonValue = Primitive | JsonValue[] | { [key: string]: JsonValue };
export type JsonObject = { [key: string]: JsonValue };

export type State = Record<string, Primitive>;
export type ResolvedInput = Record<string, Primitive>;

export type ScenarioRun = z.input<typeof ScenarioRunSchema>;
export type ScenarioDefinition = z.output<typeof ScenarioSchema>;
export type ScenarioExpectation = ScenarioDefinition["expect"];

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

export interface ValidationIssue {
  /** Location in the definition, e.g. "nodes[3] (check-funds).condition.op". */
  path: string;
  message: string;
}

export interface ValidationWarning {
  code: "UNREACHABLE_NODE";
  nodeId: string;
  message: string;
}

// ---------------------------------------------------------------------------
// Execution trace
// ---------------------------------------------------------------------------

export interface ComponentRef {
  id: string;
  label: string;
}

export interface StateChange {
  key: string;
  before: Primitive;
  after: Primitive;
}

export interface Transition {
  via: "next" | "onTrue" | "onFalse";
  to: string;
}

/** A resolved value plus the reference it came from (absent for literals). */
export interface Operand {
  ref?: string;
  value: Primitive | Primitive[];
  /**
   * Only on the left operand of a "hasType" decision: the actual type of the
   * referenced field. When it is "missing", "object" or "array", `value` is null.
   */
  type?: ResolvedType;
}

/** The type of a value as "hasType" sees it. */
export type ResolvedType = "number" | "string" | "boolean" | "null" | "missing" | "object" | "array";

interface TraceEntryBase {
  step: number;
  nodeId: string;
  label: string;
  /** Owning component, if the node declares one. */
  component: ComponentRef | null;
  stateChanges: StateChange[];
  /** The selected outgoing transition; null for outcome nodes. */
  transition: Transition | null;
}

export type TraceEntry =
  | (TraceEntryBase & { nodeType: "trigger" })
  | (TraceEntryBase & {
      nodeType: "service";
      target: ComponentRef;
      operation: { id: string; label: string };
      response: JsonObject;
      responseSource: "default" | "scenario";
    })
  | (TraceEntryBase & { nodeType: "decision"; left: Operand; op: Operator; right: Operand; result: boolean })
  | (TraceEntryBase & { nodeType: "action"; action: ActionName; args: Operand[]; result: number; assignTo: string })
  | (TraceEntryBase & { nodeType: "stateUpdate" })
  | (TraceEntryBase & { nodeType: "outcome"; result: string; reason: string | null });

/** Flattened state change with its position in the execution. */
export interface RecordedStateChange extends StateChange {
  step: number;
  nodeId: string;
}

// ---------------------------------------------------------------------------
// Results
// ---------------------------------------------------------------------------

export type ErrorCode = (typeof ERROR_CODES)[number];

export interface SimulationError {
  code: ErrorCode;
  message: string;
  /** The node being executed when the error occurred, if any. */
  nodeId?: string;
  /** Detailed problems for definition, scenario and input errors. */
  issues?: ValidationIssue[];
}

export interface Outcome {
  nodeId: string;
  label: string;
  result: string;
  reason: string | null;
}

interface SimulationResultBase {
  systemId: string | null;
  /** Input after defaults were applied; null if input could not be resolved. */
  input: ResolvedInput | null;
  trace: TraceEntry[];
  stateChanges: RecordedStateChange[];
  /** State at termination; null if execution never started. */
  finalState: State | null;
  warnings: ValidationWarning[];
  steps: number;
}

export type SimulationResult =
  | (SimulationResultBase & { status: "completed"; outcome: Outcome })
  | (SimulationResultBase & { status: "error"; error: SimulationError });

export interface SimulateOptions {
  /** Overrides the definition's maxSteps. */
  maxSteps?: number;
}
