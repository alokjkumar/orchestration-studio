/**
 * The simulation engine. `simulate` is pure and deterministic: it performs
 * no I/O, reads no clock and uses no randomness. Every run gets its own copy
 * of state, and the caller's definition and scenario are never mutated.
 */
import {
  CheckpointSchema,
  checkFieldValue,
  computedArgs,
  computedFunction,
  decisionForm,
  matchDomain,
  checkMock,
  checkResponse,
  findResponseField,
  joinPath,
  DEFAULT_MAX_STEPS,
  DeliveredEventSchema,
  ScenarioRunSchema,
  canonicalJson,
  findForbiddenKeys,
  formatZodIssues,
  matchesInputType,
  validateSystem,
} from "./schema";
import type {
  FunctionName,
  ComputedValue,
  Checkpoint,
  ComponentRef,
  Condition,
  EvaluatedCondition,
  DeliveredEvent,
  EventDeclaration,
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
  ResumeResult,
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
// Functions for computed values. Arity is declared (and validated) in schema.ts.
// ---------------------------------------------------------------------------

const FUNCTION_IMPLEMENTATIONS: Record<FunctionName, (args: number[]) => number> = {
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
 * @param scenario   { input?, mocks?, events? } – mocks are keyed by operation id. A response
 *                   object replaces that operation's default response for every call;
 *                   an array of response objects is consumed one entry per call. Events are
 *                   delivered in order, one each time the run suspends at a wait node.
 *
 * A run that reaches a wait node with no scenario event left returns status "suspended"
 * with a checkpoint that resume() continues.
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

  const parsed = parseScenario(system, scenario);
  if (!parsed.ok) return failure(system.id, warnings, parsed.error);

  const input = resolveInput(system, parsed.input);
  if (!input.ok) return failure(system.id, warnings, input.error);

  const run = startRun(system, input.value, parsed.mocks, options.maxSteps ?? system.maxSteps ?? DEFAULT_MAX_STEPS, warnings);
  // Validation guarantees exactly one trigger and that every transition target exists.
  let result = advance(run, system.nodes.find((n) => n.type === "trigger")!);

  // Scenario events go through exactly the same path as resume(), on the live run.
  let delivered = 0;
  while (result.status === "suspended" && delivered < parsed.events.length) {
    const resumed = deliver(run, parsed.events[delivered]!);
    delivered += 1;
    if (!resumed.accepted) return errorResult(run, resumed.rejection);
    result = resumed.result;
  }
  const left = parsed.events.length - delivered;
  if (left > 0 && result.status === "completed") {
    // Like an exhausted mock sequence: a scenario that does not match the flow fails loudly.
    return errorResult(run, {
      code: "UNEXPECTED_EVENT",
      message: `${left} scenario ${left === 1 ? "event was" : "events were"} not delivered: the run reached outcome "${result.outcome.label}" at step ${result.steps} without waiting for ${left === 1 ? "it" : "them"} (next: "${parsed.events[delivered]!.event}").`,
      nodeId: result.outcome.nodeId,
    });
  }
  return result;
}

/**
 * Continue a suspended run by delivering one event to it. Pure: neither the checkpoint
 * nor the event is mutated, so the same checkpoint can be resumed any number of times,
 * for example with different events to explore alternative outcomes.
 *
 * The event is REJECTED (nothing advances) when the definition is invalid, the
 * checkpoint is malformed, belongs to another system, was taken against a different
 * definition (STALE_CHECKPOINT) or is internally inconsistent, or when the event is
 * malformed, undeclared, not the one the wait node expects, or has an invalid payload.
 */
export function resume(definition: unknown, checkpoint: unknown, event: unknown): ResumeResult {
  const validation = validateSystem(definition);
  if (!validation.ok) {
    return reject({ code: "INVALID_DEFINITION", message: "The system definition is invalid.", issues: validation.errors });
  }
  const { system, warnings } = validation;

  const issues = [...findForbiddenKeys(checkpoint)];
  const parsed = CheckpointSchema.safeParse(checkpoint);
  if (!parsed.success) issues.push(...formatZodIssues(parsed.error));
  if (issues.length > 0 || !parsed.success) {
    return reject({ code: "INVALID_CHECKPOINT", message: "The checkpoint is malformed.", issues });
  }
  const cp = structuredClone(parsed.data) as unknown as Checkpoint;

  if (cp.systemId !== system.id) {
    return reject({ code: "INVALID_CHECKPOINT", message: `The checkpoint belongs to system "${cp.systemId}", not "${system.id}".` });
  }
  if (cp.definition !== canonicalJson(system)) {
    return reject({
      code: "STALE_CHECKPOINT",
      message: "The definition has changed since this run was suspended. A suspended run is never resumed against a modified definition; start a new run.",
    });
  }
  const problems = checkCheckpointConsistency(system, cp);
  if (problems.length > 0) {
    return reject({ code: "INVALID_CHECKPOINT", message: "The checkpoint is inconsistent.", issues: problems });
  }

  return deliver(restoreRun(system, cp, warnings), event);
}

/**
 * True for a trace entry that is an execution of its node. False for lifecycle entries
 * (a "resume" entry records that a suspended wait node received its event; the wait
 * node's execution is its "wait" entry). Use it for per-node execution counts.
 */
export function isNodeVisit(entry: TraceEntry): boolean {
  return entry.nodeType !== "resume";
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
  /** Latest payload per event id, for this run only. */
  events: Map<string, JsonObject>;
  mocks: Record<string, MockResponse>;
  /** Calls made so far per operation id, for this run only (selects the next sequence entry). */
  invocations: Map<string, number>;
  components: Map<string, ComponentRef>;
}

/** One execution, from the trigger to an outcome, across any number of suspensions. */
interface Run {
  system: SystemDefinition;
  /** Canonical JSON of the definition, stored in every checkpoint. */
  definition: string;
  nodes: Map<string, Node>;
  ctx: Context;
  trace: TraceEntry[];
  stateChanges: RecordedStateChange[];
  step: number;
  maxSteps: number;
  warnings: SimulationResult["warnings"];
  /** The wait node the run is suspended at, if any. */
  waitingAt: string | null;
}

function startRun(
  system: SystemDefinition,
  input: ResolvedInput,
  mocks: Record<string, MockResponse>,
  maxSteps: number,
  warnings: SimulationResult["warnings"],
): Run {
  return {
    system,
    definition: canonicalJson(system),
    nodes: new Map(system.nodes.map((n) => [n.id, n])),
    ctx: {
      system,
      input,
      state: structuredClone(system.initialState),
      responses: new Map(),
      events: new Map(),
      mocks,
      invocations: new Map(),
      components: componentRefs(system),
    },
    trace: [],
    stateChanges: [],
    step: 0,
    maxSteps,
    warnings,
    waitingAt: null,
  };
}

/** Rebuild a run from a validated, consistent (and already copied) checkpoint. */
function restoreRun(system: SystemDefinition, cp: Checkpoint, warnings: SimulationResult["warnings"]): Run {
  return {
    system,
    definition: cp.definition,
    nodes: new Map(system.nodes.map((n) => [n.id, n])),
    ctx: {
      system,
      input: cp.run.input,
      state: cp.state,
      responses: new Map(Object.entries(cp.responses)),
      events: new Map(Object.entries(cp.events)),
      mocks: cp.run.mocks,
      invocations: new Map(Object.entries(cp.invocations)),
      components: componentRefs(system),
    },
    trace: cp.trace,
    stateChanges: cp.stateChanges,
    step: cp.step,
    maxSteps: cp.run.maxSteps,
    warnings,
    waitingAt: cp.waitingAt,
  };
}

function componentRefs(system: SystemDefinition): Map<string, ComponentRef> {
  return new Map(system.components.map((c) => [c.id, { id: c.id, label: c.label }]));
}

/** Execute nodes from `node` until an outcome, an error or a wait node. */
function advance(run: Run, start: Node): SimulationResult {
  let node = start;
  run.waitingAt = null;
  try {
    for (;;) {
      if (run.step >= run.maxSteps) {
        throw new RunError(
          "STEP_LIMIT_EXCEEDED",
          `Execution exceeded the step limit of ${run.maxSteps} steps before reaching an outcome (next node: "${node.id}").`,
        );
      }
      run.step += 1;
      const entry = executeNode(node, run.ctx, run.step, retryAttempt(run.trace.at(-1), node));
      run.trace.push(entry);
      for (const change of entry.stateChanges) run.stateChanges.push({ step: run.step, nodeId: node.id, ...change });

      if (entry.nodeType === "outcome") {
        return {
          ...resultBase(run),
          status: "completed",
          outcome: { nodeId: node.id, label: node.label, result: entry.result, reason: entry.reason },
          ...stopped(run),
        };
      }
      if (entry.nodeType === "wait") {
        run.waitingAt = node.id;
        return {
          ...resultBase(run),
          status: "suspended",
          waiting: { nodeId: node.id, label: node.label, event: entry.event },
          checkpoint: checkpointOf(run),
          ...stopped(run),
        };
      }
      node = run.nodes.get(entry.transition!.to)!;
    }
  } catch (err) {
    if (!(err instanceof RunError)) throw err;
    return errorResult(run, { code: err.code, message: err.message, nodeId: node.id });
  }
}

/**
 * The attempt number for the next call of a service node with a retry policy. Attempts
 * belong to one visit of the node: only the node's own retry transition continues the
 * count. Entering it any other way (from another node, a business loop back, or after a
 * resumption) starts again at 1. The operation's invocation counter is separate and
 * never restarts.
 */
function retryAttempt(previous: TraceEntry | undefined, node: Node): number {
  if (node.type !== "service" || !node.retry) return 1;
  if (previous?.nodeType === "service" && previous.nodeId === node.id && previous.transition?.via === "retry" && previous.retry) {
    return previous.retry.attempt + 1;
  }
  return 1;
}

/**
 * Deliver one event to a suspended run: check it, record the resumption (a lifecycle
 * entry that consumes one step) and continue from the wait node's `next`.
 * A rejected event leaves the run exactly as it was.
 */
function deliver(run: Run, raw: unknown): ResumeResult {
  const waitNode = run.nodes.get(run.waitingAt!) as NodeOfType<"wait">;
  const checked = checkEvent(run.system, waitNode, raw);
  if (!checked.ok) return reject(checked.rejection);

  if (run.step >= run.maxSteps) {
    return {
      accepted: true,
      result: errorResult(run, {
        code: "STEP_LIMIT_EXCEEDED",
        message: `Execution exceeded the step limit of ${run.maxSteps} steps before reaching an outcome (resuming "${waitNode.id}").`,
        nodeId: waitNode.id,
      }),
    };
  }
  const suspendedAtStep = run.step;
  run.step += 1;
  run.ctx.events.set(checked.event.id, checked.payload);
  run.trace.push({
    step: run.step,
    nodeId: waitNode.id,
    label: waitNode.label,
    component: waitNode.component ? run.ctx.components.get(waitNode.component)! : null,
    nodeType: "resume",
    lifecycle: true,
    event: { id: checked.event.id, label: checked.event.label },
    payload: structuredClone(checked.payload),
    suspendedAtStep,
    stateChanges: [],
    transition: { via: "next", to: waitNode.next },
  });
  return { accepted: true, result: advance(run, run.nodes.get(waitNode.next)!) };
}

// Result fields are assembled in a fixed order so results of synchronous runs are
// byte-identical to those of the engine before suspension existed.
function resultBase(run: Run) {
  return { systemId: run.system.id, input: run.ctx.input, trace: run.trace, stateChanges: run.stateChanges, warnings: run.warnings };
}

function stopped(run: Run) {
  return { finalState: structuredClone(run.ctx.state), steps: run.step };
}

function errorResult(run: Run, error: SimulationError): SimulationResult {
  return { ...resultBase(run), status: "error", error, ...stopped(run) };
}

function reject(rejection: SimulationError): ResumeResult {
  return { accepted: false, rejection };
}

function checkpointOf(run: Run): Checkpoint {
  return structuredClone({
    version: 2,
    systemId: run.system.id,
    definition: run.definition,
    run: { input: run.ctx.input, mocks: run.ctx.mocks, maxSteps: run.maxSteps },
    state: run.ctx.state,
    responses: Object.fromEntries(run.ctx.responses),
    events: Object.fromEntries(run.ctx.events),
    invocations: Object.fromEntries(run.ctx.invocations),
    trace: run.trace,
    stateChanges: run.stateChanges,
    step: run.step,
    waitingAt: run.waitingAt!,
  });
}

// ---------------------------------------------------------------------------
// Events and checkpoints
// ---------------------------------------------------------------------------

type CheckedEvent =
  | { ok: true; event: EventDeclaration; payload: JsonObject }
  | { ok: false; rejection: SimulationError };

/** An event is accepted only if it is well-formed, declared, the one awaited, and its payload matches. */
function checkEvent(system: SystemDefinition, waitNode: NodeOfType<"wait">, raw: unknown): CheckedEvent {
  const at = { nodeId: waitNode.id };
  const unsafe = findForbiddenKeys(raw);
  const parsed = DeliveredEventSchema.safeParse(raw);
  const shapeIssues = [...unsafe, ...(parsed.success ? [] : formatZodIssues(parsed.error))];
  if (shapeIssues.length > 0 || !parsed.success) {
    return { ok: false, rejection: { code: "INVALID_EVENT", message: 'The event is malformed: expected { "event": "<id>", "payload": { ... } }.', issues: shapeIssues, ...at } };
  }
  const { event: id, payload } = parsed.data;
  const declaration = system.events.find((e) => e.id === id);
  if (!declaration) {
    return { ok: false, rejection: { code: "INVALID_EVENT", message: `Unknown event "${id}".`, issues: [{ path: "event", message: `event "${id}" is not declared` }], ...at } };
  }
  if (id !== waitNode.event) {
    return {
      ok: false,
      rejection: { code: "UNEXPECTED_EVENT", message: `"${waitNode.label}" is waiting for event "${waitNode.event}", not "${id}".`, ...at },
    };
  }
  const issues: ValidationIssue[] = [];
  for (const key of Object.keys(payload)) {
    if (!Object.hasOwn(declaration.payload, key)) issues.push({ path: `payload.${key}`, message: `unknown payload field "${key}"` });
  }
  const value: JsonObject = {};
  for (const [key, field] of Object.entries(declaration.payload)) {
    if (!Object.hasOwn(payload, key)) {
      issues.push({ path: `payload.${key}`, message: `required payload field "${key}" (${field.label}) is missing` });
    } else if (!matchesInputType(payload[key], field.type)) {
      issues.push({ path: `payload.${key}`, message: `expected ${field.type}, got ${JSON.stringify(payload[key])}` });
    } else if (field.values && !field.values.some((allowed) => allowed === payload[key])) {
      issues.push({ path: `payload.${key}`, message: `${JSON.stringify(payload[key])} is not one of: ${field.values.map((v) => JSON.stringify(v)).join(", ")}` });
    } else {
      value[key] = payload[key] as Primitive;
    }
  }
  if (issues.length > 0) {
    return { ok: false, rejection: { code: "INVALID_EVENT", message: `The payload of event "${id}" is invalid.`, issues, ...at } };
  }
  return { ok: true, event: declaration, payload: value };
}

/**
 * Check that a structurally valid checkpoint, taken against this exact definition, is
 * internally consistent. An inconsistent checkpoint is rejected, never repaired.
 */
function checkCheckpointConsistency(system: SystemDefinition, cp: Checkpoint): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const add = (path: string, message: string) => issues.push({ path, message });
  const nodes = new Map(system.nodes.map((n) => [n.id, n]));
  const { trace } = cp;

  // Where the run is waiting.
  const waitNode = nodes.get(cp.waitingAt);
  if (!waitNode || waitNode.type !== "wait") add("waitingAt", `"${cp.waitingAt}" is not a wait node`);

  // Steps and limits.
  if (cp.step !== trace.length) add("step", `step is ${cp.step} but the trace has ${trace.length} entries`);
  if (cp.step > cp.run.maxSteps) add("step", `step ${cp.step} exceeds the step limit of ${cp.run.maxSteps}`);

  // The trace: a connected path from the trigger to the suspension.
  trace.forEach((entry, i) => {
    const at = `trace[${i}]`;
    if (entry.step !== i + 1) add(`${at}.step`, `expected step ${i + 1}, got ${entry.step}`);
    const node = nodes.get(entry.nodeId);
    if (!node) return add(`${at}.nodeId`, `unknown node "${entry.nodeId}"`);
    const expectedType = entry.nodeType === "resume" ? "wait" : entry.nodeType;
    if (node.type !== expectedType) add(`${at}.nodeType`, `"${entry.nodeId}" is a ${node.type} node, not ${entry.nodeType}`);
    if (i === 0 && node.type !== "trigger") add(at, "the trace must start at the trigger");
    if (node.type === "outcome") add(at, "a suspended run cannot have reached an outcome");
    if ((entry.nodeType === "wait" || entry.nodeType === "resume") && node.type === "wait" && entry.event.id !== node.event) {
      add(`${at}.event`, `"${entry.nodeId}" waits for "${node.event}", not "${entry.event.id}"`);
    }
    const next = trace[i + 1];
    if (!next) return;
    if (entry.nodeType === "wait") {
      if (next.nodeType !== "resume" || next.nodeId !== entry.nodeId) add(`trace[${i + 1}]`, `a suspension at "${entry.nodeId}" must be followed by its resumption`);
    } else if (entry.transition?.to !== next.nodeId) {
      add(`trace[${i + 1}]`, `"${next.nodeId}" does not follow "${entry.nodeId}"`);
    }
    if (next.nodeType === "resume" && entry.nodeType !== "wait") add(`trace[${i + 1}]`, "a resumption must follow a suspension");
  });
  trace.forEach((entry, i) => checkRetryEntry(nodes, entry, trace[i - 1], `trace[${i}]`, add));
  const last = trace.at(-1)!;
  if (last.nodeType !== "wait" || last.nodeId !== cp.waitingAt) add(`trace[${trace.length - 1}]`, `the trace must end with the suspension at "${cp.waitingAt}"`);

  // State: replaying the recorded changes from initialState must give the stored state.
  const initialKeys = Object.keys(system.initialState).sort().join(",");
  if (Object.keys(cp.state).sort().join(",") !== initialKeys) add("state", "state keys do not match the definition's initialState");
  const replayed: State = structuredClone(system.initialState);
  cp.stateChanges.forEach((change, i) => {
    const at = `stateChanges[${i}]`;
    if (change.step > cp.step || trace[change.step - 1]?.nodeId !== change.nodeId) add(at, `step ${change.step} is not a step of "${change.nodeId}" in the trace`);
    if (!Object.hasOwn(replayed, change.key)) return add(`${at}.key`, `unknown state key "${change.key}"`);
    if (replayed[change.key] !== change.before) add(`${at}.before`, `state.${change.key} was ${JSON.stringify(replayed[change.key])}, not ${JSON.stringify(change.before)}`);
    replayed[change.key] = change.after;
  });
  for (const [key, value] of Object.entries(cp.state)) {
    if (Object.hasOwn(replayed, key) && replayed[key] !== value) add(`state.${key}`, `does not match the recorded state changes`);
  }

  // Input and mocks: fixed for the execution, and valid for this definition.
  const input = resolveInput(system, cp.run.input);
  if (!input.ok) for (const issue of input.error.issues ?? []) add(`run.${issue.path}`, issue.message);
  for (const key of Object.keys(system.input)) {
    if (!Object.hasOwn(cp.run.input, key)) add(`run.input.${key}`, `the resolved input has no value for "${key}"`);
  }
  for (const issue of checkScenarioMocks(system, cp.run.mocks)) add(`run.${issue.path}`, issue.message);

  // Invocation counters and latest responses must match the service calls in the trace,
  // and every recorded response must satisfy its contract: a checkpoint must not be a way
  // to feed the workflow a response that no scenario could have mocked.
  const calls = new Map<string, Extract<TraceEntry, { nodeType: "service" }>[]>();
  trace.forEach((entry, i) => {
    if (entry.nodeType !== "service") return;
    calls.set(entry.operation.id, [...(calls.get(entry.operation.id) ?? []), entry]);
    const operation = system.operations.find((o) => o.id === entry.operation.id);
    if (!operation) return; // reported by the node checks
    for (const issue of checkResponse(operation, entry.response)) add(`trace[${i}].response${issue.path ? `.${issue.path}` : ""}`, issue.message);
  });
  for (const op of new Set([...calls.keys(), ...Object.keys(cp.invocations)])) {
    const made = calls.get(op) ?? [];
    if ((cp.invocations[op] ?? 0) !== made.length) add(`invocations.${op}`, `the trace records ${made.length} calls, not ${cp.invocations[op] ?? 0}`);
    const latest = made.at(-1);
    if (latest && (!Object.hasOwn(cp.responses, op) || canonicalJson(cp.responses[op]) !== canonicalJson(latest.response))) {
      add(`responses.${op}`, "does not match the latest call's response in the trace");
    }
  }
  for (const op of Object.keys(cp.responses)) {
    if (!calls.has(op)) add(`responses.${op}`, `operation "${op}" has not been called`);
  }

  // Received event payloads must match the resumptions in the trace.
  const received = new Map<string, JsonObject>();
  for (const entry of trace) if (entry.nodeType === "resume") received.set(entry.event.id, entry.payload);
  for (const id of new Set([...received.keys(), ...Object.keys(cp.events)])) {
    const latest = received.get(id);
    if (!latest) add(`events.${id}`, `event "${id}" has not been received`);
    else if (!Object.hasOwn(cp.events, id) || canonicalJson(cp.events[id]) !== canonicalJson(latest)) add(`events.${id}`, "does not match the latest payload in the trace");
  }

  return issues;
}

