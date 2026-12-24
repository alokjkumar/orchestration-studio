import type { InputField, Primitive, SystemDefinition } from "../../../engine/types";
import type { InputDraft, RunConfig } from "../lib/runConfig";
import { isInputOverridden } from "../lib/runConfig";

interface Props {
  system: SystemDefinition;
  config: RunConfig;
  baseline: RunConfig;
  advanced: boolean;
  problems: Record<string, string>;
  onChange: (key: string, draft: InputDraft) => void;
  onExtraChange: (key: string, text: string | null) => void;
}

export function InputsPanel({ system, config, baseline, advanced, problems, onChange, onExtraChange }: Props) {
  const fields = Object.entries(system.input);
  const extras = Object.entries(config.extraInputs);
  return (
    <section className="panel-section" aria-labelledby="inputs-heading">
      <h2 id="inputs-heading">Inputs</h2>
      {fields.length === 0 && <p className="muted">This system declares no inputs.</p>}
      {fields.map(([key, field]) => (
        <InputRow
          key={key}
          id={key}
          field={field}
          draft={config.inputs[key] ?? { mode: "omitted" }}
          overridden={isInputOverridden(config, baseline, key)}
          advanced={advanced}
          problem={problems[`input.${key}`]}
          onChange={(draft) => onChange(key, draft)}
        />
      ))}
      {extras.length > 0 &&
        (advanced ? (
          <div className="field">
            <div className="field__label">Undeclared inputs (sent as-is)</div>
            {extras.map(([key, text]) => (
              <div key={key} className="field__row">
                <code className="field__key">{key}</code>
                <input className="mono" value={text} onChange={(e) => onExtraChange(key, e.target.value)} aria-label={`${key} JSON`} />
                <button className="link" onClick={() => onExtraChange(key, null)}>
                  remove
                </button>
              </div>
            ))}
          </div>
        ) : (
          <p className="hint">
            This scenario also sends {extras.length} undeclared input{extras.length > 1 ? "s" : ""}. Turn on advanced options to see them.
          </p>
        ))}
    </section>
  );
}

/**
 * One typed value: a system input, or (payload) an event payload field. Payload fields
 * have no engine default: an omitted field is absent, and the engine rejects the event.
 */
export function InputRow({
  id,
  field,
  draft,
  overridden,
  advanced,
  problem,
  onChange,
  payload = false,
}: {
  id: string;
  /** An input, or an event payload field (which may declare its allowed values). */
  field: InputField & { values?: Primitive[] };
  draft: InputDraft;
  overridden: boolean;
  advanced: boolean;
  problem?: string;
  onChange: (d: InputDraft) => void;
  payload?: boolean;
}) {
  if (payload) field = { ...field, default: undefined };
  const inputId = `input-${id}`;
  const defaultText = field.default !== undefined ? String(field.default) : undefined;
  const placeholder = defaultText !== undefined ? `default: ${defaultText}` : "required";
  const fractional = field.type === "integer" && draft.mode === "value" && /\.\d*[1-9]/.test(draft.text);

  return (
    <div className={`field ${overridden ? "field--overridden" : ""}`}>
      <label className="field__label" htmlFor={inputId}>
        {field.label}
        <span className="field__type">{field.type}</span>
        {overridden && <span className="badge badge--edited">edited</span>}
      </label>
      {field.description && <div className="field__help">{field.description}</div>}

      {advanced && (
        <div className="segmented" role="radiogroup" aria-label={`${field.label} mode`}>
          {(["value", "omitted", "json"] as const).map((mode) => (
            <button
              key={mode}
              role="radio"
              aria-checked={draft.mode === mode}
              className={draft.mode === mode ? "is-active" : ""}
              onClick={() => onChange(switchMode(draft, mode, defaultText))}
            >
              {mode === "value" ? "Value" : mode === "omitted" ? (payload ? "Omit field" : "Omit (use default)") : "Raw JSON"}
            </button>
          ))}
        </div>
      )}

      {draft.mode === "json" ? (
        advanced ? (
          <input id={inputId} className="mono" value={draft.text} onChange={(e) => onChange({ mode: "json", text: e.target.value })} />
        ) : (
          <div className="special-value">
            Custom value <code>{draft.text}</code> <span className="hint">(edit in advanced options)</span>
          </div>
        )
      ) : field.values && field.values.length > 0 ? (
        <select
          id={inputId}
          value={draft.mode === "value" ? draft.text : ""}
          onChange={(e) => onChange(e.target.value === "" ? { mode: "omitted" } : { mode: "value", text: e.target.value })}
          aria-invalid={!!problem}
        >
          <option value="">{defaultText !== undefined ? `Default (${defaultText})` : "Not set"}</option>
          {draft.mode === "value" && draft.text !== "" && !field.values.some((v) => String(v) === draft.text) && (
            <option value={draft.text}>{draft.text} — not an allowed value</option>
          )}
          {field.values.map((v) => (
            <option key={String(v)} value={String(v)}>
              {String(v)}
            </option>
          ))}
        </select>
      ) : field.type === "boolean" ? (
        <select
          id={inputId}
          value={draft.mode === "value" ? draft.text : ""}
          onChange={(e) => onChange(e.target.value === "" ? { mode: "omitted" } : { mode: "value", text: e.target.value })}
        >
          <option value="">{defaultText !== undefined ? `Default (${defaultText})` : "Not set"}</option>
          <option value="true">true</option>
          <option value="false">false</option>
        </select>
      ) : (
        <div className="field__row">
          <input
            id={inputId}
            inputMode={field.type === "string" ? "text" : "decimal"}
            value={draft.mode === "value" ? draft.text : ""}
            placeholder={placeholder}
            onChange={(e) => onChange({ mode: "value", text: e.target.value })}
            aria-invalid={!!problem}
          />
          {draft.mode === "value" && defaultText !== undefined && (
            <button className="link" onClick={() => onChange({ mode: "omitted" })} title="Clear and use the declared default">
              use default
            </button>
          )}
        </div>
      )}
      {draft.mode === "omitted" && field.default === undefined && (
        <div className="field__warn">
          {payload ? "Omitted: the engine will reject the event (missing payload field)." : "No value and no default: the engine will report this input as missing."}
        </div>
      )}
      {fractional && <div className="field__warn">Not a whole number: the engine will reject it as malformed input.</div>}
      {problem && <div className="field__error">{problem}</div>}
    </div>
  );
}

function switchMode(draft: InputDraft, mode: InputDraft["mode"], defaultText: string | undefined): InputDraft {
  if (mode === draft.mode) return draft;
  if (mode === "omitted") return { mode: "omitted" };
  const current = draft.mode === "omitted" ? (defaultText ?? "") : draft.text;
  if (mode === "json") return { mode: "json", text: draft.mode === "value" ? JSON.stringify(current) : current };
  return { mode: "value", text: draft.mode === "json" ? unquote(current) : current };
}

function unquote(text: string): string {
  try {
    const v = JSON.parse(text);
    return typeof v === "string" || typeof v === "number" || typeof v === "boolean" ? String(v) : text;
  } catch {
    return text;
  }
}
