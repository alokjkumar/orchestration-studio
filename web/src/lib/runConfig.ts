/**
 * The editable, never-persisted simulation configuration.
 *
 * A RunConfig is a set of DRAFTS (what the user sees and types). Drafts are converted
 * to an engine scenario ({ input, mocks }) only when every draft is well-formed;
 * otherwise there is no run at all, so a stale result can never be shown.
 *
 * Drafts keep the distinctions the engine cares about: a field that is absent
 * ("omitted"/"missing") is different from one that is null, and a value of the
 * wrong type (e.g. "85" for a number) is kept as raw JSON rather than coerced.
 */
import { matchesInputType } from "../../../engine/schema";
import type { InputField, InputType, JsonObject, JsonValue, ScenarioDefinition, SystemDefinition } from "../../../engine/types";

// ---------------------------------------------------------------------------
// Draft model
// ---------------------------------------------------------------------------

/** One declared input. "value" holds text for string/number fields, "true"/"false" for booleans. */
export type InputDraft = { mode: "value"; text: string } | { mode: "omitted" } | { mode: "json"; text: string };

export type FieldKind = "string" | "number" | "boolean" | "null" | "json" | "missing";

export type FieldDraft =
  | { kind: "string"; text: string }
  | { kind: "number"; text: string }
  | { kind: "boolean"; value: boolean }
  | { kind: "null" }
  | { kind: "json"; text: string }
  | { kind: "missing" };

export interface MockField {
  key: string;
  draft: FieldDraft;
}

/** One operation's mock: the system default, a field-by-field override, or whole-response JSON. */
export type MockDraft = { mode: "default" } | { mode: "fields"; fields: MockField[] } | { mode: "json"; text: string };

export interface RunConfig {
  inputs: Record<string, InputDraft>;
  /** Scenario inputs that the system does not declare (kept so malformed scenarios round-trip). */
  extraInputs: Record<string, string>;
  mocks: Record<string, MockDraft>;
}

export interface DraftProblem {
  /** "input.amount", "mock.getBalance.availableBalance", ... */
  where: string;
  message: string;
}

export type EngineScenario = { input: Record<string, unknown>; mocks: Record<string, JsonObject> };

// ---------------------------------------------------------------------------
// Scenario → drafts
// ---------------------------------------------------------------------------

/** The configuration a scenario describes (or the system defaults when there is no scenario). */
export function configFromScenario(system: SystemDefinition, scenario: ScenarioDefinition | null): RunConfig {
  const input = (scenario?.input ?? {}) as Record<string, unknown>;
  const mocks = (scenario?.mocks ?? {}) as Record<string, JsonObject>;

  const inputs: Record<string, InputDraft> = {};
  for (const [key, field] of Object.entries(system.input)) {
    inputs[key] = Object.hasOwn(input, key) ? inputDraftFromValue(input[key], field.type) : { mode: "omitted" };
  }
  const extraInputs: Record<string, string> = {};
  for (const [key, value] of Object.entries(input)) {
    if (!Object.hasOwn(system.input, key)) extraInputs[key] = JSON.stringify(value);
  }

  const mockDrafts: Record<string, MockDraft> = {};
  for (const op of system.operations) {
    mockDrafts[op.id] = Object.hasOwn(mocks, op.id)
      ? { mode: "fields", fields: fieldsFromResponse(mocks[op.id]!, op.response as JsonObject) }
      : { mode: "default" };
  }
  return { inputs, extraInputs, mocks: mockDrafts };
}

export function inputDraftFromValue(value: unknown, type: InputType): InputDraft {
  if (matchesInputType(value, type)) return { mode: "value", text: String(value) };
  return { mode: "json", text: JSON.stringify(value) };
}

/** Override rows for a response, plus explicit "missing" rows for default fields it leaves out. */
export function fieldsFromResponse(response: JsonObject, defaultResponse: JsonObject): MockField[] {
  const fields: MockField[] = Object.entries(response).map(([key, value]) => ({ key, draft: fieldDraftFromValue(value) }));
  return withMissingRows(fields, defaultResponse);
}

export function withMissingRows(fields: MockField[], defaultResponse: JsonObject): MockField[] {
  const present = new Set(fields.map((f) => f.key));
  const missing = Object.keys(defaultResponse)
    .filter((key) => !present.has(key))
    .map((key): MockField => ({ key, draft: { kind: "missing" } }));
  return [...fields, ...missing];
}

export function fieldDraftFromValue(value: JsonValue): FieldDraft {
  if (value === null) return { kind: "null" };
  if (typeof value === "string") return { kind: "string", text: value };
  if (typeof value === "number") return { kind: "number", text: String(value) };
  if (typeof value === "boolean") return { kind: "boolean", value };
  return { kind: "json", text: JSON.stringify(value) };
}

/** Start an override from the operation's default response. */
export function overrideFromDefault(defaultResponse: JsonObject): MockDraft {
  return { mode: "fields", fields: fieldsFromResponse(defaultResponse, defaultResponse) };
}

// ---------------------------------------------------------------------------
// Drafts → engine scenario
// ---------------------------------------------------------------------------

export type ToScenarioResult = { ok: true; scenario: EngineScenario } | { ok: false; problems: DraftProblem[] };