/**
 * A service entry's retry fields and transition must be exactly what the engine would
 * have recorded: attempts count up within one visit, a retry only follows a retryable
 * status with attempts left, and "exhausted" marks the last retryable attempt.
 */
function checkRetryEntry(
  nodes: Map<string, Node>,
  entry: TraceEntry,
  previous: TraceEntry | undefined,
  at: string,
  add: (path: string, message: string) => void,
): void {
  const node = nodes.get(entry.nodeId);
  if (entry.nodeType !== "service" || node?.type !== "service") {
    if (entry.transition?.via === "retry") add(`${at}.transition`, "only a service node with a retry policy can retry");
    return;
  }
  if (!node.retry) {
    if (entry.retry) add(`${at}.retry`, `"${node.id}" has no retry policy`);
    if (entry.transition?.via === "retry") add(`${at}.transition`, `"${node.id}" has no retry policy`);
    return;
  }
  if (!entry.retry) return add(`${at}.retry`, `"${node.id}" has a retry policy, so every call records its attempt`);
  const expected = retryAttempt(previous, node);
  const { attempt, maxAttempts, exhausted } = entry.retry;
  if (attempt !== expected) add(`${at}.retry.attempt`, `expected attempt ${expected} of this visit, got ${attempt}`);
  if (maxAttempts !== node.retry.maxAttempts) add(`${at}.retry.maxAttempts`, `"${node.id}" allows ${node.retry.maxAttempts} attempts, not ${maxAttempts}`);
  const retryable = node.retry.on.includes(entry.response.status as string);
  const again = retryable && attempt < node.retry.maxAttempts;
  if (exhausted !== (retryable && !again)) add(`${at}.retry.exhausted`, `should be ${retryable && !again}`);
  const via = entry.transition?.via;
  if (via !== (again ? "retry" : "next") || entry.transition?.to !== (again ? node.id : node.next)) {
    add(`${at}.transition`, again ? `status "${String(entry.response.status)}" with attempts left must retry "${node.id}"` : `must continue to "${node.next}"`);
  }
}

