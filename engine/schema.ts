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
  Comparison,
  ComputedValue,
  Condition,
  FunctionName,
  Node,
  NodeExit,
  NodeOfType,
  Primitive,
  ScenarioDefinition,
  SystemDefinition,
  ValidationIssue,
  ValidationWarning,
  ValueSource,
} from "./types";

// ---------------------------------------------------------------------------
// Supported vocabulary. Extending the engine starts here.
// ---------------------------------------------------------------------------

export const NODE_TYPES = ["trigger", "service", "decision", "stateUpdate", "wait", "outcome"] as const;
export const OPERATORS = ["eq", "neq", "gt", "gte", "lt", "lte", "in", "hasType"] as const;
/**
 * Type names accepted on the right of "hasType". "missing" means the referenced
 * field does not exist. A field holding an object or array matches none of them.
 */
export const VALUE_TYPES = ["number", "string", "boolean", "null", "missing"] as const;
export const INPUT_TYPES = ["string", "integer", "number", "boolean"] as const;
export const REFERENCE_SCOPES = ["input", "state", "responses", "events"] as const;

/**
 * Functions a computed value can apply, and their arity: { "<fn>": [<value>, <value>] }.
 * Implementations live in simulator.ts.
 */
export const FUNCTIONS = {
  add: { arity: 2, description: "Sum of two safe integers." },
  subtract: { arity: 2, description: "First safe integer minus the second." },
} as const;
export const FUNCTION_NAMES = Object.keys(FUNCTIONS) as [keyof typeof FUNCTIONS, ...(keyof typeof FUNCTIONS)[]];
/** At most this many levels of computation in one value ({ "add": [{ "subtract": [...] }, ...] } is 2). */
export const MAX_VALUE_DEPTH = 3;

