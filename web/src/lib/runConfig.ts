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
import type {
  DeliveredEvent,
  EventDeclaration,
  InputField,
  InputType,
  JsonObject,
  JsonValue,
  MockResponse,
  ScenarioDefinition,
  SystemDefinition,
} from "../../../engine/types";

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

/** One response: field-by-field, or whole-response JSON. */
export type ResponseDraft = { mode: "fields"; fields: MockField[] } | { mode: "json"; text: string };

/**
 * One operation's mock:
 * - "default": the operation's own response, on every call;
 * - a fixed ResponseDraft ("fields" / "json"): the same response on every call;
 * - "sequence": one response per call, in order. A call beyond the last response stops
 *   the simulation, so a 1-entry sequence is not the same as a fixed response.
 */
export type MockDraft = { mode: "default" } | ResponseDraft | { mode: "sequence"; responses: ResponseDraft[] };

/**
 * One event to deliver: payload fields use the same drafts as inputs (an "omitted" field
 * is absent from the payload, which the engine rejects as INVALID_EVENT).
 */
export interface EventDraft {
  event: string;
  payload: Record<string, InputDraft>;
  /** Payload fields the event does not declare (kept so malformed scenarios round-trip). */
  extraPayload: Record<string, string>;
}

export interface RunConfig {
  inputs: Record<string, InputDraft>;
  /** Scenario inputs that the system does not declare (kept so malformed scenarios round-trip). */
  extraInputs: Record<string, string>;
  mocks: Record<string, MockDraft>;
  /** The scenario's events, delivered in order each time the run suspends. */
  events: EventDraft[];
}

export interface DraftProblem {
  /** "input.amount", "mock.getBalance.availableBalance", ... */
  where: string;
  message: string;
}

export type EngineScenario = { input: Record<string, unknown>; mocks: Record<string, MockResponse>; events: DeliveredEvent[] };

// ---------------------------------------------------------------------------
// Scenario → drafts
// ---------------------------------------------------------------------------

/** The configuration a scenario describes (or the system defaults when there is no scenario). */
export function configFromScenario(system: SystemDefinition, scenario: ScenarioDefinition | null): RunConfig {
  const input = (scenario?.input ?? {}) as Record<string, unknown>;
  const mocks = (scenario?.mocks ?? {}) as Record<string, MockResponse>;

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
    mockDrafts[op.id] = Object.hasOwn(mocks, op.id) ? mockDraftFromScenario(mocks[op.id]!, op.response as JsonObject) : { mode: "default" };
  }
  const events = (scenario?.events ?? []).map((e) => eventDraftFromDelivered(system, e));
  return { inputs, extraInputs, mocks: mockDrafts, events };
}

// ---------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------

export function eventDraftFromDelivered(system: SystemDefinition, delivered: DeliveredEvent): EventDraft {
  const declaration = system.events.find((e) => e.id === delivered.event);
  const payload = (delivered.payload ?? {}) as Record<string, unknown>;
  const drafts: Record<string, InputDraft> = {};
  const extraPayload: Record<string, string> = {};
  for (const [key, field] of Object.entries(declaration?.payload ?? {})) {
    drafts[key] = Object.hasOwn(payload, key) ? inputDraftFromValue(payload[key], field.type) : { mode: "omitted" };
  }
  for (const [key, value] of Object.entries(payload)) {
    if (!declaration || !Object.hasOwn(declaration.payload, key)) extraPayload[key] = JSON.stringify(value);
  }
  return { event: delivered.event, payload: drafts, extraPayload };
}

/** A new event draft, pre-filled from the payload's declared defaults. */
export function newEventDraft(declaration: EventDeclaration): EventDraft {
  const payload: Record<string, InputDraft> = {};
  for (const [key, field] of Object.entries(declaration.payload)) {
    payload[key] =
      field.default !== undefined ? inputDraftFromValue(field.default, field.type) : { mode: "value", text: field.type === "boolean" ? "false" : "" };
  }
  return { event: declaration.id, payload, extraPayload: {} };
}

/**
 * Convert an event draft to the event the engine receives. Only draft syntax is checked
 * here (e.g. "12x" is not a number); whether the event is acceptable is the engine's call.
 */
export function eventFromDraft(
  system: SystemDefinition,
  draft: EventDraft,
  where = "event",
): { ok: true; event: DeliveredEvent } | { ok: false; problems: DraftProblem[] } {
  const declaration = system.events.find((e) => e.id === draft.event);
  const name = declaration?.label ?? draft.event;
  const problems: DraftProblem[] = [];
  const payload: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(declaration?.payload ?? {})) {
    const converted = inputValue(draft.payload[key] ?? { mode: "omitted" }, field);
    if (!converted.ok) problems.push({ where: `${where}.payload.${key}`, message: `${name}, ${field.label}: ${converted.message}` });
    else if (converted.present) payload[key] = converted.value;
  }
  for (const [key, text] of Object.entries(draft.extraPayload)) {
    const parsed = parseJsonValue(text);
    if (!parsed.ok) problems.push({ where: `${where}.payload.${key}`, message: `${name}, ${key}: ${parsed.message}` });
    else payload[key] = parsed.value;
  }
  return problems.length > 0 ? { ok: false, problems } : { ok: true, event: { event: draft.event, payload } };
}

