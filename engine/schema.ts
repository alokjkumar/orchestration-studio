/**
 * Schema and validation for system definitions and scenario files.
 *
 * Validation runs in three passes:
 *   1. Safety: reject prototype-polluting keys anywhere in the raw JSON.
 *   2. Structure: Zod schemas (strict objects, so unknown keys are rejected).
 *   3. Semantics: cross-references, IDs, transitions, reference paths.
 * Unreachable nodes are reported as non-blocking warnings.
 */
import { z } from "zod";
import type {
  Node,
  ScenarioDefinition,
  SystemDefinition,
  ValidationIssue,
  ValidationWarning,
  ValueSource,
} from "./types";

// ---------------------------------------------------------------------------
// Supported vocabulary. Extending the engine starts here.
// ---------------------------------------------------------------------------

export const NODE_TYPES = ["trigger", "service", "decision", "action", "stateUpdate", "outcome"] as const;
export const OPERATORS = ["eq", "neq", "gt", "gte", "lt", "lte", "in", "hasType"] as const;
/**
 * Type names accepted on the right of "hasType". "missing" means the referenced
 * field does not exist. A field holding an object or array matches none of them.
 */
export const VALUE_TYPES = ["number", "string", "boolean", "null", "missing"] as const;
export const INPUT_TYPES = ["string", "integer", "number", "boolean"] as const;
export const REFERENCE_SCOPES = ["input", "state", "responses"] as const;

/** Supported actions and their arity. Implementations live in simulator.ts. */
export const ACTIONS = {
  add: { arity: 2, description: "Sum of two safe integers." },
  subtract: { arity: 2, description: "First safe integer minus the second." },
} as const;
export const ACTION_NAMES = Object.keys(ACTIONS) as [keyof typeof ACTIONS, ...(keyof typeof ACTIONS)[]];

export const ERROR_CODES = [
  "INVALID_DEFINITION",
  "INVALID_SCENARIO",
  "INVALID_INPUT",
  "INVALID_REFERENCE",
  "TYPE_MISMATCH",
  "UNSAFE_ARITHMETIC",
  "STEP_LIMIT_EXCEEDED",
  "MOCK_SEQUENCE_EXHAUSTED",
] as const;

export const DEFAULT_MAX_STEPS = 100;

/** Keys that could reach an object's prototype chain. Rejected everywhere. */
export const FORBIDDEN_KEYS: ReadonlySet<string> = new Set(["__proto__", "prototype", "constructor"]);

// ---------------------------------------------------------------------------
// Primitive building blocks
// ---------------------------------------------------------------------------

const IDENTIFIER_PATTERN = /^[A-Za-z][A-Za-z0-9_-]*$/;

const Identifier = z
  .string()
  .regex(IDENTIFIER_PATTERN, "must start with a letter and contain only letters, digits, '_' or '-'")
  .refine((s) => !FORBIDDEN_KEYS.has(s), "is a reserved name");

const Label = z.string().trim().min(1, "must not be empty");

export const PrimitiveSchema = z.union([z.string(), z.number(), z.boolean(), z.null()]);

const ReferenceSchema = z.string().superRefine((ref, ctx) => {
  const problem = describeReferenceProblem(ref);
  if (problem) ctx.addIssue({ code: "custom", message: problem });
});

const RefSource = z.strictObject({ ref: ReferenceSchema });
const LiteralSource = z.strictObject({ value: PrimitiveSchema });
const ListLiteralSource = z.strictObject({ value: z.array(PrimitiveSchema).min(1, "must not be empty") });

const ValueSourceSchema = z.union([RefSource, LiteralSource], {
  error: () => 'must be { "ref": "<scope>.<path>" } or { "value": <string | number | boolean | null> }',
});

const JsonObjectSchema = z.record(z.string(), z.json());

/**
 * A scenario mock: one response object returned on every call, or an ordered,
 * non-empty sequence of response objects consumed one per call (see simulator.ts).
 * Responses are always objects, so the array form cannot be mistaken for a response.
 */
const MockSchema = z
  .union([JsonObjectSchema, z.array(z.json())], {
    error: () => "must be a response object or a non-empty array of response objects",
  })
  .superRefine((mock, ctx) => {
    if (!Array.isArray(mock)) return;
    if (mock.length === 0) ctx.addIssue({ code: "custom", message: "a response sequence must contain at least one response" });
    mock.forEach((response, i) => {
      if (response === null || typeof response !== "object" || Array.isArray(response)) {
        ctx.addIssue({ code: "custom", path: [i], message: "each response in a sequence must be a JSON object" });
      }
    });
  });