function executeNode(node: Node, ctx: Context, step: number, attempt: number): TraceEntry {
  const common = {
    step,
    nodeId: node.id,
    label: node.label,
    component: node.component ? ctx.components.get(node.component)! : null,
  };

  switch (node.type) {
    case "trigger":
      return { ...common, nodeType: "trigger", stateChanges: [], transition: { via: "next", to: node.next } };

    case "service": {
      const call = executeService(node, ctx);
      if (!node.retry) return { ...common, ...call, stateChanges: [], transition: { via: "next", to: node.next } };
      // The contract guarantees a declared status (validation requires statuses for a retry).
      const retryable = node.retry.on.includes(call.response.status as string);
      const again = retryable && attempt < node.retry.maxAttempts;
      return {
        ...common,
        ...call,
        retry: { attempt, maxAttempts: node.retry.maxAttempts, exhausted: retryable && !again },
        stateChanges: [],
        transition: again ? { via: "retry", to: node.id } : { via: "next", to: node.next },
      };
    }

    case "decision":
      return { ...common, ...executeDecision(node, ctx), stateChanges: [] };

    case "stateUpdate": {
      const { values, stateChanges } = applySet(node.set, ctx);
      return { ...common, nodeType: "stateUpdate", values, stateChanges, transition: { via: "next", to: node.next } };
    }

    case "wait": {
      // The node's visit: the run suspends here (see advance()). resume() records the
      // event's arrival as a separate lifecycle entry.
      const event = ctx.system.events.find((e) => e.id === node.event)!;
      return { ...common, nodeType: "wait", event: { id: event.id, label: event.label }, stateChanges: [], transition: null };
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
      if (!node.set) return { ...common, nodeType: "outcome", result: node.result, reason, stateChanges: [], transition: null };
      const { values, stateChanges } = applySet(node.set, ctx);
      return { ...common, nodeType: "outcome", result: node.result, reason, values, stateChanges, transition: null };
    }
  }
}

