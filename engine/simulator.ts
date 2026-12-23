/**
 * The simulation engine. `simulate` is pure and deterministic: it performs
 * no I/O, reads no clock and uses no randomness. Every run gets its own copy
 * of state, and the caller's definition and scenario are never mutated.
 */
import {
  DEFAULT_MAX_STEPS,
  ScenarioRunSchema,
  findForbiddenKeys,
  formatZodIssues,
  matchesInputType,
  validateSystem,
} from "./schema";
import type {
  ActionName,
  ComponentRef,
  ErrorCode,
  JsonObject,
  JsonValue,
  MockResponse,
  Node,
  NodeOfType,
  Operand,
  Operator,
  Primitive,
  RecordedStateChange,
  ResolvedType,
  ResolvedInput,
  ScenarioExpectation,
  SimulateOptions,
  SimulationError,
  SimulationResult,
  State,
  StateChange,
  SystemDefinition,
  TraceEntry,
  ValidationIssue,
  ValueSource,
} from "./types";

// ---------------------------------------------------------------------------
// Supported actions. Arity is declared (and validated) in schema.ts.
// ---------------------------------------------------------------------------

const ACTION_IMPLEMENTATIONS: Record<ActionName, (args: number[]) => number> = {
  add: ([a, b]) => a! + b!,
  subtract: ([a, b]) => a! - b!,
};

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Validate and execute a system definition against one scenario.
 *
 * @param definition raw system definition (e.g. parsed system.json)
 * @param scenario   { input?, mocks? } – mocks are keyed by operation id. A response
 *                   object replaces that operation's default response for every call;
 *                   an array of response objects is consumed one entry per call
 */
export function simulate(definition: unknown, scenario: unknown = {}, options: SimulateOptions = {}): SimulationResult {
  const validation = validateSystem(definition);
  if (!validation.ok) {
    return failure(null, [], {
      code: "INVALID_DEFINITION",
      message: "The system definition is invalid.",
      issues: validation.errors,
    });
  }
  const { system, warnings } = validation;

  const run = parseScenario(system, scenario);
  if (!run.ok) return failure(system.id, warnings, run.error);

  const input = resolveInput(system, run.input);
  if (!input.ok) return failure(system.id, warnings, input.error);

  return execute(system, input.value, run.mocks, options.maxSteps ?? system.maxSteps ?? DEFAULT_MAX_STEPS, warnings);
}

// ---------------------------------------------------------------------------
// Execution
// ---------------------------------------------------------------------------

/** Thrown inside the run loop; converted to an error result. */
class RunError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
  ) {
    super(message);
  }
}

interface Context {
  system: SystemDefinition;
  input: ResolvedInput;
  state: State;
  /** Latest response per operation id, for this run only. */
  responses: Map<string, JsonObject>;
  mocks: Record<string, MockResponse>;
  /** Calls made so far per operation id, for this run only (selects the next sequence entry). */
  invocations: Map<string, number>;
  components: Map<string, ComponentRef>;
}

function execute(
  system: SystemDefinition,
  input: ResolvedInput,
  mocks: Record<string, MockResponse>,
  maxSteps: number,
  warnings: SimulationResult["warnings"],
): SimulationResult {
  const ctx: Context = {
    system,
    input,
    state: structuredClone(system.initialState),
    responses: new Map(),
    mocks,
    invocations: new Map(),
    components: new Map(system.components.map((c) => [c.id, { id: c.id, label: c.label }])),
  };
  const nodes = new Map(system.nodes.map((n) => [n.id, n]));
  const trace: TraceEntry[] = [];
  const stateChanges: RecordedStateChange[] = [];
  const base = { systemId: system.id, input, trace, stateChanges, warnings };

  // Validation guarantees exactly one trigger and that every transition target exists.
  let node: Node = system.nodes.find((n) => n.type === "trigger")!;
  let step = 0;

  try {
    for (;;) {
      if (step >= maxSteps) {
        throw new RunError(
          "STEP_LIMIT_EXCEEDED",
          `Execution exceeded the step limit of ${maxSteps} steps before reaching an outcome (next node: "${node.id}").`,
        );
      }
      step += 1;
      const entry = executeNode(node, ctx, step);
      trace.push(entry);
      for (const change of entry.stateChanges) stateChanges.push({ step, nodeId: node.id, ...change });

      if (entry.nodeType === "outcome") {
        return {
          ...base,
          status: "completed",
          outcome: { nodeId: node.id, label: node.label, result: entry.result, reason: entry.reason },
          finalState: structuredClone(ctx.state),
          steps: step,
        };
      }
      node = nodes.get(entry.transition!.to)!;
    }
  } catch (err) {
    if (!(err instanceof RunError)) throw err;
    return {
      ...base,
      status: "error",
      error: { code: err.code, message: err.message, nodeId: node.id },
      finalState: structuredClone(ctx.state),
      steps: step,
    };
  }
}

