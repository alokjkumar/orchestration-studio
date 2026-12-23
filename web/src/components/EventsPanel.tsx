/**
 * Events: the scenario's queued events (part of the run configuration), the card that
 * injects an event into a suspended run, and the bar shown while a resumed run is on
 * screen. Display and drafting only: whether an event is accepted, and what happens
 * next, is decided by the engine's resume().
 */
import { useState, type MouseEvent } from "react";
import type { Checkpoint, DeliveredEvent, SimulationError, SystemDefinition, Waiting } from "../../../engine/types";
import { areEventsOverridden, eventFromDraft, newEventDraft, type EventDraft, type RunConfig } from "../lib/runConfig";
import type { Continuation } from "../lib/session";
import { InputRow } from "./InputsPanel";

// ---------------------------------------------------------------------------
// Scenario events (run configuration)
// ---------------------------------------------------------------------------

export function EventsPanel({
  system,
  config,
  baseline,
  advanced,
  problems,
  onChange,
}: {
  system: SystemDefinition;
  config: RunConfig;
  baseline: RunConfig;
  advanced: boolean;
  problems: Record<string, string>;
  onChange: (events: EventDraft[]) => void;
}) {
  const [adding, setAdding] = useState(system.events[0]?.id ?? "");
  if (system.events.length === 0 && config.events.length === 0) return null;
  const overridden = areEventsOverridden(config, baseline);
  const declaration = system.events.find((e) => e.id === adding) ?? system.events[0];

  return (
    <section className="panel-section" aria-labelledby="events-heading">
      <h2 id="events-heading">
        Events {overridden && <span className="badge badge--edited">edited</span>}
      </h2>
      <p className="hint">
        Delivered in order, one each time the run waits. An event the run is not waiting for, or one left over at the end, stops the simulation.
      </p>
      {config.events.length === 0 && <p className="muted">No events: the run stops at the first wait and can be continued by sending an event.</p>}
      <ol className="event-list">
        {config.events.map((draft, i) => (
          <li key={i} className="event-card">
            <div className="event-card__head">
              <span className="event-card__n">{i + 1}</span>
              <strong>{system.events.find((e) => e.id === draft.event)?.label ?? draft.event}</strong>
              <code className="muted">{draft.event}</code>
              <button className="link" onClick={() => onChange(config.events.filter((_, j) => j !== i))}>
                remove
              </button>
            </div>
            <PayloadFields
              system={system}
              draft={draft}
              idPrefix={`event-${i}`}
              advanced={advanced}
              problems={problems}
              problemPrefix={`event[${i}]`}
              onChange={(next) => onChange(config.events.map((e, j) => (j === i ? next : e)))}
            />
          </li>
        ))}
      </ol>
      {declaration && (
        <div className="field__row">
          <select value={declaration.id} onChange={(e) => setAdding(e.target.value)} aria-label="Event to add">
            {system.events.map((e) => (
              <option key={e.id} value={e.id}>
                {e.label}
              </option>
            ))}
          </select>
          <button className="button button--small" onClick={() => onChange([...config.events, newEventDraft(declaration)])}>
            Add event
          </button>
        </div>
      )}
    </section>
  );
}