export function toEngineScenario(system: SystemDefinition, config: RunConfig): ToScenarioResult {
  const problems: DraftProblem[] = [];
  const input: Record<string, unknown> = {};

  for (const [key, field] of Object.entries(system.input)) {
    const draft = config.inputs[key] ?? { mode: "omitted" };
    const converted = inputValue(draft, field);
    if (!converted.ok) problems.push({ where: `input.${key}`, message: `${field.label}: ${converted.message}` });
    else if (converted.present) input[key] = converted.value;
  }
  for (const [key, text] of Object.entries(config.extraInputs)) {
    const parsed = parseJsonValue(text);
    if (!parsed.ok) problems.push({ where: `input.${key}`, message: `${key}: ${parsed.message}` });
    else input[key] = parsed.value;
  }

  const mocks: Record<string, JsonObject> = {};
  for (const op of system.operations) {
    const draft = config.mocks[op.id] ?? { mode: "default" };
    if (draft.mode === "default") continue;
    const response = mockResponse(draft);
    if (!response.ok) problems.push(...response.problems.map((p) => ({ where: `mock.${op.id}${p.key ? `.${p.key}` : ""}`, message: `${op.label}: ${p.message}` })));
    else mocks[op.id] = response.value;
  }

  return problems.length > 0 ? { ok: false, problems } : { ok: true, scenario: { input, mocks } };
}

type InputValue = { ok: true; present: false } | { ok: true; present: true; value: unknown } | { ok: false; message: string };

export function inputValue(draft: InputDraft, field: InputField): InputValue {
  switch (draft.mode) {
    case "omitted":
      return { ok: true, present: false };
    case "json": {
      const parsed = parseJsonValue(draft.text);
      return parsed.ok ? { ok: true, present: true, value: parsed.value } : { ok: false, message: parsed.message };
    }
    case "value":
      switch (field.type) {
        case "string":
          return { ok: true, present: true, value: draft.text };
        case "boolean":
          return { ok: true, present: true, value: draft.text === "true" };
        case "integer":
        case "number": {
          const n = parseNumber(draft.text);
          // Fractional values in an integer field are passed through on purpose: the engine
          // reports them as INVALID_INPUT, which is the behaviour being explored.
          return n === null ? { ok: false, message: `"${draft.text}" is not a number` } : { ok: true, present: true, value: n };
        }
      }
  }
}

function mockResponse(draft: Exclude<MockDraft, { mode: "default" }>):
  | { ok: true; value: JsonObject }
  | { ok: false; problems: Array<{ key?: string; message: string }> } {
  if (draft.mode === "json") {
    const parsed = parseJsonValue(draft.text);
    if (!parsed.ok) return { ok: false, problems: [{ message: parsed.message }] };
    if (parsed.value === null || typeof parsed.value !== "object" || Array.isArray(parsed.value)) {
      return { ok: false, problems: [{ message: "the response must be a JSON object" }] };
    }
    return { ok: true, value: parsed.value as JsonObject };
  }
  const value: JsonObject = {};
  const problems: Array<{ key?: string; message: string }> = [];
  const seen = new Set<string>();
  for (const { key, draft: field } of draft.fields) {
    if (!key.trim()) {
      problems.push({ message: "a field has no name" });
      continue;
    }
    if (seen.has(key)) problems.push({ key, message: `field "${key}" appears twice` });
    seen.add(key);
    switch (field.kind) {
      case "missing":
        break;
      case "null":
        value[key] = null;
        break;
      case "string":
        value[key] = field.text;
        break;
      case "boolean":
        value[key] = field.value;
        break;
      case "number": {
        const n = parseNumber(field.text);
        if (n === null) problems.push({ key, message: `${key}: "${field.text}" is not a number` });
        else value[key] = n;
        break;
      }
      case "json": {
        const parsed = parseJsonValue(field.text);
        if (!parsed.ok) problems.push({ key, message: `${key}: ${parsed.message}` });
        else value[key] = parsed.value as JsonValue;
        break;
      }
    }
  }
  return problems.length > 0 ? { ok: false, problems } : { ok: true, value };
}

function parseNumber(text: string): number | null {
  const trimmed = text.trim();
  if (!/^-?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/.test(trimmed)) return null;
  const n = Number(trimmed);
  return Number.isFinite(n) ? n : null;
}

function parseJsonValue(text: string): { ok: true; value: unknown } | { ok: false; message: string } {
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false, message: "not valid JSON" };
  }
}

// ---------------------------------------------------------------------------
// Comparison
// ---------------------------------------------------------------------------

export function sameDraft(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

export function isInputOverridden(config: RunConfig, baseline: RunConfig, key: string): boolean {
  return !sameDraft(config.inputs[key], baseline.inputs[key]);
}

export function isMockOverridden(config: RunConfig, baseline: RunConfig, operationId: string): boolean {
  return !sameDraft(config.mocks[operationId], baseline.mocks[operationId]);
}

export function isModified(config: RunConfig, baseline: RunConfig): boolean {
  return !sameDraft(config, baseline);
}

/** True when a draft can be shown with the simple (non-advanced) controls. */
export function isSimpleInput(draft: InputDraft): boolean {
  return draft.mode !== "json";
}

export function isSimpleField(draft: FieldDraft): boolean {
  return draft.kind === "string" || draft.kind === "number" || draft.kind === "boolean";
}