/** Resolve every value of a `set` first, then write them: a failure leaves state untouched. */
function applySet(set: Record<string, ValueSource>, ctx: Context): { values: Record<string, Operand>; stateChanges: StateChange[] } {
  const values: Record<string, Operand> = {};
  const written: State = {};
  for (const [key, source] of Object.entries(set)) {
    const operand = resolveOperand(source, ctx);
    if (Array.isArray(operand.value)) throw new RunError("TYPE_MISMATCH", `Cannot assign an array to state key "${key}".`);
    values[key] = operand;
    written[key] = operand.value;
  }
  return { values, stateChanges: writeState(ctx, written) };
}

function executeDecision(node: NodeOfType<"decision">, ctx: Context) {
  switch (decisionForm(node)) {
    case "binary": {
      const condition = evaluateCondition(node.condition!, ctx);
      return {
        nodeType: "decision" as const,
        form: "binary" as const,
        condition,
        result: condition.result,
        transition: condition.result ? { via: "onTrue" as const, to: node.onTrue! } : { via: "onFalse" as const, to: node.onFalse! },
      };
    }
    case "match": {
      const ref = node.match!.ref;
      const found = lookupReference(ref, ctx);
      const cases = node.cases!;
      let matched: number | "otherwise";
      let value: Operand & { missing?: true };
      if (!found.exists) {
        // Absent is never a value. Only an optional field may be absent (validation makes
        // sure a "missing" case or "otherwise" handles it); anything else is a modelling error.
        const missingCase = cases.findIndex((c) => c.missing);
        if (missingCase < 0 && !matchDomain(ctx.system, ref).mayBeMissing) resolveReference(ref, ctx); // throws, explaining why
        matched = missingCase >= 0 ? missingCase : "otherwise";
        value = { ref, value: null, missing: true };
      } else {
        const resolved = resolveReference(ref, ctx);
        value = { ref, value: resolved };
        const index = cases.findIndex((c) => !c.missing && (Array.isArray(c.is) ? c.is : [c.is]).some((v) => v === resolved));
        matched = index >= 0 ? index : "otherwise";
      }
      if (matched === "otherwise" && !node.otherwise) {
        // Unreachable for a valid definition with contract-checked data; kept as a guard.
        throw new RunError("INVALID_REFERENCE", `No case of "${node.label}" matches ${describeOperand(value)}, and it has no "otherwise".`);
      }
      return {
        nodeType: "decision" as const,
        form: "match" as const,
        value,
        matched,
        transition: matched === "otherwise" ? { via: "otherwise" as const, to: node.otherwise!.to } : { via: "case" as const, to: cases[matched]!.to, index: matched },
      };
    }
    case "rules": {
      const tried: Array<{ index: number; condition: EvaluatedCondition; result: boolean }> = [];
      let matched: number | "otherwise" = "otherwise";
      for (const [index, rule] of node.rules!.entries()) {
        const condition = evaluateCondition(rule.when, ctx);
        tried.push({ index, condition, result: condition.result });
        if (condition.result) {
          matched = index;
          break;
        }
      }
      return {
        nodeType: "decision" as const,
        form: "rules" as const,
        rules: tried,
        matched,
        transition:
          matched === "otherwise" ? { via: "otherwise" as const, to: node.otherwise!.to } : { via: "rule" as const, to: node.rules![matched]!.to, index: matched },
      };
    }
  }
}

