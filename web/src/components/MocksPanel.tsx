import { useState } from "react";
import type { JsonObject, Operation, SystemDefinition } from "../../../engine/types";
import { componentColor } from "../lib/format";
import {
  appendSequenceCall,
  contractForm,
  contractProblems,
  fieldDraftFromValue,
  fixedFromSequence,
  isMockOverridden,
  mockSummary,
  moveSequenceCall,
  overrideFromDefault,
  removeSequenceCall,
  replaceSequenceCall,
  setFieldPresent,
  setResponseStatus,
  toSequence,
  withMissingRows,
  type FieldDraft,
  type FieldKind,
  type MockDraft,
  type ContractRow,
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
  const defaultResponse = operation.default as JsonObject;
  const summary = mockSummary(draft);
  const asSequence = () => onChange(toSequence(draft, defaultResponse));
  // Non-blocking: the run still happens, and the engine reports INVALID_SCENARIO.
  const notes = contractProblems(operation, draft);

  return (
    <div className={`op-card ${overridden ? "op-card--overridden" : ""}`}>
      <button className="op-card__header" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="op-card__chevron" aria-hidden>
          {open ? "▾" : "▸"}
        </span>
        <span className="op-card__title">
          <span className="chip chip--small" style={{ ["--chip" as string]: componentColor(component) }}>
            {system.components[component]?.label ?? operation.component}
          </span>
          <span className="op-card__operation">{operation.label}</span>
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
              <ResponseEditor operation={operation} draft={draft} defaultResponse={defaultResponse} advanced={advanced} label={operation.label} onChange={onChange} />
            </>
          )}

          {draft.mode === "sequence" && (
            <SequenceEditor operation={operation} draft={draft} defaultResponse={defaultResponse} advanced={advanced} label={operation.label} onChange={onChange} />
          )}

          {problems.map((p) => (
            <div key={p} className="field__error" role="alert">
              {p}
            </div>
          ))}
          {notes.length > 0 && (
            <div className="field__warning" role="status">
              <strong>Breaks the service contract</strong> (the simulation will stop with INVALID_SCENARIO):
              <ul>
                {notes.map((n) => (
                  <li key={n.where}>{n.message}</li>
                ))}
              </ul>
            </div>
          )}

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