function executeNode(node: Node, ctx: Context, step: number): TraceEntry {
  const common = {
    step,
    nodeId: node.id,
    label: node.label,
    component: node.component ? ctx.components.get(node.component)! : null,
  };

  switch (node.type) {
    case "trigger":
      return { ...common, nodeType: "trigger", stateChanges: [], transition: { via: "next", to: node.next } };

    case "service":
      return { ...common, ...executeService(node, ctx), stateChanges: [], transition: { via: "next", to: node.next } };

    case "decision": {
      const { op } = node.condition;
      // "hasType" inspects the left reference without requiring it to exist or be primitive.
      const left = op === "hasType" ? resolveTypedOperand(node.condition.left, ctx) : resolveOperand(node.condition.left, ctx);
      const right = resolveOperand(node.condition.right, ctx);
      const result = op === "hasType" ? left.type === right.value : compare(op, left.value, right.value);
      return {
        ...common,
        nodeType: "decision",
        left,
        op: node.condition.op,
        right,
        result,
        stateChanges: [],
        transition: result ? { via: "onTrue", to: node.onTrue } : { via: "onFalse", to: node.onFalse },
      };
    }

    case "action": {
      const args = node.args.map((source) => resolveOperand(source, ctx));
      const numbers = args.map((arg, i) => {
        if (!Number.isSafeInteger(arg.value)) {
          throw new RunError(
            "TYPE_MISMATCH",
            `Action "${node.action}" argument ${i + 1} (${describeOperand(arg)}) must be a safe integer.`,
          );
        }
        return arg.value as number;
      });
      const result = ACTION_IMPLEMENTATIONS[node.action](numbers);
      if (!Number.isSafeInteger(result)) {
        throw new RunError(
          "UNSAFE_ARITHMETIC",
          `Action "${node.action}" produced ${result}, which is outside the safe integer range.`,
        );
      }
      const stateChanges = writeState(ctx, { [node.assignTo]: result });
      return {
        ...common,
        nodeType: "action",
        action: node.action,
        args,
        result,
        assignTo: node.assignTo,
        stateChanges,
        transition: { via: "next", to: node.next },
      };
    }

    case "stateUpdate": {
      // Resolve everything before writing so a failure leaves state untouched.
      const values: State = {};
      for (const [key, source] of Object.entries(node.set)) {
        const { value } = resolveOperand(source, ctx);
        if (Array.isArray(value)) throw new RunError("TYPE_MISMATCH", `Cannot assign an array to state key "${key}".`);
        values[key] = value;
      }
      return {
        ...common,
        nodeType: "stateUpdate",
        stateChanges: writeState(ctx, values),
        transition: { via: "next", to: node.next },
      };
    }

    case "outcome": {
      let reason: string | null = null;
      if (node.reason) {
        const operand = resolveOperand(node.reason, ctx);
        if (operand.value !== null && typeof operand.value !== "string") {
          throw new RunError("TYPE_MISMATCH", `Outcome reason (${describeOperand(operand)}) must be a string or null.`);
        }
        reason = operand.value;
      }
      return { ...common, nodeType: "outcome", result: node.result, reason, stateChanges: [], transition: null };
    }
  }
}