/**
 * Evaluate a condition left to right. "all" stops at the first false part and "any" at
 * the first true part; the parts not evaluated are recorded as such, so a later part may
 * safely read something an earlier part checked (e.g. a field present only for one status).
 */
function evaluateCondition(condition: Condition, ctx: Context): EvaluatedCondition & { evaluated: true } {
  if ("all" in condition || "any" in condition) {
    const isAll = "all" in condition;
    const parts = isAll ? condition.all : condition.any;
    const evaluated: EvaluatedCondition[] = [];
    let result = isAll;
    for (const part of parts) {
      if (result !== isAll) {
        evaluated.push({ evaluated: false, condition: part });
        continue;
      }
      const e = evaluateCondition(part, ctx);
      evaluated.push(e);
      if (e.result !== isAll) result = e.result;
    }
    return isAll ? { evaluated: true, all: evaluated, result } : { evaluated: true, any: evaluated, result };
  }
  if ("not" in condition) {
    const inner = evaluateCondition(condition.not, ctx);
    return { evaluated: true, not: inner, result: !inner.result };
  }
  const { op } = condition;
  // "hasType" inspects the left reference without requiring it to exist or be primitive.
  const left = op === "hasType" ? resolveTypedOperand(condition.left, ctx) : resolveOperand(condition.left, ctx);
  const right = resolveOperand(condition.right, ctx);
  const result = op === "hasType" ? left.type === right.value : compare(op, left.value, right.value);
  return { evaluated: true, left, op, right, result };
}

