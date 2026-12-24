/**
 * Types for system definitions (inferred from the Zod schemas) and for
 * simulation results. The trace types are the contract the future
 * visualisation layer will consume.
 */
import type { z } from "zod";
import type {
  ACTION_NAMES,
  DeliveredEventSchema,
  ERROR_CODES,
  FieldSpecSchema,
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
/** A declared contract or event payload field: a primitive type plus optional constraints. */
export type FieldSpec = z.output<typeof FieldSpecSchema>;
/** An operation's response contract: shared fields and optional `status` variants. */
export type ResponseContract = Operation["response"];
export type InputField = SystemDefinition["input"][string];
export type EventDeclaration = SystemDefinition["events"][number];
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
/** A scenario mock: a fixed response for every call, or a sequence consumed one response per call. */
export type MockResponse = JsonObject | JsonObject[];
export type ScenarioDefinition = z.output<typeof ScenarioSchema>;
export type ScenarioExpectation = ScenarioDefinition["expect"];
/** An event delivered to a suspended run (a scenario event, or one passed to resume()). */
export type DeliveredEvent = z.input<typeof DeliveredEventSchema>;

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
      /** "default": the operation's response; "scenario": a fixed scenario mock; "sequence": the next entry of a scenario mock sequence. */
      responseSource: "default" | "scenario" | "sequence";
      /**
       * Operation-level call number in this run (1-based), counted across every node that
       * calls this operation. It selects the sequence entry; it is not a per-node count.
       */
      invocation: number;
      /** Length of the scenario's mock sequence; only when responseSource is "sequence". */
      sequenceLength?: number;
      /** The resolved request payload; only when the node declares a request. */
      request?: Record<string, Operand>;
    })
  | (TraceEntryBase & { nodeType: "decision"; left: Operand; op: Operator; right: Operand; result: boolean })
  | (TraceEntryBase & { nodeType: "action"; action: ActionName; args: Operand[]; result: number; assignTo: string })
  | (TraceEntryBase & { nodeType: "stateUpdate" })
  /**
   * A wait node's VISIT: the run reached the node and suspended. transition is null.
   * This is the only entry that counts as an execution of the wait node.
   */
  | (TraceEntryBase & { nodeType: "wait"; event: EventRef })
  /**
   * A LIFECYCLE entry, not a node visit: the suspended run at `nodeId` (a wait node)
   * received its event and continued. It consumes a step and carries the outgoing
   * transition, but it is not a second execution of the wait node (see isNodeVisit()).
   */
  | (TraceEntryBase & { nodeType: "resume"; lifecycle: true; event: EventRef; payload: JsonObject; suspendedAtStep: number })
  | (TraceEntryBase & { nodeType: "outcome"; result: string; reason: string | null });

export interface EventRef {
  id: string;
  label: string;
}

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

/** Where a suspended run is waiting. */
export interface Waiting {
  nodeId: string;
  label: string;
  event: EventRef;
}

/**
 * Everything needed to continue a suspended run: plain JSON, owned by the engine.
 * Callers treat it as opaque and pass it back to resume() unchanged.
 */
export interface Checkpoint {
  version: 1;
  systemId: string;
  /** Canonical JSON of the validated definition the run was started with (staleness check). */
  definition: string;
  /** The run's resolved input, scenario mocks and step limit, fixed for the whole execution. */
  run: { input: ResolvedInput; mocks: Record<string, MockResponse>; maxSteps: number };
  state: State;
  /** Latest response per operation id. */
  responses: Record<string, JsonObject>;
  /** Latest payload per event id. */
  events: Record<string, JsonObject>;
  /** Calls made so far per operation id. */
  invocations: Record<string, number>;
  trace: TraceEntry[];
  stateChanges: RecordedStateChange[];
  /** Steps used so far (equals trace.length). */
  step: number;
  /** The wait node the run is suspended at. */
  waitingAt: string;
}

export type SimulationResult =
  | (SimulationResultBase & { status: "completed"; outcome: Outcome })
  | (SimulationResultBase & { status: "error"; error: SimulationError })
  /** finalState is the state at the suspension. */
  | (SimulationResultBase & { status: "suspended"; waiting: Waiting; checkpoint: Checkpoint });

/**
 * The result of resume(). A rejected event changes nothing: the same checkpoint can be
 * resumed again (with a corrected event, or a different one to explore another path).
 */
export type ResumeResult = { accepted: true; result: SimulationResult } | { accepted: false; rejection: SimulationError };

export interface SimulateOptions {
  /** Overrides the definition's maxSteps. */
  maxSteps?: number;
}
