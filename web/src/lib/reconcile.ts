/**
 * Reconciles the user's temporary run configuration with a changed system
 * definition or scenario file (e.g. after Claude Code edits systems/<dir>/).
 *
 * Rules:
 *  1. The baseline is rebuilt from the current scenario on disk; anything the user
 *     has not overridden takes the new baseline value.
 *  2. New inputs and operations are added (scenario value, else default) and announced.
 *  3. Removed inputs and operations are dropped; a discarded override is announced.
 *  4. Overrides are kept while still compatible: an input value must still suit the
 *     declared type; a mock override must target an operation that still exists.
 *  5. The caller handles a removed scenario by passing discardOverrides.
 * Nothing changes silently: every addition, removal and discard yields a notice.
 */
import type { JsonObject, ScenarioDefinition, SystemDefinition } from "../../../engine/types";
import { matchesInputType } from "../../../engine/schema";
import {
  areEventsOverridden,
  configFromScenario,
  type EventDraft,
  inputValue,
  isInputOverridden,
  isMockOverridden,
  sameDraft,
  withMissingRows,
  type MockDraft,
  type RunConfig,
} from "./runConfig";

export interface Notice {
  kind: "info" | "discarded";
  message: string;
}

export interface Reconciled {
  config: RunConfig;
  baseline: RunConfig;
  notices: Notice[];
}

export interface ReconcileOptions {
  /** Drop every override (e.g. the selected scenario no longer exists). */
  discardOverrides?: boolean;
}

export function reconcile(
  previous: { system: SystemDefinition; config: RunConfig; baseline: RunConfig },
  next: { system: SystemDefinition; scenario: ScenarioDefinition | null },
  options: ReconcileOptions = {},
): Reconciled {
  const baseline = configFromScenario(next.system, next.scenario);
  const notices: Notice[] = [];
  const config: RunConfig = { inputs: {}, extraInputs: { ...baseline.extraInputs }, mocks: {}, events: baseline.events };
  const keepOverrides = !options.discardOverrides;

  // Inputs -------------------------------------------------------------------
  for (const [key, field] of Object.entries(next.system.input)) {
    const before = previous.system.input[key];
    if (!before) {
      config.inputs[key] = baseline.inputs[key]!;
      notices.push({ kind: "info", message: `New input "${field.label}".` });
      continue;
    }
    if (keepOverrides && isInputOverridden(previous.config, previous.baseline, key)) {
      const draft = previous.config.inputs[key]!;
      const converted = inputValue(draft, field);
      const compatible = converted.ok && (!converted.present || draft.mode === "json" || matchesInputType(converted.value, field.type));
      if (compatible) {
        config.inputs[key] = draft;
        continue;
      }
      notices.push({
        kind: "discarded",
        message: `Your value for "${field.label}" was discarded: the input is now of type ${field.type}${before.type !== field.type ? ` (was ${before.type})` : ""}.`,
      });
    }
    config.inputs[key] = baseline.inputs[key]!;
  }
  for (const [key, field] of Object.entries(previous.system.input)) {
    if (Object.hasOwn(next.system.input, key)) continue;
    notices.push(
      keepOverrides && isInputOverridden(previous.config, previous.baseline, key)
        ? { kind: "discarded", message: `Input "${field.label}" was removed from the system; your value was discarded.` }
        : { kind: "info", message: `Input "${field.label}" was removed from the system.` },
    );
  }

  // Mock operations ----------------------------------------------------------
  const previousOps = new Map(previous.system.operations.map((o) => [o.id, o]));
  for (const op of next.system.operations) {
    if (!previousOps.has(op.id)) {
      config.mocks[op.id] = baseline.mocks[op.id]!;
      notices.push({ kind: "info", message: `New service operation "${op.label}".` });
      continue;
    }
    if (keepOverrides && isMockOverridden(previous.config, previous.baseline, op.id)) {
      config.mocks[op.id] = refreshMissingRows(previous.config.mocks[op.id]!, op.response as JsonObject);
      continue;
    }
    config.mocks[op.id] = baseline.mocks[op.id]!;
  }
  for (const op of previous.system.operations) {
    if (next.system.operations.some((o) => o.id === op.id)) continue;
    notices.push(
      keepOverrides && isMockOverridden(previous.config, previous.baseline, op.id)
        ? { kind: "discarded", message: `Service operation "${op.label}" was removed; your mocked response was discarded.` }
        : { kind: "info", message: `Service operation "${op.label}" was removed.` },
    );
  }

  // Scenario events ------------------------------------------------------------
  // An edited event list is kept while every event in it is still declared (payload
  // drafts are re-shaped to the current declaration); otherwise it is discarded.
  if (keepOverrides && areEventsOverridden(previous.config, previous.baseline)) {
    const missing = previous.config.events.filter((e) => !next.system.events.some((d) => d.id === e.event)).map((e) => e.event);
    if (missing.length === 0) {
      config.events = previous.config.events.map((draft) => reshapeEvent(draft, next.system));
    } else {
      notices.push({ kind: "discarded", message: `Your scenario events were discarded: ${[...new Set(missing)].map((id) => `"${id}"`).join(", ")} is no longer declared.` });
    }
  }

  // Announce reloaded scenario values (only for fields the user had not overridden). When
  // overrides are discarded the caller has switched scenario, so "reloaded" would mislead.
  if (keepOverrides) {
    const changed = scenarioValueChanges(previous, baseline, next.system);
    if (changed.length > 0) notices.push({ kind: "info", message: `Reloaded from scenario file: ${changed.join(", ")}.` });
  }

  return { config, baseline, notices };
}