function executeService(node: NodeOfType<"service">, ctx: Context) {
  const operation = ctx.system.operations.find((o) => o.id === node.operation)!;
  // Resolve the request first: a request that cannot be resolved is a definition error,
  // and it neither counts as a call nor consumes a mocked response.
  const request = node.request ? resolveRequest(node.request, ctx) : undefined;
  for (const [field, operand] of Object.entries(request ?? {})) {
    const spec = operation.request?.[field];
    const problem = spec ? checkFieldValue(spec, operand.value) : null;
    if (problem) {
      throw new RunError(
        "CONTRACT_VIOLATION",
        `Request field "${field}" of "${operation.id}" (${describeOperand(operand)}) breaks the operation's contract: ${problem}.`,
      );
    }
  }

  const invocation = (ctx.invocations.get(operation.id) ?? 0) + 1;
  const mock = Object.hasOwn(ctx.mocks, operation.id) ? ctx.mocks[operation.id]! : undefined;
  let selected: JsonObject;
  let responseSource: "default" | "scenario" | "sequence";
  let sequenceLength: number | undefined;
  if (mock === undefined) {
    selected = operation.default as JsonObject;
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
  if ("ref" in source) return { ref: source.ref, value: resolveReference(source.ref, ctx) };
  return compute(source, ctx);
}

/**
 * A computed value: resolve the arguments left to right, require safe integers, apply
 * the function, and require a safe integer result. The operand records the whole tree.
 */
function compute(source: ComputedValue, ctx: Context): Operand {
  const fn = computedFunction(source)!;
  const args = computedArgs(source).map((arg) => resolveOperand(arg, ctx));
  const numbers = args.map((arg, i) => {
    if (!Number.isSafeInteger(arg.value)) {
      throw new RunError("TYPE_MISMATCH", `"${fn}" argument ${i + 1} (${describeOperand(arg)}) must be a safe integer.`);
    }
    return arg.value as number;
  });
  const value = FUNCTION_IMPLEMENTATIONS[fn](numbers);
  if (!Number.isSafeInteger(value)) {
    throw new RunError("UNSAFE_ARITHMETIC", `"${fn}" of ${numbers.join(" and ")} is ${value}, which is outside the safe integer range.`);
  }
  return { fn, args, value };
}

/** Resolve "<scope>.<path>" to a primitive, following own properties only. */
function resolveReference(ref: string, ctx: Context): Primitive {
  const found = lookupReference(ref, ctx);
  if (!found.exists) {
    throw new RunError("INVALID_REFERENCE", `Reference "${ref}" could not be resolved: ${describeMissing(ref, found.missingSegment, ctx)}`);
  }
  if (found.value !== null && typeof found.value === "object") {
    throw new RunError("TYPE_MISMATCH", `Reference "${ref}" resolved to an object or array, not a primitive value.`);
  }
  return found.value as Primitive;
}

/** Why a reference found nothing: for a response field, in terms of the contract. */
function describeMissing(ref: string, missingSegment: string, ctx: Context): string {
  const [scope, operationId, field] = ref.split(".");
  if (scope === "responses" && field !== undefined) {
    const operation = ctx.system.operations.find((o) => o.id === operationId);
    const declared = operation ? findResponseField(operation, field) : undefined;
    const status = ctx.responses.get(operationId!)?.status;
    if (declared && declared.statuses !== "all" && !declared.statuses.includes(String(status))) {
      return `"${field}" is only part of a "${operationId}" response with status ${declared.statuses.map((s) => `"${s}"`).join(" or ")}, and the latest response has status ${JSON.stringify(status)}. Route on the status before reading it.`;
    }
    if (declared?.spec.optional) {
      return `the optional field "${field}" is absent from the latest "${operationId}" response. Check for it first (a "missing" match case, or hasType "missing").`;
    }
  }
  return `"${missingSegment}" does not exist.`;
}

/**
 * Resolve the left operand of "hasType": like resolveOperand, but a missing field
 * or a non-primitive value is reported as its type instead of failing. Calling a
 * response of an operation that has not run is still an INVALID_REFERENCE error,
 * because that is a definition mistake, not data.
 */
function resolveTypedOperand(source: ValueSource, ctx: Context): Operand & { type: ResolvedType } {
  if (!("ref" in source)) {
    const operand = resolveOperand(source, ctx); // rejected by validation
    return { ...operand, type: typeOf(operand.value as JsonValue) };
  }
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
  } else if (scope === "events") {
    const [eventId, ...inner] = path;
    current = ctx.events.get(eventId!);
    if (current === undefined) {
      throw new RunError(
        "INVALID_REFERENCE",
        `Reference "${ref}": event "${eventId}" has not been received earlier in this execution.`,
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
): Resolved<{ input: Record<string, unknown>; mocks: Record<string, MockResponse>; events: DeliveredEvent[] }> {
  // Same safety check as definitions: reserved keys are rejected anywhere.
  const unsafe = findForbiddenKeys(raw);
  const parsed = ScenarioRunSchema.safeParse(raw);
  const issues: ValidationIssue[] = [...unsafe, ...(parsed.success ? [] : formatZodIssues(parsed.error))];

  if (parsed.success) issues.push(...checkScenarioMocks(system, parsed.data.mocks));
  if (issues.length > 0 || !parsed.success) {
    return { ok: false, error: { code: "INVALID_SCENARIO", message: "The scenario is invalid.", issues } };
  }
  return {
    ok: true,
    input: structuredClone(parsed.data.input),
    mocks: structuredClone(parsed.data.mocks) as Record<string, MockResponse>,
    events: structuredClone(parsed.data.events),
  };
}

/** Every mock must name a declared operation and satisfy its contract. */
function checkScenarioMocks(system: SystemDefinition, mocks: Record<string, unknown>): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  for (const [op, mock] of Object.entries(mocks)) {
    const operation = system.operations.find((o) => o.id === op);
    if (!operation) {
      issues.push({ path: `mocks.${op}`, message: `unknown operation "${op}"` });
      continue;
    }
    for (const issue of checkMock(operation, mock)) issues.push({ path: joinPath(`mocks.${op}`, issue.path), message: issue.message });
  }
  return issues;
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
  const actual =
    result.status === "completed"
      ? `outcome "${result.outcome.result}"`
      : result.status === "suspended"
        ? `suspended at "${result.waiting.nodeId}"`
        : `error ${result.error.code}`;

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
  if (expectation.suspended && (result.status !== "suspended" || result.waiting.nodeId !== expectation.suspended.node)) {
    failures.push(`expected to be suspended at "${expectation.suspended.node}", got ${actual}`);
  }
  for (const [key, expected] of Object.entries(expectation.state ?? {})) {
    const value = result.finalState === null ? undefined : result.finalState[key];
    if (value !== expected) failures.push(`expected state.${key} = ${JSON.stringify(expected)}, got ${JSON.stringify(value)}`);
  }
  const visited = new Set(result.trace.map((entry) => entry.nodeId));
  for (const id of expectation.visited ?? []) if (!visited.has(id)) failures.push(`expected node "${id}" to be visited`);
  for (const id of expectation.notVisited ?? []) if (visited.has(id)) failures.push(`expected node "${id}" not to be visited`);
  const called = result.trace.flatMap((entry) => (entry.nodeType === "service" ? [entry.operation.id] : []));
  for (const [op, expected] of Object.entries(expectation.calls ?? {})) {
    const count = called.filter((id) => id === op).length;
    if (count !== expected) failures.push(`expected ${expected} ${expected === 1 ? "call" : "calls"} to "${op}", got ${count}`);
  }
  if (expectation.callOrder && JSON.stringify(expectation.callOrder) !== JSON.stringify(called)) {
    failures.push(`expected calls in order [${expectation.callOrder.join(", ")}], got [${called.join(", ")}]`);
  }
  return failures;
}