export const ERROR_CODES = [
  "INVALID_DEFINITION",
  "INVALID_SCENARIO",
  "INVALID_INPUT",
  "INVALID_REFERENCE",
  "TYPE_MISMATCH",
  "UNSAFE_ARITHMETIC",
  "STEP_LIMIT_EXCEEDED",
  "MOCK_SEQUENCE_EXHAUSTED",
  "UNEXPECTED_EVENT",
  "INVALID_EVENT",
  "INVALID_CHECKPOINT",
  "STALE_CHECKPOINT",
  "CONTRACT_VIOLATION",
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

const VALUE_FORMS = `a value is { "ref": "<scope>.<path>" }, { "value": <string | number | boolean | null> } or a computation ${FUNCTION_NAMES.map((f) => `{ "${f}": [<value>, <value>] }`).join(" / ")}`;

/**
 * A value: a reference, a literal, or a computation. One object with optional keys,
 * checked for exactly one form, so that a mistake inside a computation is reported at
 * its own location. With `list`, a literal may also be a non-empty list (the right side
 * of "in"; the comparison checks which operators accept it).
 */
function valueSourceSchema(list: boolean): z.ZodType<ValueSource> {
  const self: z.ZodType<ValueSource> = z.lazy(() => {
    const args = z.array(ValueSourceSchema);
    return z
      .looseObject({
        ref: ReferenceSchema.optional(),
        value: (list ? z.union([PrimitiveSchema, z.array(PrimitiveSchema).min(1, "must not be empty")]) : PrimitiveSchema).optional(),
        ...Object.fromEntries(FUNCTION_NAMES.map((f) => [f, args.optional()])),
      })
      .superRefine((raw, ctx) => {
        const keys = Object.keys(raw);
        const unknown = keys.filter((k) => k !== "ref" && k !== "value" && !Object.hasOwn(FUNCTIONS, k));
        if (unknown.length > 0) {
          ctx.addIssue({ code: "custom", message: `unsupported ${unknown.length === 1 ? "function" : "keys"} ${unknown.map((k) => `"${k}"`).join(", ")}; ${VALUE_FORMS}` });
          return;
        }
        if (keys.length !== 1) {
          ctx.addIssue({ code: "custom", message: keys.length === 0 ? `empty value; ${VALUE_FORMS}` : `mixes ${keys.map((k) => `"${k}"`).join(" and ")}; ${VALUE_FORMS}` });
          return;
        }
        const fn = keys[0] as string;
        if (Object.hasOwn(FUNCTIONS, fn)) {
          const { arity } = FUNCTIONS[fn as keyof typeof FUNCTIONS];
          const given = (raw as Record<string, unknown[]>)[fn]!.length;
          if (given !== arity) ctx.addIssue({ code: "custom", path: [fn], message: `"${fn}" takes ${arity} values (got ${given})` });
        }
      });
  }) as unknown as z.ZodType<ValueSource>;
  return self;
}
const ValueSourceSchema = valueSourceSchema(false);
const ComparisonRightSchema = valueSourceSchema(true);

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

const ComparisonSchema = z
  .strictObject({
    left: ValueSourceSchema,
    op: z.enum(OPERATORS, { error: (iss) => `unsupported operator ${JSON.stringify(iss.input)}; expected one of: ${OPERATORS.join(", ")}` }),
    right: ComparisonRightSchema,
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

/** At most this many levels of all/any/not around a comparison, and this many comparisons. */
export const MAX_CONDITION_DEPTH = 3;
export const MAX_CONDITION_COMPARISONS = 10;

const CONDITION_FORMS = 'a condition is a comparison { "left", "op", "right" }, or { "all": [<condition>, ...] }, { "any": [<condition>, ...] } or { "not": <condition> }';

/**
 * A condition: one comparison, or a combination with "all" (and), "any" (or) or "not".
 * One object with optional keys, checked for exactly one form, so that a mistake deep
 * inside a combination is reported at its own location.
 */
const ConditionSchema: z.ZodType<Condition> = z.lazy(() =>
  z
    .strictObject({
      left: z.unknown().optional(),
      op: z.unknown().optional(),
      right: z.unknown().optional(),
      all: z.array(ConditionSchema).min(2, '"all" needs at least two conditions').optional(),
      any: z.array(ConditionSchema).min(2, '"any" needs at least two conditions').optional(),
      not: ConditionSchema.optional(),
    })
    .superRefine((raw, ctx) => {
      const comparison = raw.left !== undefined || raw.op !== undefined || raw.right !== undefined;
      const forms = [comparison, raw.all !== undefined, raw.any !== undefined, raw.not !== undefined].filter(Boolean).length;
      if (forms !== 1) {
        ctx.addIssue({ code: "custom", message: forms === 0 ? `empty condition; ${CONDITION_FORMS}` : `mixes several forms; ${CONDITION_FORMS}` });
        return;
      }
      if (!comparison) return;
      const parsed = ComparisonSchema.safeParse({ left: raw.left, op: raw.op, right: raw.right });
      if (!parsed.success) for (const issue of parsed.error.issues) ctx.addIssue({ code: "custom", path: issue.path, message: issue.message });
    }),
) as unknown as z.ZodType<Condition>;

const CaseSchema = z
  .strictObject({
    /** The value (or any of the values) this case matches. */
    is: z.union([PrimitiveSchema, z.array(PrimitiveSchema).min(1, "must list at least one value")]).optional(),
    /** Matches when the value is absent (an optional field that was not sent). */
    missing: z.literal(true).optional(),
    to: Identifier,
    label: Label.optional(),
  })
  .superRefine((c, ctx) => {
    if ((c.is === undefined) === (c.missing === undefined)) {
      ctx.addIssue({ code: "custom", message: 'a case needs exactly one of "is" (a value or list of values) and "missing": true' });
    }
  });

const RuleSchema = z.strictObject({ when: ConditionSchema, to: Identifier, label: Label.optional() });

const OtherwiseSchema = z.strictObject({ to: Identifier, label: Label.optional() });

const nodeBase = {
  id: Identifier,
  label: Label,
  description: z.string().optional(),
  component: Identifier.optional(),
};

const TriggerNodeSchema = z.strictObject({ ...nodeBase, type: z.literal("trigger"), next: Identifier });

/** Upper bound on retry attempts per visit of a service node. Every attempt also costs a step. */
export const MAX_RETRY_ATTEMPTS = 10;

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
  /**
   * Optional retry policy: call again, immediately, while the response status is one of
   * `on`, up to `maxAttempts` calls per visit of this node. Then continue to `next` with
   * the last response. Models repeated calls against mocks only: it says nothing about
   * whether the real operation is safe to repeat.
   */
  retry: z
    .strictObject({
      on: z.array(z.string().min(1)).min(1, "must list at least one status to retry on"),
      maxAttempts: z.number().int().min(2, "must be at least 2 (one call plus one retry)").max(MAX_RETRY_ATTEMPTS, `must be at most ${MAX_RETRY_ATTEMPTS}`),
    })
    .optional(),
  next: Identifier,
});

/**
 * A decision in one of three forms:
 * - binary: "condition" + "onTrue" / "onFalse";
 * - match:  "match" (a reference) + "cases" (+ "otherwise" unless the cases cover every
 *           declared value): routes on one value;
 * - rules:  "rules" (first true "when" wins) + "otherwise".
 */
const DecisionNodeSchema = z
  .strictObject({
    ...nodeBase,
    type: z.literal("decision"),
    condition: ConditionSchema.optional(),
    onTrue: Identifier.optional(),
    onFalse: Identifier.optional(),
    match: RefSource.optional(),
    cases: z.array(CaseSchema).min(1, "must list at least one case").optional(),
    rules: z.array(RuleSchema).min(1, "must list at least one rule").optional(),
    otherwise: OtherwiseSchema.optional(),
  })
  .superRefine((node, ctx) => {
    const binary = node.condition !== undefined || node.onTrue !== undefined || node.onFalse !== undefined;
    const match = node.match !== undefined || node.cases !== undefined;
    const rules = node.rules !== undefined;
    const forms = [binary, match, rules].filter(Boolean).length;
    const FORMS = 'a decision has "condition" with "onTrue" and "onFalse", or "match" with "cases", or "rules" with "otherwise"';
    if (forms !== 1) {
      ctx.addIssue({ code: "custom", message: forms === 0 ? `missing its branching; ${FORMS}` : `mixes several forms; ${FORMS}` });
      return;
    }
    const need = (key: string, present: boolean) => {
      if (!present) ctx.addIssue({ code: "custom", path: [key], message: `is required (${FORMS})` });
    };
    if (binary) {
      need("condition", node.condition !== undefined);
      need("onTrue", node.onTrue !== undefined);
      need("onFalse", node.onFalse !== undefined);
      if (node.otherwise) ctx.addIssue({ code: "custom", path: ["otherwise"], message: 'a binary decision uses "onTrue" and "onFalse", not "otherwise"' });
    }
    if (match) {
      need("match", node.match !== undefined);
      need("cases", node.cases !== undefined);
    }
    if (rules) need("otherwise", node.otherwise !== undefined);
  });

const StateUpdateNodeSchema = z.strictObject({
  ...nodeBase,
  type: z.literal("stateUpdate"),
  set: z
    .record(Identifier, ValueSourceSchema)
    .refine((set) => Object.keys(set).length > 0, "must assign at least one state key"),
  next: Identifier,
});

/** Suspends the run until the named event is delivered (see resume() in simulator.ts). */
const WaitNodeSchema = z.strictObject({
  ...nodeBase,
  type: z.literal("wait"),
  event: Identifier,
  next: Identifier,
});

const OutcomeNodeSchema = z.strictObject({
  ...nodeBase,
  type: z.literal("outcome"),
  result: z.string().trim().min(1, "must not be empty"),
  reason: ValueSourceSchema.optional(),
  /** Optional state written as the run ends: records that belong to the end state. */
  set: z
    .record(Identifier, ValueSourceSchema)
    .refine((set) => Object.keys(set).length > 0, "must assign at least one state key")
    .optional(),
});

export const NodeSchema = z.discriminatedUnion(
  "type",
  [TriggerNodeSchema, ServiceNodeSchema, DecisionNodeSchema, StateUpdateNodeSchema, WaitNodeSchema, OutcomeNodeSchema],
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

/**
 * A declared field of a service contract (request or response) or of an event payload:
 * a flat primitive with a type and optional constraints. The engine enforces it, so a
 * workflow never has to check a field's type or range itself.
 */
export const FieldSpecSchema = z
  .strictObject({
    type: z.enum(INPUT_TYPES, { error: (iss) => `unsupported field type ${JSON.stringify(iss.input)}; expected one of: ${INPUT_TYPES.join(", ")}` }),
    label: Label.optional(),
    description: z.string().optional(),
    /** The only values the field may take. */
    values: z.array(z.union([z.string(), z.number(), z.boolean()])).min(1, "must list at least one value").optional(),
    /** Inclusive numeric bounds (integer and number fields only). */
    min: z.number().optional(),
    max: z.number().optional(),
    /** The field may be absent. Absent is not a value: it is never matched by a value. */
    optional: z.boolean().optional(),
  })
  .superRefine((field, ctx) => {
    const numeric = field.type === "integer" || field.type === "number";
    if (!numeric && (field.min !== undefined || field.max !== undefined)) {
      ctx.addIssue({ code: "custom", message: `"min" and "max" apply only to integer and number fields, not ${field.type}` });
    }
    if (field.min !== undefined && field.max !== undefined && field.min > field.max) {
      ctx.addIssue({ code: "custom", path: ["min"], message: `min ${field.min} is greater than max ${field.max}` });
    }
    const seen = new Set<string>();
    (field.values ?? []).forEach((value, i) => {
      if (!matchesInputType(value, field.type)) {
        ctx.addIssue({ code: "custom", path: ["values", i], message: `${JSON.stringify(value)} is not a valid ${field.type}` });
      } else if (field.min !== undefined && (value as number) < field.min) {
        ctx.addIssue({ code: "custom", path: ["values", i], message: `${JSON.stringify(value)} is below min ${field.min}` });
      } else if (field.max !== undefined && (value as number) > field.max) {
        ctx.addIssue({ code: "custom", path: ["values", i], message: `${JSON.stringify(value)} is above max ${field.max}` });
      }
      const key = JSON.stringify(value);
      if (seen.has(key)) ctx.addIssue({ code: "custom", path: ["values", i], message: `duplicate value ${key}` });
      seen.add(key);
    });
  });

const FieldsSchema = z.record(Identifier, FieldSpecSchema);

/** One possible `status` of a response, with the fields present only for that status. */
const StatusVariantSchema = z.strictObject({
  label: Label.optional(),
  description: z.string().optional(),
  fields: FieldsSchema.default({}),
});

/**
 * A response contract: fields every response has, and optionally a set of `status`
 * values, each with its own extra fields. With `status`, every response carries a
 * `status` field holding one of the declared values.
 */
const ResponseContractSchema = z.strictObject(
  {
    fields: FieldsSchema.default({}),
    status: z
      .record(Identifier, StatusVariantSchema)
      .refine((s) => Object.keys(s).length > 0, "must declare at least one status")
      .optional(),
  },
  { error: () => 'must be a response contract: { "fields": { ... } } and/or { "status": { "<value>": { "fields": { ... } } } }' },
);

const OperationSchema = z.strictObject({
  id: Identifier,
  component: Identifier,
  label: Label,
  description: z.string().optional(),
  /** The request contract: the fields every call must send. Omitted: the operation takes no request. */
  request: FieldsSchema.optional(),
  /** The response contract. */
  response: ResponseContractSchema,
  /** The default mocked response, used when a scenario does not override it. Must satisfy the contract. */
  default: JsonObjectSchema,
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

/**
 * An external event a wait node can receive. Its payload is a flat map of typed
 * primitive fields (same shape as input fields). Every declared field is required
 * when the event is delivered; "default" only pre-fills forms and is never applied
 * by the engine.
 */
const EventPayloadFieldSchema = InputFieldSchema.safeExtend({
  /** The only values the field may take; a delivery with any other value is rejected. */
  values: z.array(z.union([z.string(), z.number(), z.boolean()])).min(1, "must list at least one value").optional(),
}).superRefine((field, ctx) => {
  (field.values ?? []).forEach((value, i) => {
    if (!matchesInputType(value, field.type)) ctx.addIssue({ code: "custom", path: ["values", i], message: `${JSON.stringify(value)} is not a valid ${field.type}` });
  });
  if (field.values && field.default !== undefined && !field.values.some((v) => v === field.default)) {
    ctx.addIssue({ code: "custom", path: ["default"], message: `default ${JSON.stringify(field.default)} is not one of the declared values` });
  }
});

const EventDeclarationSchema = z.strictObject({
  id: Identifier,
  label: Label,
  description: z.string().optional(),
  payload: z.record(Identifier, EventPayloadFieldSchema).default({}),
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
  events: z.array(EventDeclarationSchema).default([]),
  nodes: z.array(NodeSchema).min(1, "must contain at least one node"),
});

// ---------------------------------------------------------------------------
// Scenarios
// ---------------------------------------------------------------------------

/**
 * An event delivered to a suspended run: { event, payload? }. The payload's contents
 * are checked against the event's declaration when it is delivered, not here, so a
 * scenario can deliberately send a malformed event and expect INVALID_EVENT.
 */
export const DeliveredEventSchema = z.strictObject({
  event: Identifier,
  payload: z.record(z.string(), z.unknown()).default({}),
});

/** The parts of a scenario the simulator needs. Extra keys (name, expect...) are ignored. */
export const ScenarioRunSchema = z.object({
  input: z.record(z.string(), z.unknown()).default({}),
  mocks: z.record(Identifier, MockSchema).default({}),
  events: z.array(DeliveredEventSchema).default([]),
});

const ExpectationSchema = z
  .strictObject({
    outcome: z.strictObject({ result: z.string().min(1), reason: z.string().nullable().optional() }).optional(),
    error: z.strictObject({ code: z.enum(ERROR_CODES) }).optional(),
    suspended: z.strictObject({ node: Identifier }).optional(),
    state: z.record(Identifier, PrimitiveSchema).optional(),
    visited: z.array(Identifier).optional(),
    notVisited: z.array(Identifier).optional(),
    /** Operation id → exact number of calls in the run. Unlisted operations are not checked. */
    calls: z.record(Identifier, z.number().int().nonnegative()).optional(),
    /** The exact, ordered sequence of operations called in the run. */
    callOrder: z.array(Identifier).optional(),
  })
  .refine((e) => [e.outcome, e.error, e.suspended].filter((x) => x !== undefined).length === 1, {
    message: 'must specify exactly one of "outcome", "error" or "suspended"',
  });

export const ScenarioSchema = z.strictObject({
  name: Identifier,
  description: z.string().optional(),
  input: z.record(z.string(), z.unknown()).default({}),
  mocks: z.record(Identifier, MockSchema).default({}),
  events: z.array(DeliveredEventSchema).default([]),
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
  const formatOne = findFormatOneShapes(raw);
  if (formatOne.length > 0) return { ok: false, errors: formatOne, warnings: [] };

  const parsed = SystemSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, errors: formatZodIssues(parsed.error), warnings: [] };

  const system = parsed.data;
  const errors = checkSystemSemantics(system);
  if (errors.length > 0) return { ok: false, errors, warnings: [] };

  return { ok: true, system, warnings: [...findUnreachableNodes(system), ...findUnreachableBranches(system), ...findRetriesOnEveryStatus(system)] };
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
  const eventIds = new Set(system.events.map((e) => e.id));
  const waitNodeIds = new Set(system.nodes.flatMap((n) => (n.type === "wait" ? [n.id] : [])));
  const outcomeResults = new Set(system.nodes.flatMap((n) => (n.type === "outcome" ? [n.result] : [])));
  const seenNames = new Set<string>();

  parsed.data.scenarios.forEach((scenario, i) => {
    const at = `scenarios[${i}] (${scenario.name})`;
    if (seenNames.has(scenario.name)) errors.push({ path: `${at}.name`, message: `duplicate scenario name "${scenario.name}"` });
    seenNames.add(scenario.name);

    for (const [op, mock] of Object.entries(scenario.mocks)) {
      const operation = system.operations.find((o) => o.id === op);
      if (!operation) errors.push({ path: `${at}.mocks.${op}`, message: `unknown operation "${op}"` });
      else for (const issue of checkMock(operation, mock)) errors.push({ path: joinPath(`${at}.mocks.${op}`, issue.path), message: issue.message });
    }
    scenario.events.forEach((event, j) => {
      if (!eventIds.has(event.event)) errors.push({ path: `${at}.events[${j}].event`, message: `unknown event "${event.event}"` });
    });
    const { expect } = scenario;
    if (expect.suspended && !waitNodeIds.has(expect.suspended.node)) {
      errors.push({ path: `${at}.expect.suspended.node`, message: `"${expect.suspended.node}" is not a wait node` });
    }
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
    for (const op of Object.keys(expect.calls ?? {})) {
      if (!operationIds.has(op)) errors.push({ path: `${at}.expect.calls.${op}`, message: `unknown operation "${op}"` });
    }
    (expect.callOrder ?? []).forEach((op, j) => {
      if (!operationIds.has(op)) errors.push({ path: `${at}.expect.callOrder[${j}]`, message: `unknown operation "${op}"` });
    });
  });

  return errors.length > 0 ? { ok: false, errors } : { ok: true, scenarios: parsed.data.scenarios };
}

// ---------------------------------------------------------------------------
// Helpers (exported where the simulator shares them)
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Service contracts
// ---------------------------------------------------------------------------

type FieldSpec = z.output<typeof FieldSpecSchema>;
type ContractOperation = z.output<typeof OperationSchema>;

/** The problem with a value for a declared field, or null if it conforms. */
export function checkFieldValue(spec: FieldSpec, value: unknown): string | null {
  if (!matchesInputType(value, spec.type)) {
    const hint = spec.type === "integer" ? " (a safe integer)" : "";
    return `expected ${spec.type}${hint}, got ${JSON.stringify(value) ?? String(value)}`;
  }
  if (spec.values && !spec.values.some((allowed) => allowed === value)) {
    return `${JSON.stringify(value)} is not one of: ${spec.values.map((v) => JSON.stringify(v)).join(", ")}`;
  }
  if (spec.min !== undefined && (value as number) < spec.min) return `${JSON.stringify(value)} is below the minimum ${spec.min}`;
  if (spec.max !== undefined && (value as number) > spec.max) return `${JSON.stringify(value)} is above the maximum ${spec.max}`;
  return null;
}

/**
 * The fields a response with this status has, besides `status` itself: the shared fields
 * plus that status's own. Without a status (or for an operation without statuses), the
 * shared fields only.
 */
export function responseFields(operation: ContractOperation, status?: string): Record<string, FieldSpec> {
  const variant = status !== undefined && operation.response.status && Object.hasOwn(operation.response.status, status) ? operation.response.status[status] : undefined;
  return { ...operation.response.fields, ...(variant?.fields ?? {}) };
}

/** The declared `status` values of an operation, or null if its responses have no status. */
export function responseStatuses(operation: ContractOperation): string[] | null {
  return operation.response.status ? Object.keys(operation.response.status) : null;
}

/**
 * Where a response field is declared: its spec, and the statuses it is present for
 * ("all" for shared fields and for `status` itself). Undefined if it is not declared.
 */
export function findResponseField(operation: ContractOperation, field: string): { spec: FieldSpec; statuses: "all" | string[] } | undefined {
  const statuses = responseStatuses(operation);
  if (field === "status" && statuses) return { spec: { type: "string", values: statuses }, statuses: "all" };
  if (Object.hasOwn(operation.response.fields, field)) return { spec: operation.response.fields[field]!, statuses: "all" };
  const owners = Object.entries(operation.response.status ?? {}).filter(([, v]) => Object.hasOwn(v.fields, field));
  if (owners.length === 0) return undefined;
  return { spec: owners[0]![1].fields[field]!, statuses: owners.map(([s]) => s) };
}

/**
 * Check a response object against an operation's contract. Paths are relative to the
 * response (e.g. "riskScore"). Unknown fields, missing required fields, wrong types,
 * undeclared values and out-of-range numbers are all reported.
 */
export function checkResponse(operation: ContractOperation, response: unknown): ValidationIssue[] {
  if (response === null || typeof response !== "object" || Array.isArray(response)) {
    return [{ path: "", message: "a response must be a JSON object" }];
  }
  const issues: ValidationIssue[] = [];
  const body = response as Record<string, unknown>;
  const statuses = responseStatuses(operation);
  let status: string | undefined;
  if (statuses) {
    if (!Object.hasOwn(body, "status")) {
      issues.push({ path: "status", message: `required field "status" is missing (one of: ${statuses.join(", ")})` });
    } else if (typeof body.status !== "string" || !statuses.includes(body.status)) {
      issues.push({ path: "status", message: `${JSON.stringify(body.status)} is not a declared status; expected one of: ${statuses.join(", ")}` });
    } else {
      status = body.status;
    }
  }
  const fields = responseFields(operation, status);
  for (const key of Object.keys(body)) {
    if (statuses && key === "status") continue;
    if (Object.hasOwn(fields, key)) continue;
    const elsewhere = findResponseField(operation, key);
    issues.push({
      path: key,
      message: elsewhere && elsewhere.statuses !== "all"
        ? `field "${key}" is only part of a response with status ${elsewhere.statuses.map((s) => `"${s}"`).join(" or ")}`
        : `field "${key}" is not declared in the contract of "${operation.id}"`,
    });
  }
  // Without a known status, only the shared fields can be checked.
  for (const [key, spec] of Object.entries(fields)) {
    if (!Object.hasOwn(body, key)) {
      if (!spec.optional) issues.push({ path: key, message: `required field "${key}" is missing${status ? ` (status "${status}")` : ""}` });
      continue;
    }
    const problem = checkFieldValue(spec, body[key]);
    if (problem) issues.push({ path: key, message: problem });
  }
  return issues;
}

/** Append a relative path ("field", "[1].field" or "") to a location. */
export function joinPath(base: string, relative: string): string {
  if (relative === "") return base;
  return relative.startsWith("[") ? `${base}${relative}` : `${base}.${relative}`;
}

/**
 * Check a scenario mock (a response or a sequence of responses) against the contract.
 * Paths start at the mock, e.g. "[1].riskScore". Structural problems (an empty sequence,
 * a non-object entry) are reported by the schema, not here.
 */
export function checkMock(operation: ContractOperation, mock: unknown): ValidationIssue[] {
  if (Array.isArray(mock)) {
    return mock.flatMap((response, i) =>
      response !== null && typeof response === "object" && !Array.isArray(response)
        ? checkResponse(operation, response).map((issue) => ({ path: issue.path ? `[${i}].${issue.path}` : `[${i}]`, message: issue.message }))
        : [],
    );
  }
  return checkResponse(operation, mock);
}

/**
 * Definitions in the format before service contracts (format 1) fail validation with
 * these hints, so an assistant can migrate a workspace from the errors alone.
 */
function findFormatOneShapes(raw: unknown): ValidationIssue[] {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return [];
  const issues: ValidationIssue[] = [];
  const { operations } = raw as { operations?: unknown };
  if (Array.isArray(operations)) {
    operations.forEach((op, i) => {
      if (op === null || typeof op !== "object") return;
      const { response, default: fallback } = op as { response?: unknown; default?: unknown };
      const looksLikeContract =
        response !== null && typeof response === "object" && !Array.isArray(response) && Object.keys(response).every((k) => k === "fields" || k === "status");
      if (response !== undefined && fallback === undefined && !looksLikeContract) {
        issues.push({
          path: `operations[${i}].response`,
          message:
            'this is a format-1 example response. Rename it to "default" and declare the response contract in "response" ({ "fields": { ... } } and/or { "status": { ... } }). See "Migrating from format 1" in the reference.',
        });
      }
    });
  }
  const { nodes } = raw as { nodes?: unknown };
  if (Array.isArray(nodes)) {
    nodes.forEach((node, i) => {
      if (node === null || typeof node !== "object" || (node as { type?: unknown }).type !== "action") return;
      const { id, action, args, assignTo } = node as { id?: unknown; action?: unknown; args?: unknown; assignTo?: unknown };
      const fn = typeof action === "string" ? action : "<function>";
      const key = typeof assignTo === "string" ? assignTo : "<stateKey>";
      const shownArgs = Array.isArray(args) ? JSON.stringify(args) : "[<value>, <value>]";
      issues.push({
        path: typeof id === "string" ? `nodes[${i}] (${id})` : `nodes[${i}]`,
        message: `the "action" node type was removed in format 2. Use a "stateUpdate" with a computed value: "set": { "${key}": { "${fn}": ${shownArgs} } }, or compute it where it is used. See "Migrating from format 1" in the reference.`,
      });
    });
  }
  return issues;
}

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
/** The form of a validated decision node. */
export function decisionForm(node: NodeOfType<"decision">): "binary" | "match" | "rules" {
  if (node.rules) return "rules";
  if (node.match) return "match";
  return "binary";
}

/**
 * A node's outgoing transitions, in definition order, each with the branch it belongs to
 * (`via`, plus `index` for a case or rule) and the label the definition gives it, if any.
 */
export function nodeExits(node: Node): NodeExit[] {
  switch (node.type) {
    case "decision":
      switch (decisionForm(node)) {
        case "binary":
          return [
            { via: "onTrue", to: node.onTrue! },
            { via: "onFalse", to: node.onFalse! },
          ];
        case "match":
          return [
            ...node.cases!.map((c, index): NodeExit => ({
              via: "case",
              index,
              to: c.to,
              ...(c.label ? { label: c.label } : {}),
              ...(c.missing ? { missing: true } : { values: Array.isArray(c.is) ? c.is : [c.is as Primitive] }),
            })),
            ...(node.otherwise ? [{ via: "otherwise" as const, to: node.otherwise.to, ...(node.otherwise.label ? { label: node.otherwise.label } : {}) }] : []),
          ];
        case "rules":
          return [
            ...node.rules!.map((r, index): NodeExit => ({ via: "rule", index, to: r.to, ...(r.label ? { label: r.label } : {}), condition: r.when })),
            { via: "otherwise", to: node.otherwise!.to, ...(node.otherwise!.label ? { label: node.otherwise!.label } : {}) },
          ];
      }
    // eslint-disable-next-line no-fallthrough
    case "outcome":
      return [];
    default:
      return [{ via: "next", to: node.next }];
  }
}

/** Target node ids of a node's outgoing transitions, in definition order (see nodeExits). */
export function nodeTransitions(node: Node): string[] {
  return nodeExits(node).map((exit) => exit.to);
}

/** Every comparison in a condition, with its location relative to the condition. */
export function conditionComparisons(condition: Condition, where = ""): Array<{ where: string; comparison: Comparison }> {
  const at = (suffix: string) => (where ? `${where}.${suffix}` : suffix);
  if ("all" in condition) return condition.all.flatMap((c, i) => conditionComparisons(c, at(`all[${i}]`)));
  if ("any" in condition) return condition.any.flatMap((c, i) => conditionComparisons(c, at(`any[${i}]`)));
  if ("not" in condition) return conditionComparisons(condition.not, at("not"));
  return [{ where, comparison: condition }];
}

function conditionDepth(condition: Condition): number {
  if ("all" in condition) return 1 + Math.max(...condition.all.map(conditionDepth));
  if ("any" in condition) return 1 + Math.max(...condition.any.map(conditionDepth));
  if ("not" in condition) return 1 + conditionDepth(condition.not);
  return 0;
}

/** The value sources a condition reads (the right side of "in" is a literal list and reads nothing). */
function conditionValueSources(condition: Condition, where: string): Array<{ where: string; source: ValueSource }> {
  return conditionComparisons(condition, where).flatMap(({ where: at, comparison }) => {
    const out: Array<{ where: string; source: ValueSource }> = [{ where: `${at}.left`, source: comparison.left }];
    const right = comparison.right;
    if (!("value" in right && Array.isArray(right.value))) out.push({ where: `${at}.right`, source: right as ValueSource });
    return out;
  });
}

/** The function of a computed value, or null for a reference or literal. */
export function computedFunction(source: ValueSource | { value: Primitive[] }): FunctionName | null {
  return (FUNCTION_NAMES.find((f) => Object.hasOwn(source, f)) as FunctionName | undefined) ?? null;
}

/** The arguments of a computed value. */
export function computedArgs(source: ComputedValue): [ValueSource, ValueSource] {
  return (source as Record<string, [ValueSource, ValueSource]>)[computedFunction(source)!]!;
}

/** Levels of computation in a value: 0 for a reference or literal. */
function valueDepth(source: ValueSource): number {
  return computedFunction(source) ? 1 + Math.max(...computedArgs(source as ComputedValue).map(valueDepth)) : 0;
}

/** The references and literals a value is made of, with their locations. */
function valueLeaves(source: ValueSource, where: string): Array<{ where: string; source: { ref: string } | { value: Primitive } }> {
  const fn = computedFunction(source);
  if (!fn) return [{ where, source: source as { ref: string } | { value: Primitive } }];
  return computedArgs(source as ComputedValue).flatMap((arg, i) => valueLeaves(arg, `${where}.${fn}[${i}]`));
}

/** A value in words, for messages: the reference, the literal, or "add(a, b)". */
export function describeSource(source: ValueSource): string {
  const fn = computedFunction(source);
  if (fn) return `${fn}(${computedArgs(source as ComputedValue).map(describeSource).join(", ")})`;
  return "ref" in source ? source.ref : JSON.stringify((source as { value: Primitive }).value);
}

/** The conditions of a decision node, with their locations. */
function decisionConditions(node: NodeOfType<"decision">): Array<{ where: string; condition: Condition }> {
  if (node.condition) return [{ where: "condition", condition: node.condition }];
  return (node.rules ?? []).map((rule, i) => ({ where: `rules[${i}].when`, condition: rule.when }));
}

function nodeValueSources(node: Node): Array<{ where: string; source: ValueSource }> {
  switch (node.type) {
    case "service":
      return Object.entries(node.request ?? {}).map(([field, source]) => ({ where: `request.${field}`, source }));
    case "decision":
      return [
        ...(node.match ? [{ where: "match", source: node.match }] : []),
        ...decisionConditions(node).flatMap(({ where, condition }) => conditionValueSources(condition, where)),
      ];
    case "stateUpdate":
      return Object.entries(node.set).map(([key, source]) => ({ where: `set.${key}`, source }));
    case "outcome":
      return [
        ...(node.reason ? [{ where: "reason", source: node.reason }] : []),
        ...Object.entries(node.set ?? {}).map(([key, source]) => ({ where: `set.${key}`, source })),
      ];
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
  findDuplicates(system.operations.map((o) => o.id), "operations", "operation");
  const nodeIds = findDuplicates(system.nodes.map((n) => n.id), "nodes", "node");
  findDuplicates(system.events.map((e) => e.id), "events", "event");
  const operations = new Map(system.operations.map((o) => [o.id, o]));
  const events = new Map(system.events.map((e) => [e.id, e]));

  system.operations.forEach((op, i) => {
    if (!componentIds.has(op.component)) add(`operations[${i}].component`, `unknown component "${op.component}"`);
    for (const [key] of Object.entries(op.response.fields)) {
      if (key === "status" && op.response.status) add(`operations[${i}].response.fields.status`, `"status" is declared by the response's "status" variants`);
      for (const [status, variant] of Object.entries(op.response.status ?? {})) {
        if (Object.hasOwn(variant.fields, key)) add(`operations[${i}].response.status.${status}.fields.${key}`, `field "${key}" is already a shared response field`);
      }
    }
    for (const [status, variant] of Object.entries(op.response.status ?? {})) {
      if (Object.hasOwn(variant.fields, "status")) add(`operations[${i}].response.status.${status}.fields.status`, `"status" cannot be a variant field`);
    }
    for (const issue of checkResponse(op, op.default)) add(`operations[${i}] (${op.id}).default${issue.path ? `.${issue.path}` : ""}`, issue.message);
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
        if (op) checkRequestContract(system, op, node, at, add);
        if (op && node.retry) {
          const statuses = responseStatuses(op) ?? [];
          if (statuses.length === 0) {
            add(`${at}.retry`, `operation "${op.id}" declares no response statuses, so there is nothing to retry on; declare statuses in its response contract`);
          }
          const seen = new Set<string>();
          node.retry.on.forEach((status, i) => {
            if (statuses.length > 0 && !statuses.includes(status)) {
              add(`${at}.retry.on[${i}]`, `"${status}" is not a declared status of "${op.id}"; expected one of: ${statuses.join(", ")}`);
            }
            if (seen.has(status)) add(`${at}.retry.on[${i}]`, `"${status}" is listed twice`);
            seen.add(status);
          });
        }
        break;
      }
      case "outcome":
        for (const key of Object.keys(node.set ?? {})) checkStateKey(`${at}.set.${key}`, key);
        if (node.reason && computedFunction(node.reason)) add(`${at}.reason`, "a reason is text: use a literal or a reference, not a computation");
        break;
      case "stateUpdate":
        for (const key of Object.keys(node.set)) checkStateKey(`${at}.set.${key}`, key);
        break;
      case "wait":
        if (!events.has(node.event)) add(`${at}.event`, `unknown event "${node.event}"`);
        break;
      case "decision":
        for (const { where, condition } of decisionConditions(node)) {
          if (conditionDepth(condition) > MAX_CONDITION_DEPTH) {
            add(`${at}.${where}`, `nests "all", "any" and "not" more than ${MAX_CONDITION_DEPTH} levels deep; split it into several decisions`);
          }
          const comparisons = conditionComparisons(condition).length;
          if (comparisons > MAX_CONDITION_COMPARISONS) {
            add(`${at}.${where}`, `has ${comparisons} comparisons; at most ${MAX_CONDITION_COMPARISONS} are allowed in one condition`);
          }
        }
        if (node.match) checkMatch(system, node, at, add);
        break;
      default:
        break;
    }

    for (const { where, source: top } of nodeValueSources(node)) {
      if (computedFunction(top)) checkComputation(system, top, `${at}.${where}`, add);
      for (const { where: leafWhere, source } of valueLeaves(top, where)) {
      if (!("ref" in source)) continue;
      const [scope, first, ...rest] = source.ref.split(".") as [string, string, ...string[]];
      const path = `${at}.${leafWhere}`;
      if (scope === "input") {
        if (!Object.hasOwn(system.input, first)) add(path, `input field "${first}" is not declared`);
        else if (rest.length > 0) add(path, `input field "${first}" is a primitive and has no nested path`);
      } else if (scope === "state") {
        checkStateKey(path, first);
        if (rest.length > 0) add(path, `state key "${first}" is a primitive and has no nested path`);
      } else if (scope === "responses") {
        const op = operations.get(first);
        if (!op) add(path, `operation "${first}" is not declared`);
        else if (rest.length === 0) add(path, `reference "${source.ref}" must address a field inside the response`);
        else if (!findResponseField(op, rest[0]!)) add(path, `the contract of "${first}" declares no response field "${rest[0]}"`);
        else if (rest.length > 1) add(path, `response field "${rest[0]}" is a primitive and has no nested path`);
      } else if (scope === "events") {
        const event = events.get(first);
        if (!event) add(path, `event "${first}" is not declared`);
        else if (rest.length === 0) add(path, `reference "${source.ref}" must address a payload field`);
        else if (!Object.hasOwn(event.payload, rest[0]!)) add(path, `event "${first}" has no payload field "${rest[0]}"`);
        else if (rest.length > 1) add(path, `payload field "${rest[0]}" is a primitive and has no nested path`);
      }
      }
    }
  });

  return errors;
}

/**
 * A computation must stay within MAX_VALUE_DEPTH levels, and its arguments must be
 * integers: literals are checked here, references whose type is known too (a "number"
 * field may still hold an integer, so it is checked when the run computes it).
 */
function checkComputation(system: SystemDefinition, source: ValueSource, path: string, add: (path: string, message: string) => void): void {
  if (valueDepth(source) > MAX_VALUE_DEPTH) {
    add(path, `nests computations more than ${MAX_VALUE_DEPTH} levels deep; compute part of it in an earlier stateUpdate`);
    return;
  }
  const walk = (value: ValueSource, at: string) => {
    const fn = computedFunction(value);
    if (!fn) return;
    computedArgs(value as ComputedValue).forEach((arg, i) => {
      const argAt = `${at}.${fn}[${i}]`;
      if (computedFunction(arg)) return walk(arg, argAt);
      if ("value" in arg) {
        if (!Number.isSafeInteger(arg.value)) add(argAt, `"${fn}" needs safe integers; got ${JSON.stringify(arg.value)}`);
        return;
      }
      const known = staticTypeOf(system, arg);
      if (known && (known.type === "string" || known.type === "boolean")) add(argAt, `"${fn}" needs integers, but "${(arg as { ref: string }).ref}" is a ${known.type}`);
    });
  };
  walk(source, path);
}

/** The value type a value source is known to have before the run, or null if only the run can tell. */
function staticTypeOf(system: SystemDefinition, source: ValueSource): { type: (typeof INPUT_TYPES)[number]; spec?: FieldSpec } | null {
  if (computedFunction(source)) return { type: "integer" };
  if (!("ref" in source)) {
    const v = (source as { value: Primitive }).value;
    if (typeof v === "string") return { type: "string" };
    if (typeof v === "boolean") return { type: "boolean" };
    if (Number.isSafeInteger(v)) return { type: "integer" };
    if (typeof v === "number") return { type: "number" };
    return null;
  }
  const [scope, first, second] = source.ref.split(".");
  if (scope === "input" && Object.hasOwn(system.input, first!)) return { type: system.input[first!]!.type };
  if (scope === "responses") {
    const op = system.operations.find((o) => o.id === first);
    const found = op && second !== undefined ? findResponseField(op, second) : undefined;
    return found ? { type: found.spec.type, spec: found.spec } : null;
  }
  if (scope === "events") {
    const field = system.events.find((e) => e.id === first)?.payload[second ?? ""];
    return field ? { type: field.type } : null;
  }
  return null;
}

/** True if every value of type `actual` is a valid `expected` (an integer is a number). */
function typeFits(actual: (typeof INPUT_TYPES)[number], expected: (typeof INPUT_TYPES)[number]): boolean {
  return actual === expected || (actual === "integer" && expected === "number");
}

/**
 * A service node's request must send exactly the fields the operation's request contract
 * declares (optional ones may be left out). Values whose type is known before the run are
 * checked here; the rest (e.g. state) are checked when the call is made.
 */
function checkRequestContract(
  system: SystemDefinition,
  op: ContractOperation,
  node: NodeOfType<"service">,
  at: string,
  add: (path: string, message: string) => void,
): void {
  const contract = op.request;
  const request = node.request ?? {};
  if (!contract) {
    if (node.request) add(`${at}.request`, `operation "${op.id}" declares no request; remove "request" or declare one in the operation's contract`);
    return;
  }
  for (const [field, spec] of Object.entries(contract)) {
    if (!Object.hasOwn(request, field)) {
      if (!spec.optional) add(`${at}.request`, `required request field "${field}" of "${op.id}" is missing`);
      continue;
    }
    const source = request[field]!;
    const where = `${at}.request.${field}`;
    if ("value" in source) {
      const problem = checkFieldValue(spec, source.value);
      if (problem) add(where, problem);
      continue;
    }
    const known = staticTypeOf(system, source);
    if (known && !typeFits(known.type, spec.type) && !(known.type === "number" && spec.type === "integer")) {
      add(where, `"${describeSource(source)}" is ${known.type === "integer" ? "an" : "a"} ${known.type}, but "${op.id}" expects ${spec.type === "integer" ? "an" : "a"} ${spec.type}`);
    }
  }
  for (const field of Object.keys(request)) {
    if (!Object.hasOwn(contract, field)) add(`${at}.request.${field}`, `"${op.id}" declares no request field "${field}"`);
  }
}

/**
 * What is known before the run about a matched value: the values it can take (null if
 * any value of its type is possible), its type, and whether it can be absent. Absent is
 * never one of the values: only an optional response field can be absent. A field that
 * belongs to some statuses only is not "absent" when read under another status: that is
 * an INVALID_REFERENCE, a modelling error.
 */
export function matchDomain(system: SystemDefinition, ref: string): { values: Primitive[] | null; type: (typeof INPUT_TYPES)[number] | null; mayBeMissing: boolean } {
  const [scope, first, second] = ref.split(".");
  const fromSpec = (spec: { type: (typeof INPUT_TYPES)[number]; values?: Primitive[] }, optional: boolean) => ({
    values: spec.values ?? (spec.type === "boolean" ? [true, false] : null),
    type: spec.type,
    mayBeMissing: optional,
  });
  if (scope === "input" && Object.hasOwn(system.input, first!)) return fromSpec(system.input[first!]!, false);
  if (scope === "events") {
    const field = system.events.find((e) => e.id === first)?.payload[second ?? ""];
    if (field) return fromSpec(field, false);
  }
  if (scope === "responses") {
    const op = system.operations.find((o) => o.id === first);
    const found = op && second !== undefined ? findResponseField(op, second) : undefined;
    if (found) return fromSpec(found.spec, found.spec.optional === true);
  }
  return { values: null, type: null, mayBeMissing: false };
}

/**
 * A match must be exhaustive: either "otherwise", or a case for every declared value
 * (and, for an optional field, a "missing" case). Case values must be declared values
 * of the right type, and each value may appear in one case only.
 */
function checkMatch(system: SystemDefinition, node: NodeOfType<"decision">, at: string, add: (path: string, message: string) => void): void {
  const ref = node.match!.ref;
  const domain = matchDomain(system, ref);
  const covered = new Map<string, number>();
  let missingCase = -1;
  node.cases!.forEach((c, i) => {
    const where = `${at}.cases[${i}]`;
    if (c.missing) {
      if (!domain.mayBeMissing) add(`${where}.missing`, `"${ref}" is always present, so a "missing" case can never match`);
      else if (missingCase >= 0) add(`${where}.missing`, `the absent value is already handled by cases[${missingCase}]`);
      missingCase = i;
      return;
    }
    const values = Array.isArray(c.is) ? c.is : [c.is as Primitive];
    values.forEach((value, j) => {
      const loc = Array.isArray(c.is) ? `${where}.is[${j}]` : `${where}.is`;
      const key = JSON.stringify(value);
      if (domain.values && !domain.values.some((v) => v === value)) {
        add(loc, `${key} is not a declared value of "${ref}"; expected one of: ${domain.values.map((v) => JSON.stringify(v)).join(", ")}`);
      } else if (!domain.values && domain.type && !matchesInputType(value, domain.type) && !(domain.type === "integer" && typeof value === "number")) {
        add(loc, `${key} is not a ${domain.type}, the type of "${ref}"`);
      }
      if (covered.has(key)) add(loc, `${key} is already handled by cases[${covered.get(key)}]`);
      else covered.set(key, i);
    });
  });
  if (node.otherwise) return;
  if (!domain.values) {
    add(`${at}.otherwise`, `is required: "${ref}" has no declared set of values, so the cases cannot cover every value`);
    return;
  }
  const uncovered = domain.values.filter((v) => !covered.has(JSON.stringify(v)));
  if (uncovered.length > 0) {
    add(`${at}.cases`, `do not handle ${uncovered.map((v) => JSON.stringify(v)).join(", ")} of "${ref}"; add a case for ${uncovered.length === 1 ? "it" : "each"}, or "otherwise"`);
  }
  if (domain.mayBeMissing && missingCase < 0) {
    add(`${at}.cases`, `do not handle an absent "${ref}" (the field is optional); add { "missing": true, "to": ... }, or "otherwise"`);
  }
}

/** A retry policy covering every status: the call is repeated whatever the service answers. */
function findRetriesOnEveryStatus(system: SystemDefinition): ValidationWarning[] {
  return system.nodes.flatMap((node): ValidationWarning[] => {
    if (node.type !== "service" || !node.retry) return [];
    const op = system.operations.find((o) => o.id === node.operation)!;
    const statuses = responseStatuses(op) ?? [];
    if (statuses.length === 0 || !statuses.every((s) => node.retry!.on.includes(s))) return [];
    return [
      {
        code: "RETRIES_EVERY_STATUS",
        nodeId: node.id,
        message: `"${node.id}" retries on every status of "${op.id}", so it only continues after ${node.retry.maxAttempts} attempts whatever the service answers`,
      },
    ];
  });
}

/** Branches that can never be taken: an "otherwise" after cases that cover every possible value. */
function findUnreachableBranches(system: SystemDefinition): ValidationWarning[] {
  return system.nodes.flatMap((node): ValidationWarning[] => {
    if (node.type !== "decision" || !node.match || !node.otherwise) return [];
    const domain = matchDomain(system, node.match.ref);
    if (!domain.values) return [];
    const covered = new Set(node.cases!.flatMap((c) => (c.missing ? [] : (Array.isArray(c.is) ? c.is : [c.is as Primitive]).map((v) => JSON.stringify(v)))));
    const allValues = domain.values.every((v) => covered.has(JSON.stringify(v)));
    const absent = !domain.mayBeMissing || node.cases!.some((c) => c.missing);
    if (!allValues || !absent) return [];
    return [{ code: "UNREACHABLE_BRANCH", nodeId: node.id, message: `the "otherwise" of "${node.id}" can never be taken: the cases handle every value of "${node.match.ref}"` }];
  });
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


// ---------------------------------------------------------------------------
// Checkpoints (suspended runs)
// ---------------------------------------------------------------------------

/**
 * JSON with object keys sorted at every level. Two definitions with the same
 * canonical JSON are the same definition, whatever their key order or formatting.
 */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortKeys(value));
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value === null || typeof value !== "object") return value;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(value).sort()) out[key] = sortKeys((value as Record<string, unknown>)[key]);
  return out;
}