/** One response, edited through its contract (or as JSON in advanced mode). */
function ResponseEditor({
  operation,
  draft,
  defaultResponse,
  advanced,
  label,
  onChange,
}: {
  operation: Operation;
  draft: ResponseDraft;
  defaultResponse: JsonObject;
  advanced: boolean;
  label: string;
  onChange: (d: ResponseDraft) => void;
}) {
  return (
    <>
      {draft.mode === "fields" && (
        <ContractFieldsEditor operation={operation} fields={draft.fields} advanced={advanced} label={label} onChange={(fields) => onChange({ mode: "fields", fields })} />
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
  operation,
  draft,
  defaultResponse,
  advanced,
  label,
  onChange,
}: {
  operation: Operation;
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
              operation={operation}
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

/**
 * A response edited through the operation's contract: pick a status (labels from the
 * contract), then fill that status's fields with typed controls. Optional fields can be
 * made present or absent. Fields the contract does not declare are kept, marked, and can
 * be removed; advanced mode can add them on purpose, to reproduce a contract error.
 */
function ContractFieldsEditor({
  operation,
  fields,
  advanced,
  label,
  onChange,
}: {
  operation: Operation;
  fields: MockField[];
  advanced: boolean;
  label: string;
  onChange: (fields: MockField[]) => void;
}) {
  const form = contractForm(operation, fields);
  const statusField = fields.find((f) => f.key === "status");
  const rawStatus = statusField?.draft.kind === "string" ? statusField.draft.text : statusField ? "(not text)" : "(absent)";
  const setRow = (key: string, draft: FieldDraft) => onChange([...fields.filter((f) => f.key !== key), { key, draft }]);
  const statusId = `${label}-status`.replace(/\s+/g, "-");
  return (
    <div className="mock-fields mock-fields--contract">
      {form.statuses && (
        <div className="mock-field">
          <label className="mock-field__key" htmlFor={statusId}>
            Status
          </label>
          <select id={statusId} value={form.status ?? ""} onChange={(e) => onChange(setResponseStatus(operation, fields, e.target.value))}>
            {form.status === null && <option value="">{rawStatus} — not a declared status</option>}
            {form.statuses.map((s) => (
              <option key={s.value} value={s.value} title={s.description}>
                {s.label === s.value ? s.value : `${s.label} (${s.value})`}
              </option>
            ))}
          </select>
        </div>
      )}
      {form.rows.map((row) => (
        <ContractFieldRow
          key={row.key}
          row={row}
          advanced={advanced}
          onChange={(draft) => setRow(row.key, draft)}
          onPresent={(present) => onChange(setFieldPresent(operation, fields, row.key, present))}
        />
      ))}
      {form.undeclared.map((field) => (
        <div key={field.key} className="mock-field mock-field--undeclared">
          <span className="mock-field__key mono">{field.key || "(no name)"}</span>
          <FieldValue draft={field.draft} advanced={advanced} label={field.key} onChange={(draft) => setRow(field.key, draft)} />
          <span className="special-badge" title="The contract does not declare this field for this status">
            not in contract
          </span>
          <button className="link" onClick={() => onChange(fields.filter((f) => f.key !== field.key))} aria-label={`Remove ${field.key}`}>
            remove
          </button>
        </div>
      ))}
      {advanced && (
        <button className="link" onClick={() => onChange([...fields, { key: `field${fields.length + 1}`, draft: { kind: "string", text: "" } }])}>
          + add an undeclared field
        </button>
      )}
    </div>
  );
}

function ContractFieldRow({
  row,
  advanced,
  onChange,
  onPresent,
}: {
  row: ContractRow;
  advanced: boolean;
  onChange: (draft: FieldDraft) => void;
  onPresent: (present: boolean) => void;
}) {
  const { key, spec, draft } = row;
  const name = spec.label ?? key;
  const absent = draft.kind === "missing";
  const range = spec.min !== undefined || spec.max !== undefined ? ` ${spec.min ?? "…"}–${spec.max ?? "…"}` : "";
  return (
    <div className={`mock-field ${absent ? "mock-field--missing" : ""}`}>
      <span className="mock-field__key" title={spec.description}>
        {name}
        {name !== key && <span className="mono muted"> {key}</span>}
        <span className="muted">
          {" "}
          {spec.type}
          {range}
          {spec.optional ? ", optional" : ""}
        </span>
      </span>
      {spec.optional && (
        <label className="mock-field__present">
          <input type="checkbox" checked={!absent} onChange={(e) => onPresent(e.target.checked)} /> present
        </label>
      )}
      {absent ? (
        spec.optional ? (
          <span className="special-badge special-badge--missing">field absent</span>
        ) : (
          <>
            <span className="special-badge special-badge--missing">required but absent</span>
            <button className="link" onClick={() => onPresent(true)}>
              add a value
            </button>
          </>
        )
      ) : spec.values && (draft.kind === "string" || draft.kind === "number" || draft.kind === "boolean") ? (
        <select
          value={draft.kind === "boolean" ? String(draft.value) : draft.text}
          onChange={(e) => onChange(fieldDraftFromValue(spec.values!.find((v) => String(v) === e.target.value) ?? e.target.value))}
          aria-label={`${name} value`}
        >
          {!spec.values.some((v) => String(v) === (draft.kind === "boolean" ? String(draft.value) : draft.text)) && (
            <option value={draft.kind === "boolean" ? String(draft.value) : draft.text}>{draft.kind === "boolean" ? String(draft.value) : draft.text} — not allowed</option>
          )}
          {spec.values.map((v) => (
            <option key={String(v)} value={String(v)}>
              {String(v)}
            </option>
          ))}
        </select>
      ) : (
        <FieldValue draft={draft} advanced={advanced} label={name} onChange={onChange} />
      )}
      {row.placeholder && !absent && (
        <span className="hint hint--warning" title="Made up when the status changed: the default response has no value for it">
          placeholder: set a value
        </span>
      )}
      {advanced && !absent && (
        <select
          className="mock-field__kind"
          value={draft.kind}
          onChange={(e) => onChange(convertKind(draft, e.target.value as FieldKind))}
          aria-label={`${name} type`}
          title="Send a value of another type, to see how the contract check reports it"
        >
          {(Object.keys(KIND_LABELS) as FieldKind[]).map((k) => (
            <option key={k} value={k}>
              {KIND_LABELS[k]}
            </option>
          ))}
        </select>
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
