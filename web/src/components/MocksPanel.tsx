import { useState } from "react";
import type { JsonObject, Operation, SystemDefinition } from "../../../engine/types";
import { componentColor } from "../lib/format";
import {
  appendSequenceCall,
  fieldDraftFromValue,
  fixedFromSequence,
  isMockOverridden,
  isSimpleField,
  mockSummary,
  moveSequenceCall,
  overrideFromDefault,
  removeSequenceCall,
  replaceSequenceCall,
  toSequence,
  withMissingRows,
  type FieldDraft,
  type FieldKind,
  type MockDraft,
  type MockField,
  type ResponseDraft,
  type RunConfig,
} from "../lib/runConfig";

interface Props {
  system: SystemDefinition;
  config: RunConfig;
  baseline: RunConfig;
  advanced: boolean;
  problems: Record<string, string>;
  onChange: (operationId: string, draft: MockDraft) => void;
}

export function MocksPanel({ system, config, baseline, advanced, problems, onChange }: Props) {
  if (system.operations.length === 0) return null;
  return (
    <section className="panel-section" aria-labelledby="mocks-heading">
      <h2 id="mocks-heading">Service responses</h2>
      <p className="hint">Mocked responses returned when the workflow calls each service.</p>
      {system.operations.map((op) => (
        <OperationCard
          key={op.id}
          system={system}
          operation={op}
          draft={config.mocks[op.id] ?? { mode: "default" }}
          overridden={isMockOverridden(config, baseline, op.id)}
          advanced={advanced}
          problems={Object.entries(problems)
            .filter(([where]) => where === `mock.${op.id}` || where.startsWith(`mock.${op.id}.`) || where.startsWith(`mock.${op.id}[`))
            .map(([, m]) => m)}
          onChange={(d) => onChange(op.id, d)}
        />
      ))}
    </section>
  );
}

