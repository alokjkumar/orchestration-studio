/**
 * The UI session: which system and scenario are selected, the last valid definition,
 * and the user's temporary run configuration. syncSession() brings a session up to
 * date with the latest discovered files; isCurrent() says whether a result may be
 * shown. Together they guarantee a result is only ever computed from the definition
 * and configuration that are on screen.
 */
import type { ScenarioDefinition, SystemDefinition } from "../../../engine/types";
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
  return { dir: entry.dir, revision: entry.revision, system: entry.system, scenarioName: scenario?.name ?? null, baseline, config: baseline };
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
    },
    notices,
  };
}

/** True only when the session reflects exactly the valid definition currently on disk. */
export function isCurrent(session: Session | null, entry: SystemEntry | undefined): boolean {
  return !!session && !!entry?.system && session.dir === entry.dir && session.revision === entry.revision;
}