const TraceEntryShapeSchema = z.looseObject({
  step: z.number().int().positive(),
  nodeId: Identifier,
  nodeType: z.enum([...NODE_TYPES, "resume"]),
  stateChanges: z.array(z.json()),
  transition: z.union([
    z.null(),
    z.strictObject({ via: z.enum(["next", "onTrue", "onFalse", "case", "rule", "otherwise", "retry"]), to: Identifier, index: z.number().int().nonnegative().optional() }),
  ]),
  operation: z.looseObject({ id: Identifier }).optional(),
  response: JsonObjectSchema.optional(),
  retry: z.strictObject({ attempt: z.number().int().positive(), maxAttempts: z.number().int().positive(), exhausted: z.boolean() }).optional(),
  event: z.looseObject({ id: Identifier }).optional(),
  payload: JsonObjectSchema.optional(),
});

/**
 * The structure of a checkpoint. Structure alone is not enough: resume() also checks
 * that the checkpoint matches the definition and is internally consistent.
 */
export const CheckpointSchema = z.strictObject({
  version: z.literal(2),
  systemId: Identifier,
  definition: z.string(),
  run: z.strictObject({
    input: z.record(Identifier, PrimitiveSchema),
    mocks: z.record(Identifier, MockSchema),
    maxSteps: z.number().int().positive(),
  }),
  state: z.record(Identifier, PrimitiveSchema),
  responses: z.record(Identifier, JsonObjectSchema),
  events: z.record(Identifier, JsonObjectSchema),
  invocations: z.record(Identifier, z.number().int().positive()),
  trace: z.array(TraceEntryShapeSchema).min(1),
  stateChanges: z.array(
    z.strictObject({ step: z.number().int().positive(), nodeId: Identifier, key: Identifier, before: PrimitiveSchema, after: PrimitiveSchema }),
  ),
  step: z.number().int().positive(),
  waitingAt: Identifier,
});
