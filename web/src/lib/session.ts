/**
 * The UI session: which system and scenario are selected, the last valid definition,
 * and the user's temporary run configuration. syncSession() brings a session up to
 * date with the latest discovered files; isCurrent() says whether a result may be
 * shown. Together they guarantee a result is only ever computed from the definition
 * and configuration that are on screen.
 *
 * A session may also hold a CONTINUATION: a run the user resumed by injecting events
 * into a suspended simulation. It is tied to the definition revision and configuration
 * it was started from. Any change to either discards it (with a notice); it is never
 * resumed against a modified definition or re-applied to a new run.
 */
import { resume } from "../../../engine/simulator";
import type { Checkpoint, DeliveredEvent, ScenarioDefinition, SimulationError, SimulationResult, SystemDefinition } from "../../../engine/types";
import type { SystemEntry } from "./discovery";
import { reconcile, type Notice } from "./reconcile";
import { configFromScenario, type RunConfig } from "./runConfig";

export interface Session {
  dir: string;
  /** Revision of the entry this session was last reconciled against. */
  revision: string;
  /** The last VALID definition (kept while the file on disk is temporarily invalid). */
  system: SystemDefinition;
  scenarioName: string | null;
  baseline: RunConfig;
  config: RunConfig;
  /** A run continued by injected events; shown instead of the live run while it exists. */
  continuation: Continuation | null;
}

export interface Continuation {
  /** The latest result of the resumed run (suspended again, completed or an error). */
  result: SimulationResult;
  /** The events the user injected, in order. */
  injected: DeliveredEvent[];
}

export interface SyncResult {
  session: Session | null;
  notices: Notice[];
}

export function findScenario(entry: SystemEntry, name: string | null): ScenarioDefinition | null {
  return entry.scenarios.find((s) => s.name === name) ?? null;
}

/** A fresh session for an entry, loading the named scenario (or the first one). */
export function openSession(entry: SystemEntry, scenarioName?: string | null): Session | null {
  if (!entry.system) return null;
  const scenario = findScenario(entry, scenarioName ?? null) ?? entry.scenarios[0] ?? null;
  const baseline = configFromScenario(entry.system, scenario);
  return { dir: entry.dir, revision: entry.revision, system: entry.system, scenarioName: scenario?.name ?? null, baseline, config: baseline, continuation: null };
}

export function syncSession(session: Session | null, entry: SystemEntry | undefined): SyncResult {
  if (!entry) return { session, notices: [] };
  if (!entry.system) {
    // Invalid on disk: keep the last valid session for display; isCurrent() will be false.
    return { session: session?.dir === entry.dir ? session : null, notices: [] };
  }
  if (!session || session.dir !== entry.dir) return { session: openSession(entry), notices: [] };
  if (session.revision === entry.revision) return { session, notices: [] };

  const notices: Notice[] = [{ kind: "info", message: `"${entry.name}" was updated on disk.` }];
  if (session.continuation) notices.push(continuationDiscarded(session.continuation, "The definition or scenario file changed"));
  let scenario = findScenario(entry, session.scenarioName);
  let discardOverrides = false;
  if (session.scenarioName && !scenario) {
    scenario = entry.scenarios[0] ?? null;
    discardOverrides = true;
    notices.push({
      kind: "discarded",
      message: `Scenario "${session.scenarioName}" no longer exists; ${scenario ? `switched to "${scenario.name}"` : "using system defaults"} and discarded your changes.`,
    });
  }
  const reconciled = reconcile(
    { system: session.system, config: session.config, baseline: session.baseline },
    { system: entry.system, scenario },
    { discardOverrides },
  );
  notices.push(...reconciled.notices);
  return {
    session: {
      dir: entry.dir,
      revision: entry.revision,
      system: entry.system,
      scenarioName: scenario?.name ?? null,
      baseline: reconciled.baseline,
      config: reconciled.config,
      continuation: null,
    },
    notices,
  };
}

/** True only when the session reflects exactly the valid definition currently on disk. */
export function isCurrent(session: Session | null, entry: SystemEntry | undefined): boolean {
  return !!session && !!entry?.system && session.dir === entry.dir && session.revision === entry.revision;
}

// ---------------------------------------------------------------------------
// Continuation: injected events
// ---------------------------------------------------------------------------

/** The result on screen: the continuation's, or else the live run's. */
export function shownResult(session: Session | null, live: SimulationResult | null): SimulationResult | null {
  return session?.continuation?.result ?? live;
}

export type InjectOutcome =
  | { kind: "accepted"; session: Session }
  | { kind: "rejected"; rejection: SimulationError }
  /** The run on screen is no longer suspended at `from` (e.g. a second click): nothing was sent. */
  | { kind: "ignored" };

/**
 * Deliver an event to the suspended run on screen. `from` is the checkpoint the user
 * was looking at when they sent the event: the event is delivered only if the run on
 * screen is still suspended at exactly that checkpoint, so a duplicate click can never
 * deliver the event twice. The engine alone decides whether the event is accepted.
 */
export function injectEvent(
  session: Session,
  definition: unknown,
  live: SimulationResult | null,
  from: Checkpoint,
  event: DeliveredEvent,
): InjectOutcome {
  const current = shownResult(session, live);
  if (current?.status !== "suspended" || current.checkpoint !== from) return { kind: "ignored" };
  const resumed = resume(definition, from, event);
  if (!resumed.accepted) return { kind: "rejected", rejection: resumed.rejection };
  return {
    kind: "accepted",
    session: { ...session, continuation: { result: resumed.result, injected: [...(session.continuation?.injected ?? []), event] } },
  };
}

/** Restart: discard the continuation and its injected events; the live run (current configuration) is shown again. */
export function restartSimulation(session: Session): Session {
  return session.continuation ? { ...session, continuation: null } : session;
}

/** A new run configuration. It starts a fresh run, so any continuation is discarded. */
export function withConfig(session: Session, config: RunConfig): Session {
  return { ...session, config, continuation: null };
}

export function continuationDiscarded(continuation: Continuation, cause: string): Notice {
  const n = continuation.injected.length;
  return {
    kind: "discarded",
    message: `${cause} after you injected ${n} event${n === 1 ? "" : "s"}. The resumed run was discarded (it is never resumed against a changed definition or configuration); showing a fresh simulation.`,
  };
}