// ---------------------------------------------------------------------------
// Nodes
// ---------------------------------------------------------------------------

const ConditionSchema = z
  .strictObject({
    left: ValueSourceSchema,
    op: z.enum(OPERATORS, { error: (iss) => `unsupported operator ${JSON.stringify(iss.input)}; expected one of: ${OPERATORS.join(", ")}` }),
    right: z.union([RefSource, LiteralSource, ListLiteralSource], {
      error: () => 'must be { "ref": "..." }, { "value": <primitive> } or, for "in", { "value": [<primitive>, ...] }',
    }),
  })
  .superRefine((condition, ctx) => {
    const rightIsList = "value" in condition.right && Array.isArray(condition.right.value);
    if (condition.op === "in" && !rightIsList) {
      ctx.addIssue({ code: "custom", path: ["right"], message: 'operator "in" requires { "value": [<primitive>, ...] }' });
    }
    if (condition.op !== "in" && rightIsList) {
      ctx.addIssue({ code: "custom", path: ["right"], message: `operator "${condition.op}" does not accept an array` });
    }
    if (condition.op === "hasType") {
      if (!("ref" in condition.left)) {
        ctx.addIssue({ code: "custom", path: ["left"], message: 'operator "hasType" requires a reference: { "ref": "..." }' });
      }
      const right = condition.right;
      const typeName = "value" in right ? right.value : undefined;
      if (typeof typeName !== "string" || !(VALUE_TYPES as readonly string[]).includes(typeName)) {
        ctx.addIssue({
          code: "custom",
          path: ["right"],
          message: `operator "hasType" requires { "value": <type> } with type one of: ${VALUE_TYPES.join(", ")} (got ${JSON.stringify("value" in right ? right.value : right)})`,
        });
      }
    }
  });

const nodeBase = {
  id: Identifier,
  label: Label,
  description: z.string().optional(),
  component: Identifier.optional(),
};

const TriggerNodeSchema = z.strictObject({ ...nodeBase, type: z.literal("trigger"), next: Identifier });

const ServiceNodeSchema = z.strictObject({
  ...nodeBase,
  type: z.literal("service"),
  target: Identifier,
  operation: Identifier,
  /** Optional request payload: a flat map of field → value, resolved when the call is made. */
  request: z
    .record(Identifier, ValueSourceSchema)
    .refine((request) => Object.keys(request).length > 0, "must declare at least one field")
    .optional(),
  next: Identifier,
});

const DecisionNodeSchema = z.strictObject({
  ...nodeBase,
  type: z.literal("decision"),
  condition: ConditionSchema,
  onTrue: Identifier,
  onFalse: Identifier,
});

const ActionNodeSchema = z.strictObject({
  ...nodeBase,
  type: z.literal("action"),
  action: z.enum(ACTION_NAMES, {
    error: (iss) => `unsupported action ${JSON.stringify(iss.input)}; expected one of: ${ACTION_NAMES.join(", ")}`,
  }),
  args: z.array(ValueSourceSchema),
  assignTo: Identifier,
  next: Identifier,
});

const StateUpdateNodeSchema = z.strictObject({
  ...nodeBase,
  type: z.literal("stateUpdate"),
  set: z
    .record(Identifier, ValueSourceSchema)
    .refine((set) => Object.keys(set).length > 0, "must assign at least one state key"),
  next: Identifier,
});

const OutcomeNodeSchema = z.strictObject({
  ...nodeBase,
  type: z.literal("outcome"),
  result: z.string().trim().min(1, "must not be empty"),
  reason: ValueSourceSchema.optional(),
});

export const NodeSchema = z.discriminatedUnion(
  "type",
  [TriggerNodeSchema, ServiceNodeSchema, DecisionNodeSchema, ActionNodeSchema, StateUpdateNodeSchema, OutcomeNodeSchema],
  {
    error: (issue) => {
      const input = issue.input as { type?: unknown } | undefined;
      if (input && typeof input === "object" && "type" in input) {
        return `unsupported node type ${JSON.stringify(input.type)}; expected one of: ${NODE_TYPES.join(", ")}`;
      }
      return `node must be an object with a "type" (one of: ${NODE_TYPES.join(", ")})`;
    },
  },
);

// ---------------------------------------------------------------------------
// System definition
// ---------------------------------------------------------------------------

const ComponentSchema = z.strictObject({ id: Identifier, label: Label, description: z.string().optional() });