function executeService(node: NodeOfType<"service">, ctx: Context) {
  const operation = ctx.system.operations.find((o) => o.id === node.operation)!;
  // Resolve the request first: a request that cannot be resolved is a definition error,
  // and it neither counts as a call nor consumes a mocked response.
  const request = node.request ? resolveRequest(node.request, ctx) : undefined;

  const invocation = (ctx.invocations.get(operation.id) ?? 0) + 1;
  const mock = Object.hasOwn(ctx.mocks, operation.id) ? ctx.mocks[operation.id]! : undefined;
  let selected: JsonObject;
  let responseSource: "default" | "scenario" | "sequence";
  let sequenceLength: number | undefined;
  if (mock === undefined) {
    selected = operation.response as JsonObject;
    responseSource = "default";
  } else if (Array.isArray(mock)) {
    // Never repeat the last entry or fall back to the default: running out is a gap in
    // the scenario, not something the simulated service did.
    if (invocation > mock.length) {
      throw new RunError(
        "MOCK_SEQUENCE_EXHAUSTED",
        `Operation "${operation.id}" (${operation.label}) was called ${invocation} times, but the scenario's mock sequence has only ${mock.length} ${mock.length === 1 ? "response" : "responses"}.`,
      );
    }
    selected = mock[invocation - 1]!;
    responseSource = "sequence";
    sequenceLength = mock.length;
  } else {
    selected = mock;
    responseSource = "scenario";
  }
  ctx.invocations.set(operation.id, invocation);

  const response = structuredClone(selected);
  ctx.responses.set(operation.id, response);
  return {
    nodeType: "service" as const,
    target: ctx.components.get(node.target)!,
    operation: { id: operation.id, label: operation.label },
    response: structuredClone(response),
    responseSource,
    invocation,
    ...(sequenceLength !== undefined ? { sequenceLength } : {}),
    ...(request ? { request } : {}),
  };
}

/** Resolve every request field to a primitive, with the same rules as any other reference. */
function resolveRequest(request: Record<string, ValueSource>, ctx: Context): Record<string, Operand> {
  const resolved: Record<string, Operand> = {};
  for (const [field, source] of Object.entries(request)) resolved[field] = resolveOperand(source, ctx);
  return resolved;
}

function writeState(ctx: Context, values: State): StateChange[] {
  return Object.entries(values).map(([key, after]) => {
    const before = ctx.state[key]!;
    ctx.state[key] = after;
    return { key, before, after };
  });
}

// ---------------------------------------------------------------------------
// Values, references and comparisons
// ---------------------------------------------------------------------------

function resolveOperand(source: ValueSource | { value: Primitive[] }, ctx: Context): Operand {
  if ("value" in source) return { value: source.value };
  return { ref: source.ref, value: resolveReference(source.ref, ctx) };
}

/** Resolve "<scope>.<path>" to a primitive, following own properties only. */
function resolveReference(ref: string, ctx: Context): Primitive {
  const found = lookupReference(ref, ctx);
  if (!found.exists) {
    throw new RunError("INVALID_REFERENCE", `Reference "${ref}" could not be resolved: "${found.missingSegment}" does not exist.`);
  }
  if (found.value !== null && typeof found.value === "object") {
    throw new RunError("TYPE_MISMATCH", `Reference "${ref}" resolved to an object or array, not a primitive value.`);
  }
  return found.value as Primitive;
}

/**
 * Resolve the left operand of "hasType": like resolveOperand, but a missing field
 * or a non-primitive value is reported as its type instead of failing. Calling a
 * response of an operation that has not run is still an INVALID_REFERENCE error,
 * because that is a definition mistake, not data.
 */
function resolveTypedOperand(source: ValueSource, ctx: Context): Operand & { type: ResolvedType } {
  if ("value" in source) return { value: source.value, type: typeOf(source.value) }; // rejected by validation
  const found = lookupReference(source.ref, ctx);
  if (!found.exists) return { ref: source.ref, value: null, type: "missing" };
  const type = typeOf(found.value);
  return { ref: source.ref, value: type === "object" || type === "array" ? null : (found.value as Primitive), type };
}