/** A field-override keeps the user's rows; "missing" rows follow the current default response (per call in a sequence). */
function refreshMissingRows(draft: MockDraft, defaultResponse: JsonObject): MockDraft {
  if (draft.mode === "sequence") {
    return { mode: "sequence", responses: draft.responses.map((r) => refreshMissingRows(r, defaultResponse) as typeof r) };
  }
  if (draft.mode !== "fields") return draft;
  const kept = draft.fields.filter((f) => f.draft.kind !== "missing" || Object.hasOwn(defaultResponse, f.key));
  return { mode: "fields", fields: withMissingRows(kept, defaultResponse) };
}

function scenarioValueChanges(
  previous: { system: SystemDefinition; config: RunConfig; baseline: RunConfig },
  baseline: RunConfig,
  system: SystemDefinition,
): string[] {
  const changed: string[] = [];
  for (const [key, field] of Object.entries(system.input)) {
    if (!Object.hasOwn(previous.system.input, key) || isInputOverridden(previous.config, previous.baseline, key)) continue;
    if (!sameDraft(previous.baseline.inputs[key], baseline.inputs[key])) changed.push(field.label);
  }
  for (const op of system.operations) {
    if (!previous.system.operations.some((o) => o.id === op.id) || isMockOverridden(previous.config, previous.baseline, op.id)) continue;
    if (!sameDraft(previous.baseline.mocks[op.id], baseline.mocks[op.id])) changed.push(op.label);
  }
  if (!areEventsOverridden(previous.config, previous.baseline) && !sameDraft(previous.baseline.events, baseline.events)) changed.push("scenario events");
  return changed;
}

/** Keep the user's payload values for fields that are still declared; new fields start omitted. */
function reshapeEvent(draft: EventDraft, system: SystemDefinition): EventDraft {
  const declaration = system.events.find((e) => e.id === draft.event)!;
  const payload: EventDraft["payload"] = {};
  for (const key of Object.keys(declaration.payload)) payload[key] = draft.payload[key] ?? { mode: "omitted" };
  return { event: draft.event, payload, extraPayload: { ...draft.extraPayload } };
}