const OperationSchema = z.strictObject({
  id: Identifier,
  component: Identifier,
  label: Label,
  description: z.string().optional(),
  response: JsonObjectSchema,
});

const InputFieldSchema = z
  .strictObject({
    type: z.enum(INPUT_TYPES, { error: (iss) => `unsupported input type ${JSON.stringify(iss.input)}; expected one of: ${INPUT_TYPES.join(", ")}` }),
    label: Label,
    description: z.string().optional(),
    default: PrimitiveSchema.optional(),
  })
  .superRefine((field, ctx) => {
    if (field.default !== undefined && !matchesInputType(field.default, field.type)) {
      ctx.addIssue({
        code: "custom",
        path: ["default"],
        message: `default ${JSON.stringify(field.default)} is not a valid ${field.type}`,
      });
    }
  });

export const SystemSchema = z.strictObject({
  id: Identifier,
  name: Label,
  description: z.string().optional(),
  maxSteps: z.number().int().positive().max(100_000).optional(),
  components: z.array(ComponentSchema).default([]),
  operations: z.array(OperationSchema).default([]),
  input: z.record(Identifier, InputFieldSchema).default({}),
  initialState: z.record(Identifier, PrimitiveSchema).default({}),
  nodes: z.array(NodeSchema).min(1, "must contain at least one node"),
});

// ---------------------------------------------------------------------------
// Scenarios
// ---------------------------------------------------------------------------

/** The parts of a scenario the simulator needs. Extra keys (name, expect...) are ignored. */
export const ScenarioRunSchema = z.object({
  input: z.record(z.string(), z.unknown()).default({}),
  mocks: z.record(Identifier, MockSchema).default({}),
});

const ExpectationSchema = z
  .strictObject({
    outcome: z.strictObject({ result: z.string().min(1), reason: z.string().nullable().optional() }).optional(),
    error: z.strictObject({ code: z.enum(ERROR_CODES) }).optional(),
    state: z.record(Identifier, PrimitiveSchema).optional(),
    visited: z.array(Identifier).optional(),
    notVisited: z.array(Identifier).optional(),
  })
  .refine((e) => (e.outcome === undefined) !== (e.error === undefined), {
    message: 'must specify exactly one of "outcome" or "error"',
  });

export const ScenarioSchema = z.strictObject({
  name: Identifier,
  description: z.string().optional(),
  input: z.record(z.string(), z.unknown()).default({}),
  mocks: z.record(Identifier, MockSchema).default({}),
  expect: ExpectationSchema,
});

export const ScenarioFileSchema = z.strictObject({ scenarios: z.array(ScenarioSchema).min(1) });

// ---------------------------------------------------------------------------
// Public validation API
// ---------------------------------------------------------------------------

export type SystemValidationResult =
  | { ok: true; system: SystemDefinition; warnings: ValidationWarning[] }
  | { ok: false; errors: ValidationIssue[]; warnings: ValidationWarning[] };

export function validateSystem(raw: unknown): SystemValidationResult {
  const unsafe = findForbiddenKeys(raw);
  if (unsafe.length > 0) return { ok: false, errors: unsafe, warnings: [] };

  const parsed = SystemSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, errors: formatZodIssues(parsed.error), warnings: [] };

  const system = parsed.data;
  const errors = checkSystemSemantics(system);
  if (errors.length > 0) return { ok: false, errors, warnings: [] };

  return { ok: true, system, warnings: findUnreachableNodes(system) };
}

export type ScenarioValidationResult =
  | { ok: true; scenarios: ScenarioDefinition[] }
  | { ok: false; errors: ValidationIssue[] };