function typeOf(value: JsonValue): ResolvedType {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  if (typeof value === "object") return "object";
  return typeof value as "number" | "string" | "boolean";
}

type Lookup = { exists: true; value: JsonValue } | { exists: false; missingSegment: string };

/** Walk "<scope>.<path>" over own properties only, reporting the first absent segment. */
function lookupReference(ref: string, ctx: Context): Lookup {
  const [scope, ...path] = ref.split(".");
  let current: JsonValue | undefined;
  let rest: string[];

  if (scope === "responses") {
    const [operationId, ...inner] = path;
    current = ctx.responses.get(operationId!);
    if (current === undefined) {
      throw new RunError(
        "INVALID_REFERENCE",
        `Reference "${ref}": operation "${operationId}" has not been called earlier in this execution.`,
      );
    }
    rest = inner;
  } else {
    current = scope === "input" ? ctx.input : ctx.state;
    rest = path;
  }

  for (const segment of rest) {
    if (current === null || typeof current !== "object" || Array.isArray(current) || !Object.hasOwn(current, segment)) {
      return { exists: false, missingSegment: segment };
    }
    current = current[segment];
  }
  return { exists: true, value: current as JsonValue };
}

/**
 * Comparison semantics (no implicit coercion):
 * - eq / neq: operands must share a type, or one must be null; strict equality.
 * - gt / gte / lt / lte: both operands must be finite numbers.
 * - in: left is a primitive; right is a literal array; strict-equality membership.
 */
export function compare(op: Operator, left: Primitive | Primitive[], right: Primitive | Primitive[]): boolean {
  if (op === "hasType") {
    // Needs the operand's type, which a bare value cannot express for missing fields; see resolveTypedOperand.
    throw new RunError("TYPE_MISMATCH", 'Operator "hasType" is evaluated from a typed operand, not by compare().');
  }
  if (Array.isArray(left)) throw new RunError("TYPE_MISMATCH", `Left operand of "${op}" must not be an array.`);

  if (op === "in") {
    if (!Array.isArray(right)) throw new RunError("TYPE_MISMATCH", `Right operand of "in" must be an array.`);
    return right.some((candidate) => candidate === left);
  }
  if (Array.isArray(right)) throw new RunError("TYPE_MISMATCH", `Right operand of "${op}" must not be an array.`);

  if (op === "eq" || op === "neq") {
    if (left !== null && right !== null && typeof left !== typeof right) {
      throw new RunError(
        "TYPE_MISMATCH",
        `Cannot compare ${typeName(left)} ${JSON.stringify(left)} with ${typeName(right)} ${JSON.stringify(right)} using "${op}".`,
      );
    }
    return op === "eq" ? left === right : left !== right;
  }

  if (typeof left !== "number" || typeof right !== "number" || !Number.isFinite(left) || !Number.isFinite(right)) {
    throw new RunError(
      "TYPE_MISMATCH",
      `Operator "${op}" requires two numbers (got ${typeName(left)} ${JSON.stringify(left)} and ${typeName(right)} ${JSON.stringify(right)}).`,
    );
  }
  switch (op) {
    case "gt":
      return left > right;
    case "gte":
      return left >= right;
    case "lt":
      return left < right;
    case "lte":
      return left <= right;
  }
}

function typeName(value: Primitive): string {
  return value === null ? "null" : typeof value;
}

function describeOperand(operand: Operand): string {
  const value = JSON.stringify(operand.value);
  return operand.ref ? `${operand.ref} = ${value}` : value;
}

// ---------------------------------------------------------------------------
// Scenario and input resolution
// ---------------------------------------------------------------------------

type Resolved<T> = { ok: true } & T | { ok: false; error: SimulationError };