function PayloadFields({
  system,
  draft,
  idPrefix,
  advanced,
  problems,
  problemPrefix,
  onChange,
  simple = false,
}: {
  system: SystemDefinition;
  draft: EventDraft;
  idPrefix: string;
  advanced: boolean;
  problems: Record<string, string>;
  problemPrefix: string;
  onChange: (draft: EventDraft) => void;
  simple?: boolean;
}) {
  const fields = Object.entries(system.events.find((e) => e.id === draft.event)?.payload ?? {});
  const extras = Object.entries(draft.extraPayload);
  if (fields.length === 0 && extras.length === 0) return <div className="muted event-card__empty">No payload.</div>;
  return (
    <div className={simple ? "payload payload--simple" : "payload"}>
      {fields.map(([key, field]) => (
        <InputRow
          key={key}
          id={`${idPrefix}-${key}`}
          field={field}
          draft={draft.payload[key] ?? { mode: "omitted" }}
          overridden={false}
          advanced={advanced && !simple}
          problem={problems[`${problemPrefix}.payload.${key}`]}
          payload
          onChange={(d) => onChange({ ...draft, payload: { ...draft.payload, [key]: d } })}
        />
      ))}
      {extras.length > 0 && (
        <div className="hint">
          Undeclared payload fields (sent as-is): {extras.map(([k, v]) => `${k} = ${v}`).join(", ")}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Injecting an event into a suspended run
// ---------------------------------------------------------------------------

/**
 * Sends one event to the run on screen. The parent keys this component by checkpoint,
 * so the form starts afresh at every suspension. A double click is ignored, and the
 * session only delivers the event while the run is still suspended at `checkpoint`.
 */
export function EventInjector({
  system,
  waiting,
  checkpoint,
  advanced,
  compact = false,
  onSend,
}: {
  system: SystemDefinition;
  waiting: Waiting;
  checkpoint: Checkpoint;
  advanced: boolean;
  compact?: boolean;
  onSend: (from: Checkpoint, event: DeliveredEvent) => SimulationError | null;
}) {
  const awaited = system.events.find((e) => e.id === waiting.event.id);
  const [draft, setDraft] = useState<EventDraft | null>(() => (awaited ? newEventDraft(awaited) : null));
  const [rejection, setRejection] = useState<SimulationError | null>(null);
  if (!draft) return null;

  const converted = eventFromDraft(system, draft);
  const problems = converted.ok ? {} : Object.fromEntries(converted.problems.map((p) => [p.where, p.message]));
  const send = (e: MouseEvent) => {
    if (e.detail > 1 || !converted.ok) return; // the second click of a double click
    setRejection(onSend(checkpoint, converted.event));
  };
  const choose = (id: string) => {
    const declaration = system.events.find((x) => x.id === id);
    if (declaration) setDraft(newEventDraft(declaration));
    setRejection(null);
  };

  return (
    <div className={`inject-card ${compact ? "inject-card--compact" : ""}`} aria-label="Send an event">
      <div className="inject-card__kicker">⏸ Waiting at “{waiting.label}”</div>
      <div className="inject-card__title">
        Send event{" "}
        {advanced && !compact ? (
          <select value={draft.event} onChange={(e) => choose(e.target.value)} aria-label="Event to send">
            {system.events.map((ev) => (
              <option key={ev.id} value={ev.id}>
                {ev.label}
                {ev.id === waiting.event.id ? " (awaited)" : ""}
              </option>
            ))}
          </select>
        ) : (
          <strong>{system.events.find((e) => e.id === draft.event)?.label ?? draft.event}</strong>
        )}
      </div>
      <PayloadFields
        system={system}
        draft={draft}
        idPrefix={`inject-${checkpoint.step}`}
        advanced={advanced}
        problems={problems}
        problemPrefix="event"
        simple={compact}
        onChange={(d) => {
          setDraft(d);
          setRejection(null);
        }}
      />
      <button className="button button--primary" onClick={send} disabled={!converted.ok}>
        Send “{system.events.find((e) => e.id === draft.event)?.label ?? draft.event}”
      </button>
      {rejection && (
        <div className="inject-card__rejection" role="alert">
          <strong>Rejected ({rejection.code})</strong> {rejection.message} The run is still waiting.
          {rejection.issues && (
            <ul className="problems">
              {rejection.issues.map((i, k) => (
                <li key={k}>
                  <code>{i.path}</code> {i.message}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

/** Shown while a run continued by injected events is on screen. */
export function ContinuationBar({ continuation, onRestart, compact = false }: { continuation: Continuation; onRestart: () => void; compact?: boolean }) {
  const n = continuation.injected.length;
  return (
    <div className={`continuation-bar ${compact ? "continuation-bar--compact" : ""}`} role="status">
      <span>
        <span className="badge badge--resumed">Resumed</span> {n} injected event{n === 1 ? "" : "s"}
        {!compact && <span className="muted"> · not part of the scenario; scenario expectations don't apply</span>}
      </span>
      <button className="button button--small" onClick={onRestart} title="Discard the injected events and run the simulation again from the start with the current configuration">
        ↺ Restart simulation
      </button>
    </div>
  );
}