/** Validate a scenario file against an already-validated system. */
export function validateScenarioFile(system: SystemDefinition, raw: unknown): ScenarioValidationResult {
  const unsafe = findForbiddenKeys(raw);
  if (unsafe.length > 0) return { ok: false, errors: unsafe };

  const parsed = ScenarioFileSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, errors: formatZodIssues(parsed.error) };

  const errors: ValidationIssue[] = [];
  const nodeIds = new Set(system.nodes.map((n) => n.id));
  const operationIds = new Set(system.operations.map((o) => o.id));
  const outcomeResults = new Set(system.nodes.flatMap((n) => (n.type === "outcome" ? [n.result] : [])));
  const seenNames = new Set<string>();

  parsed.data.scenarios.forEach((scenario, i) => {
    const at = `scenarios[${i}] (${scenario.name})`;
    if (seenNames.has(scenario.name)) errors.push({ path: `${at}.name`, message: `duplicate scenario name "${scenario.name}"` });
    seenNames.add(scenario.name);

    for (const op of Object.keys(scenario.mocks)) {
      if (!operationIds.has(op)) errors.push({ path: `${at}.mocks.${op}`, message: `unknown operation "${op}"` });
    }
    const { expect } = scenario;
    if (expect.outcome && !outcomeResults.has(expect.outcome.result)) {
      errors.push({
        path: `${at}.expect.outcome.result`,
        message: `no outcome node produces result "${expect.outcome.result}"`,
      });
    }
    for (const key of Object.keys(expect.state ?? {})) {
      if (!Object.hasOwn(system.initialState, key)) {
        errors.push({ path: `${at}.expect.state.${key}`, message: `unknown state key "${key}"` });
      }
    }
    for (const list of ["visited", "notVisited"] as const) {
      (expect[list] ?? []).forEach((id, j) => {
        if (!nodeIds.has(id)) errors.push({ path: `${at}.expect.${list}[${j}]`, message: `unknown node "${id}"` });
      });
    }
  });

  return errors.length > 0 ? { ok: false, errors } : { ok: true, scenarios: parsed.data.scenarios };
}

// ---------------------------------------------------------------------------
// Helpers (exported where the simulator shares them)
// ---------------------------------------------------------------------------

export function matchesInputType(value: unknown, type: (typeof INPUT_TYPES)[number]): boolean {
  switch (type) {
    case "string":
      return typeof value === "string";
    case "boolean":
      return typeof value === "boolean";
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "integer":
      return Number.isSafeInteger(value);
  }
}

/** Returns a human-readable problem with a reference string, or null if it is well-formed. */
export function describeReferenceProblem(ref: string): string | null {
  const segments = ref.split(".");
  const [scope, ...path] = segments;
  if (!(REFERENCE_SCOPES as readonly string[]).includes(scope ?? "")) {
    return `reference "${ref}" must start with one of: ${REFERENCE_SCOPES.join(", ")}`;
  }
  if (path.length === 0) return `reference "${ref}" must include a path after "${scope}"`;
  for (const segment of path) {
    if (FORBIDDEN_KEYS.has(segment)) return `reference "${ref}" uses reserved segment "${segment}"`;
    if (!IDENTIFIER_PATTERN.test(segment)) return `reference "${ref}" has invalid segment "${segment}"`;
  }
  return null;
}

export function formatZodIssues(error: z.ZodError): ValidationIssue[] {
  return error.issues.map((issue) => ({ path: formatPath(issue.path) || "(root)", message: issue.message }));
}

function formatPath(path: readonly PropertyKey[]): string {
  return path.reduce<string>((acc, key) => {
    if (typeof key === "number") return `${acc}[${key}]`;
    return acc ? `${acc}.${String(key)}` : String(key);
  }, "");
}

/** Report any reserved key (e.g. "__proto__") anywhere in raw JSON. */
export function findForbiddenKeys(value: unknown, path = ""): ValidationIssue[] {
  if (value === null || typeof value !== "object") return [];
  if (Array.isArray(value)) return value.flatMap((item, i) => findForbiddenKeys(item, `${path}[${i}]`));
  return Object.keys(value).flatMap((key) => {
    const childPath = path ? `${path}.${key}` : key;
    if (FORBIDDEN_KEYS.has(key)) return [{ path: childPath, message: `reserved key "${key}" is not allowed` }];
    return findForbiddenKeys((value as Record<string, unknown>)[key], childPath);
  });
}

/** Target node ids of a node's outgoing transitions, in definition order (decision: onTrue, onFalse). */
export function nodeTransitions(node: Node): string[] {
  switch (node.type) {
    case "decision":
      return [node.onTrue, node.onFalse];
    case "outcome":
      return [];
    default:
      return [node.next];
  }
}

function nodeValueSources(node: Node): Array<{ where: string; source: ValueSource }> {
  switch (node.type) {
    case "service":
      return Object.entries(node.request ?? {}).map(([field, source]) => ({ where: `request.${field}`, source }));
    case "decision": {
      const out: Array<{ where: string; source: ValueSource }> = [{ where: "condition.left", source: node.condition.left }];
      const right = node.condition.right;
      if ("ref" in right) out.push({ where: "condition.right", source: right });
      return out;
    }
    case "action":
      return node.args.map((source, i) => ({ where: `args[${i}]`, source }));
    case "stateUpdate":
      return Object.entries(node.set).map(([key, source]) => ({ where: `set.${key}`, source }));
    case "outcome":
      return node.reason ? [{ where: "reason", source: node.reason }] : [];
    default:
      return [];
  }
}