function parseScenario(
  system: SystemDefinition,
  raw: unknown,
): Resolved<{ input: Record<string, unknown>; mocks: Record<string, MockResponse> }> {
  // Same safety check as definitions: reserved keys are rejected anywhere.
  const unsafe = findForbiddenKeys(raw);
  const parsed = ScenarioRunSchema.safeParse(raw);
  const issues: ValidationIssue[] = [...unsafe, ...(parsed.success ? [] : formatZodIssues(parsed.error))];

  if (parsed.success) {
    for (const op of Object.keys(parsed.data.mocks)) {
      if (!system.operations.some((o) => o.id === op)) issues.push({ path: `mocks.${op}`, message: `unknown operation "${op}"` });
    }
  }
  if (issues.length > 0 || !parsed.success) {
    return { ok: false, error: { code: "INVALID_SCENARIO", message: "The scenario is invalid.", issues } };
  }
  return {
    ok: true,
    input: structuredClone(parsed.data.input),
    mocks: structuredClone(parsed.data.mocks) as Record<string, MockResponse>,
  };
}

function resolveInput(system: SystemDefinition, raw: Record<string, unknown>): Resolved<{ value: ResolvedInput }> {
  const issues: ValidationIssue[] = [];
  const value: ResolvedInput = {};

  for (const key of Object.keys(raw)) {
    if (!Object.hasOwn(system.input, key)) issues.push({ path: `input.${key}`, message: `unknown input field "${key}"` });
  }
  for (const [key, field] of Object.entries(system.input)) {
    const provided = Object.hasOwn(raw, key);
    const candidate = provided ? raw[key] : field.default;
    if (candidate === undefined) {
      issues.push({ path: `input.${key}`, message: `required input "${key}" (${field.label}) is missing` });
    } else if (!matchesInputType(candidate, field.type)) {
      const hint = field.type === "integer" ? " (integer minor units within the safe integer range)" : "";
      issues.push({ path: `input.${key}`, message: `expected ${field.type}${hint}, got ${JSON.stringify(candidate)}` });
    } else {
      value[key] = candidate as Primitive;
    }
  }

  if (issues.length > 0) {
    return { ok: false, error: { code: "INVALID_INPUT", message: "The scenario input is malformed.", issues } };
  }
  return { ok: true, value };
}

function failure(systemId: string | null, warnings: SimulationResult["warnings"], error: SimulationError): SimulationResult {
  return { status: "error", error, systemId, input: null, trace: [], stateChanges: [], finalState: null, warnings, steps: 0 };
}

// ---------------------------------------------------------------------------
// Scenario expectations
// ---------------------------------------------------------------------------

/** Compare a result with a scenario's expectations. Returns unmet expectations (empty if all met). */
export function checkExpectations(result: SimulationResult, expectation: ScenarioExpectation): string[] {
  const failures: string[] = [];
  const actual = result.status === "completed" ? `outcome "${result.outcome.result}"` : `error ${result.error.code}`;

  if (expectation.outcome) {
    if (result.status !== "completed" || result.outcome.result !== expectation.outcome.result) {
      failures.push(`expected outcome "${expectation.outcome.result}", got ${actual}`);
    } else if (expectation.outcome.reason !== undefined && result.outcome.reason !== expectation.outcome.reason) {
      failures.push(`expected reason ${JSON.stringify(expectation.outcome.reason)}, got ${JSON.stringify(result.outcome.reason)}`);
    }
  }
  if (expectation.error && (result.status !== "error" || result.error.code !== expectation.error.code)) {
    failures.push(`expected error ${expectation.error.code}, got ${actual}`);
  }
  for (const [key, expected] of Object.entries(expectation.state ?? {})) {
    const value = result.finalState === null ? undefined : result.finalState[key];
    if (value !== expected) failures.push(`expected state.${key} = ${JSON.stringify(expected)}, got ${JSON.stringify(value)}`);
  }
  const visited = new Set(result.trace.map((entry) => entry.nodeId));
  for (const id of expectation.visited ?? []) if (!visited.has(id)) failures.push(`expected node "${id}" to be visited`);
  for (const id of expectation.notVisited ?? []) if (visited.has(id)) failures.push(`expected node "${id}" not to be visited`);
  return failures;
}