function OperationCard({
  system,
  operation,
  draft,
  overridden,
  advanced,
  problems,
  onChange,
}: {
  system: SystemDefinition;
  operation: Operation;
  draft: MockDraft;
  overridden: boolean;
  advanced: boolean;
  problems: string[];
  onChange: (d: MockDraft) => void;
}) {
  // Follows the draft (customised operations open) until the user toggles it.
  const [openChoice, setOpen] = useState<boolean | null>(null);
  const open = openChoice ?? draft.mode !== "default";
  const component = system.components.findIndex((c) => c.id === operation.component);
  const defaultResponse = operation.response as JsonObject;
  const summary = mockSummary(draft);
  const asSequence = () => onChange(toSequence(draft, defaultResponse));

  return (
    <div className={`op-card ${overridden ? "op-card--overridden" : ""}`}>
      <button className="op-card__header" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="op-card__chevron" aria-hidden>
          {open ? "▾" : "▸"}
        </span>
        <span className="op-card__title">
          <span className="chip chip--small" style={{ ["--chip" as string]: componentColor(component) }}>
            {system.components[component]?.label ?? operation.component}
          </span>{" "}
          {operation.label}
        </span>
        <span className={`op-card__state op-card__state--${draft.mode}`}>{summary}</span>
        {overridden && <span className="badge badge--edited">edited</span>}
      </button>

      {open && (
        <div className="op-card__body">
          {draft.mode === "default" && (
            <>
              <ResponsePreview response={defaultResponse} />
              <div className="op-card__actions">
                <button className="button button--small" onClick={() => onChange(overrideFromDefault(defaultResponse))}>
                  Customise response
                </button>
                <button className="link" onClick={asSequence}>
                  Respond differently on each call
                </button>
              </div>
            </>
          )}

          {(draft.mode === "fields" || draft.mode === "json") && (
            <>
              <p className="hint">Returned on every call.</p>
              <ResponseEditor draft={draft} defaultResponse={defaultResponse} advanced={advanced} label={operation.label} onChange={onChange} />
            </>
          )}

          {draft.mode === "sequence" && (
            <SequenceEditor draft={draft} defaultResponse={defaultResponse} advanced={advanced} label={operation.label} onChange={onChange} />
          )}

          {problems.map((p) => (
            <div key={p} className="field__error">
              {p}
            </div>
          ))}

          {draft.mode !== "default" && (
            <div className="op-card__actions">
              <button className="link" onClick={() => onChange({ mode: "default" })}>
                Use default response
              </button>
              {draft.mode !== "sequence" && (
                <button className="link" onClick={asSequence}>
                  Respond differently on each call
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** One response, edited field by field (or as JSON in advanced mode). */
function ResponseEditor({
  draft,
  defaultResponse,
  advanced,
  label,
  onChange,
}: {
  draft: ResponseDraft;
  defaultResponse: JsonObject;
  advanced: boolean;
  label: string;
  onChange: (d: ResponseDraft) => void;
}) {
  return (
    <>
      {draft.mode === "fields" && (
        <FieldsEditor fields={draft.fields} defaultResponse={defaultResponse} advanced={advanced} onChange={(fields) => onChange({ mode: "fields", fields })} />
      )}
      {draft.mode === "json" &&
        (advanced ? (
          <textarea className="mono" rows={5} value={draft.text} onChange={(e) => onChange({ mode: "json", text: e.target.value })} aria-label={`${label} response JSON`} />
        ) : (
          <div className="special-value">
            Custom JSON response <code>{draft.text}</code> <span className="hint">(edit in advanced options)</span>
          </div>
        ))}
      {advanced && (
        <div className="op-card__actions">
          {draft.mode === "fields" && (
            <button className="link" onClick={() => onChange({ mode: "json", text: fieldsToJsonText(draft.fields) })}>
              Edit as JSON
            </button>
          )}
          {draft.mode === "json" && (
            <button className="link" onClick={() => onChange(jsonToFields(draft.text, defaultResponse) ?? draft)}>
              Edit as fields
            </button>
          )}
        </div>
      )}
    </>
  );
}

/** An ordered list of responses, one per call to the operation. */
function SequenceEditor({
  draft,
  defaultResponse,
  advanced,
  label,
  onChange,
}: {
  draft: Extract<MockDraft, { mode: "sequence" }>;
  defaultResponse: JsonObject;
  advanced: boolean;
  label: string;
  onChange: (d: MockDraft) => void;
}) {
  const count = draft.responses.length;
  return (
    <div className="mock-sequence">
      <p className="hint">
        Each call to this operation, from any step, gets the next response in order. A call after the last response stops the simulation
        (MOCK_SEQUENCE_EXHAUSTED).
      </p>
      {count === 1 && (
        <p className="hint hint--warning">
          Only one response: a second call stops the simulation. To return the same response on every call, choose “Use for every call”.
        </p>
      )}
      <ol className="mock-sequence__list">
        {draft.responses.map((response, i) => (
          <li key={i} className="mock-sequence__call">
            <div className="mock-sequence__header">
              <strong>Call {i + 1}</strong>
              <span className="mock-sequence__tools">
                <button className="link" disabled={i === 0} onClick={() => onChange(moveSequenceCall(draft, i, -1))} aria-label={`Move call ${i + 1} earlier`}>
                  ↑
                </button>
                <button className="link" disabled={i === count - 1} onClick={() => onChange(moveSequenceCall(draft, i, 1))} aria-label={`Move call ${i + 1} later`}>
                  ↓
                </button>
                <button
                  className="link"
                  disabled={count === 1}
                  title={count === 1 ? "A sequence needs at least one response" : undefined}
                  onClick={() => onChange(removeSequenceCall(draft, i))}
                >
                  remove
                </button>
                <button className="link" onClick={() => onChange(fixedFromSequence(draft, i))} title={`Keep only call ${i + 1}'s response and return it on every call`}>
                  Use for every call
                </button>
              </span>
            </div>
            <ResponseEditor
              draft={response}
              defaultResponse={defaultResponse}
              advanced={advanced}
              label={`${label} call ${i + 1}`}
              onChange={(r) => onChange(replaceSequenceCall(draft, i, r))}
            />
          </li>
        ))}
      </ol>
      <button className="button button--small" onClick={() => onChange(appendSequenceCall(draft, defaultResponse))}>
        + Add call {count + 1}
      </button>
    </div>
  );
}

function ResponsePreview({ response }: { response: JsonObject }) {
  const entries = Object.entries(response);
  if (entries.length === 0) return <div className="muted">Empty response {"{}"}</div>;
  return (
    <dl className="kv">
      {entries.map(([k, v]) => (
        <div key={k} className="kv__row">
          <dt>{k}</dt>
          <dd className="mono">{JSON.stringify(v)}</dd>
        </div>
      ))}
    </dl>
  );
}

const KIND_LABELS: Record<FieldKind, string> = {
  string: "text",
  number: "number",
  boolean: "true/false",
  null: "null",
  json: "JSON",
  missing: "missing (absent)",
};

function FieldsEditor({
  fields,
  defaultResponse,
  advanced,
  onChange,
}: {
  fields: MockField[];
  defaultResponse: JsonObject;
  advanced: boolean;
  onChange: (fields: MockField[]) => void;
}) {
  const update = (i: number, field: MockField) => onChange(fields.map((f, j) => (j === i ? field : f)));
  return (
    <div className="mock-fields">
      {fields.map((field, i) => (
        <div key={i} className={`mock-field ${field.draft.kind === "missing" ? "mock-field--missing" : ""}`}>
          {advanced && !Object.hasOwn(defaultResponse, field.key) ? (
            <input
              className="mock-field__key mono"
              value={field.key}
              onChange={(e) => update(i, { ...field, key: e.target.value })}
              aria-label="Field name"
            />
          ) : (
            <span className="mock-field__key mono">{field.key}</span>
          )}
          {advanced && (
            <select
              className="mock-field__kind"
              value={field.draft.kind}
              onChange={(e) => update(i, { ...field, draft: convertKind(field.draft, e.target.value as FieldKind) })}
              aria-label={`${field.key} type`}
            >
              {(Object.keys(KIND_LABELS) as FieldKind[]).map((k) => (
                <option key={k} value={k}>
                  {KIND_LABELS[k]}
                </option>
              ))}
            </select>
          )}
          <FieldValue draft={field.draft} advanced={advanced} label={field.key} onChange={(draft) => update(i, { ...field, draft })} />
          {advanced && !Object.hasOwn(defaultResponse, field.key) && (
            <button className="link" onClick={() => onChange(fields.filter((_, j) => j !== i))} aria-label={`Remove ${field.key}`}>
              remove
            </button>
          )}
        </div>
      ))}
      {advanced && (
        <button className="link" onClick={() => onChange([...fields, { key: "", draft: { kind: "string", text: "" } }])}>
          + add field
        </button>
      )}
      {!advanced && fields.some((f) => !isSimpleField(f.draft)) && (
        <p className="hint">Some values are null, missing or structured. Turn on advanced options to change their type.</p>
      )}
    </div>
  );
}

function FieldValue({ draft, advanced, label, onChange }: { draft: FieldDraft; advanced: boolean; label: string; onChange: (d: FieldDraft) => void }) {
  switch (draft.kind) {
    case "string":
      return <input value={draft.text} onChange={(e) => onChange({ kind: "string", text: e.target.value })} aria-label={`${label} value`} />;
    case "number":
      return (
        <input
          inputMode="decimal"
          value={draft.text}
          onChange={(e) => onChange({ kind: "number", text: e.target.value })}
          aria-label={`${label} value`}
        />
      );
    case "boolean":
      return (
        <select value={String(draft.value)} onChange={(e) => onChange({ kind: "boolean", value: e.target.value === "true" })} aria-label={`${label} value`}>
          <option value="true">true</option>
          <option value="false">false</option>
        </select>
      );
    case "json":
      return advanced ? (
        <input className="mono" value={draft.text} onChange={(e) => onChange({ kind: "json", text: e.target.value })} aria-label={`${label} JSON`} />
      ) : (
        <code className="special-badge">{draft.text}</code>
      );
    case "null":
      return <span className="special-badge">null</span>;
    case "missing":
      return <span className="special-badge special-badge--missing">field absent</span>;
  }
}

function convertKind(draft: FieldDraft, kind: FieldKind): FieldDraft {
  const text = draft.kind === "string" || draft.kind === "number" || draft.kind === "json" ? draft.text : draft.kind === "boolean" ? String(draft.value) : "";
  switch (kind) {
    case "string":
      return { kind, text };
    case "number":
      return { kind, text };
    case "boolean":
      return { kind, value: text === "true" };
    case "null":
      return { kind };
    case "missing":
      return { kind };
    case "json":
      return { kind, text: draft.kind === "string" ? JSON.stringify(text) : text || "null" };
  }
}

function fieldsToJsonText(fields: MockField[]): string {
  const obj: Record<string, unknown> = {};
  for (const { key, draft } of fields) {
    if (draft.kind === "missing") continue;
    if (draft.kind === "null") obj[key] = null;
    else if (draft.kind === "boolean") obj[key] = draft.value;
    else if (draft.kind === "string") obj[key] = draft.text;
    else if (draft.kind === "number") obj[key] = Number.isFinite(Number(draft.text)) ? Number(draft.text) : draft.text;
    else {
      try {
        obj[key] = JSON.parse(draft.text);
      } catch {
        obj[key] = draft.text;
      }
    }
  }
  return JSON.stringify(obj, null, 2);
}

function jsonToFields(text: string, defaultResponse: JsonObject): ResponseDraft | null {
  try {
    const value = JSON.parse(text);
    if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
    const fields = Object.entries(value as JsonObject).map(([key, v]) => ({ key, draft: fieldDraftFromValue(v) }));
    return { mode: "fields", fields: withMissingRows(fields, defaultResponse) };
  } catch {
    return null;
  }
}