export function mockDraftFromScenario(mock: MockResponse, defaultResponse: JsonObject): MockDraft {
  if (Array.isArray(mock)) {
    return { mode: "sequence", responses: mock.map((response) => ({ mode: "fields", fields: fieldsFromResponse(response, defaultResponse) })) };
  }
  return { mode: "fields", fields: fieldsFromResponse(mock, defaultResponse) };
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
export function overrideFromDefault(defaultResponse: JsonObject): ResponseDraft {
  return { mode: "fields", fields: fieldsFromResponse(defaultResponse, defaultResponse) };
}

// ---------------------------------------------------------------------------
// Fixed response ↔ response sequence
// ---------------------------------------------------------------------------

/** Turn a mock into a sequence whose first call returns what the mock returns now. */
export function toSequence(draft: MockDraft, defaultResponse: JsonObject): MockDraft {
  if (draft.mode === "sequence") return draft;
  return { mode: "sequence", responses: [draft.mode === "default" ? overrideFromDefault(defaultResponse) : draft] };
}

/** Use the response of call `index` (0-based) for every call. The other responses are dropped. */
export function fixedFromSequence(draft: MockDraft, index: number): MockDraft {
  if (draft.mode !== "sequence") return draft;
  return draft.responses[index] ?? draft;
}

/** A copy of the last response, appended as the next call. */
export function appendSequenceCall(draft: MockDraft, defaultResponse: JsonObject): MockDraft {
  if (draft.mode !== "sequence") return draft;
  const last = draft.responses.at(-1) ?? overrideFromDefault(defaultResponse);
  return { mode: "sequence", responses: [...draft.responses, structuredClone(last)] };
}

/** Remove call `index`. A sequence always keeps at least one response. */
export function removeSequenceCall(draft: MockDraft, index: number): MockDraft {
  if (draft.mode !== "sequence" || draft.responses.length <= 1) return draft;
  return { mode: "sequence", responses: draft.responses.filter((_, i) => i !== index) };
}

/** Move call `index` one place earlier (-1) or later (+1). */
export function moveSequenceCall(draft: MockDraft, index: number, delta: -1 | 1): MockDraft {
  if (draft.mode !== "sequence") return draft;
  const target = index + delta;
  if (target < 0 || target >= draft.responses.length) return draft;
  const responses = [...draft.responses];
  [responses[index], responses[target]] = [responses[target]!, responses[index]!];
  return { mode: "sequence", responses };
}

export function replaceSequenceCall(draft: MockDraft, index: number, response: ResponseDraft): MockDraft {
  if (draft.mode !== "sequence") return draft;
  return { mode: "sequence", responses: draft.responses.map((r, i) => (i === index ? response : r)) };
}

/** Short description for the operation card: keeps fixed, 1-entry and multi-entry sequences distinct. */
export function mockSummary(draft: MockDraft): string {
  switch (draft.mode) {
    case "default":
      return "default response";
    case "fields":
      return "fixed response";
    case "json":
      return "fixed response (JSON)";
    case "sequence":
      return `sequence of ${draft.responses.length}`;
  }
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

  const mocks: Record<string, MockResponse> = {};
  for (const op of system.operations) {
    const draft = config.mocks[op.id] ?? { mode: "default" };
    if (draft.mode === "default") continue;
    if (draft.mode === "sequence") {
      if (draft.responses.length === 0) {
        problems.push({ where: `mock.${op.id}`, message: `${op.label}: a response sequence needs at least one response` });
        continue;
      }
      const responses: JsonObject[] = [];
      draft.responses.forEach((r, i) => {
        const response = mockResponse(r);
        if (!response.ok) {
          problems.push(...response.problems.map((p) => ({ where: `mock.${op.id}[${i}]${p.key ? `.${p.key}` : ""}`, message: `${op.label}, call ${i + 1}: ${p.message}` })));
        } else responses.push(response.value);
      });
      if (responses.length === draft.responses.length) mocks[op.id] = responses;
      continue;
    }
    const response = mockResponse(draft);
    if (!response.ok) problems.push(...response.problems.map((p) => ({ where: `mock.${op.id}${p.key ? `.${p.key}` : ""}`, message: `${op.label}: ${p.message}` })));
    else mocks[op.id] = response.value;
  }

  const events: DeliveredEvent[] = [];
  config.events.forEach((draft, i) => {
    const converted = eventFromDraft(system, draft, `event[${i}]`);
    if (!converted.ok) problems.push(...converted.problems);
    else events.push(converted.event);
  });

  return problems.length > 0 ? { ok: false, problems } : { ok: true, scenario: { input, mocks, events } };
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

function mockResponse(draft: ResponseDraft):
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

export function areEventsOverridden(config: RunConfig, baseline: RunConfig): boolean {
  return !sameDraft(config.events, baseline.events);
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