function checkSystemSemantics(system: SystemDefinition): ValidationIssue[] {
  const errors: ValidationIssue[] = [];
  const add = (path: string, message: string) => errors.push({ path, message });

  const findDuplicates = (ids: string[], path: string, kind: string) => {
    const seen = new Set<string>();
    for (const id of ids) {
      if (seen.has(id)) add(path, `duplicate ${kind} id "${id}"`);
      seen.add(id);
    }
    return seen;
  };
  const componentIds = findDuplicates(system.components.map((c) => c.id), "components", "component");
  const operationIds = findDuplicates(system.operations.map((o) => o.id), "operations", "operation");
  const nodeIds = findDuplicates(system.nodes.map((n) => n.id), "nodes", "node");
  const operations = new Map(system.operations.map((o) => [o.id, o]));

  system.operations.forEach((op, i) => {
    if (!componentIds.has(op.component)) add(`operations[${i}].component`, `unknown component "${op.component}"`);
  });

  const triggers = system.nodes.filter((n) => n.type === "trigger");
  if (triggers.length !== 1) add("nodes", `must contain exactly one trigger node (found ${triggers.length})`);
  if (!system.nodes.some((n) => n.type === "outcome")) add("nodes", "must contain at least one outcome node");

  const checkStateKey = (path: string, key: string) => {
    if (!Object.hasOwn(system.initialState, key)) add(path, `state key "${key}" is not declared in initialState`);
  };

  system.nodes.forEach((node, i) => {
    const at = `nodes[${i}] (${node.id})`;

    if (node.component !== undefined && !componentIds.has(node.component)) {
      add(`${at}.component`, `unknown component "${node.component}"`);
    }

    for (const target of nodeTransitions(node)) {
      if (!nodeIds.has(target)) add(at, `transition to unknown node "${target}"`);
    }

    switch (node.type) {
      case "service": {
        if (!componentIds.has(node.target)) add(`${at}.target`, `unknown component "${node.target}"`);
        const op = operations.get(node.operation);
        if (!op) add(`${at}.operation`, `unknown operation "${node.operation}"`);
        else if (op.component !== node.target) {
          add(`${at}.operation`, `operation "${op.id}" belongs to component "${op.component}", not "${node.target}"`);
        }
        break;
      }
      case "action": {
        const { arity } = ACTIONS[node.action];
        if (node.args.length !== arity) {
          add(`${at}.args`, `action "${node.action}" takes ${arity} arguments (got ${node.args.length})`);
        }
        checkStateKey(`${at}.assignTo`, node.assignTo);
        break;
      }
      case "stateUpdate":
        for (const key of Object.keys(node.set)) checkStateKey(`${at}.set.${key}`, key);
        break;
      default:
        break;
    }

    for (const { where, source } of nodeValueSources(node)) {
      if (!("ref" in source)) continue;
      const [scope, first, ...rest] = source.ref.split(".") as [string, string, ...string[]];
      const path = `${at}.${where}`;
      if (scope === "input") {
        if (!Object.hasOwn(system.input, first)) add(path, `input field "${first}" is not declared`);
        else if (rest.length > 0) add(path, `input field "${first}" is a primitive and has no nested path`);
      } else if (scope === "state") {
        checkStateKey(path, first);
        if (rest.length > 0) add(path, `state key "${first}" is a primitive and has no nested path`);
      } else if (scope === "responses") {
        if (!operationIds.has(first)) add(path, `operation "${first}" is not declared`);
        if (rest.length === 0) add(path, `reference "${source.ref}" must address a field inside the response`);
      }
    }
  });

  return errors;
}

function findUnreachableNodes(system: SystemDefinition): ValidationWarning[] {
  const byId = new Map(system.nodes.map((n) => [n.id, n]));
  const trigger = system.nodes.find((n) => n.type === "trigger");
  const reachable = new Set<string>();
  const queue = trigger ? [trigger.id] : [];
  while (queue.length > 0) {
    const id = queue.shift()!;
    if (reachable.has(id)) continue;
    reachable.add(id);
    const node = byId.get(id);
    if (node) queue.push(...nodeTransitions(node));
  }
  return system.nodes
    .filter((n) => !reachable.has(n.id))
    .map((n) => ({ code: "UNREACHABLE_NODE" as const, nodeId: n.id, message: `node "${n.id}" is not reachable from the trigger` }));
}

