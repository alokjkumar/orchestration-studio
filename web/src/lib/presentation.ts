/**
 * Presentation metadata: optional systems/<dir>/presentation.json. It groups related
 * executable nodes into business-level subprocesses. It is never passed to the engine,
 * so it cannot change simulation results, business rules or traces.
 *
 * validatePresentation() checks the metadata against a validated definition. A problem
 * in one subprocess disables only that subprocess (its nodes are shown normally); a
 * problem with the file as a whole disables every subprocess. Nothing is guessed: an
 * ambiguous group is reported, never collapsed.
 *
 * Rules (see CLAUDE.md, "Presentation metadata"):
 *   F1  the file is JSON matching the strict schema, with no reserved keys
 *   S1  id is an identifier, unique, and not equal to any node id
 *   S2  label is non-empty
 *   S3  nodes lists at least 2 distinct, existing node ids
 *   S4  no trigger or outcome members
 *   S5  a node belongs to at most one subprocess
 *   S6  all members have the same owning component
 *   S7  every transition from outside the group lands on one member (the entry)
 *   S8  every member is reachable from the entry using only transitions inside the group
 *   S9  at least one transition leaves the group
 *   S10 exits[].to is a non-member that some member transitions to; at most one label per target
 */
import { z } from "zod";
import { findForbiddenKeys, formatZodIssues } from "../../../engine/schema";
import type { SystemDefinition } from "../../../engine/types";
import { nodeBranches } from "./graph";

export interface SubprocessExit {
  /** The node outside the group that the labelled exit leads to. */
  to: string;
  label: string;
}

export interface Subprocess {
  id: string;
  label: string;
  description?: string;
  /** Member node ids, as listed in presentation.json. */
  nodes: string[];
  exits: SubprocessExit[];
  /** The single member that every transition from outside the group enters. */
  entry: string;
  /** Owning component shared by every member (null when the members have none). */
  component: string | null;
}

export interface PresentationProblem {
  path: string;
  message: string;
  /** Set when the problem disables a single subprocess; absent for file-level problems. */
  subprocessId?: string;
}

export interface PresentationResult {
  /** Valid subprocesses only, in file order. */
  subprocesses: Subprocess[];
  problems: PresentationProblem[];
}

export const EMPTY_PRESENTATION: PresentationResult = { subprocesses: [], problems: [] };

const IDENTIFIER = /^[A-Za-z][A-Za-z0-9_-]*$/;
const Identifier = z.string().regex(IDENTIFIER, "must start with a letter and contain only letters, digits, '_' or '-'");
const Label = z.string().trim().min(1, "must not be empty");

const ExitSchema = z.strictObject({ to: Identifier, label: Label });

const SubprocessSchema = z.strictObject({
  id: Identifier,
  label: Label,
  description: z.string().optional(),
  nodes: z.array(Identifier).min(2, "must list at least 2 nodes (a single node already has its own label)"),
  exits: z.array(ExitSchema).default([]),
});

export const PresentationSchema = z.strictObject({ subprocesses: z.array(SubprocessSchema).default([]) });

export function validatePresentation(system: SystemDefinition, raw: unknown): PresentationResult {
  if (raw === undefined) return EMPTY_PRESENTATION;
  const unsafe = findForbiddenKeys(raw);
  if (unsafe.length > 0) return { subprocesses: [], problems: unsafe };
  const parsed = PresentationSchema.safeParse(raw);
  if (!parsed.success) return { subprocesses: [], problems: formatZodIssues(parsed.error) };

  const declared = parsed.data.subprocesses;
  const problems: PresentationProblem[] = [];
  const invalid = new Set<number>();
  const fail = (i: number, path: string, message: string) => {
    invalid.add(i);
    problems.push({ path: `subprocesses[${i}] (${declared[i]!.id})${path}`, message, subprocessId: declared[i]!.id });
  };

  const nodes = new Map(system.nodes.map((n) => [n.id, n]));
  const edges = system.nodes.flatMap((n) => nodeBranches(n).map((b) => ({ from: n.id, to: b.to })));

  // S5: which subprocesses claim each node.
  const claims = new Map<string, number[]>();
  declared.forEach((sp, i) => {
    for (const id of new Set(sp.nodes)) claims.set(id, [...(claims.get(id) ?? []), i]);
  });

  const seenIds = new Map<string, number>();
  const entries: Array<string | null> = [];
  const components: Array<string | null> = [];

  declared.forEach((sp, i) => {
    entries[i] = null;
    components[i] = null;
    // S1
    if (seenIds.has(sp.id)) {
      fail(i, ".id", `duplicate subprocess id "${sp.id}"`);
      fail(seenIds.get(sp.id)!, ".id", `duplicate subprocess id "${sp.id}"`);
    } else seenIds.set(sp.id, i);
    if (nodes.has(sp.id)) fail(i, ".id", `"${sp.id}" is already a node id; subprocess ids must differ from node ids`);

    // S3
    const seen = new Set<string>();
    let allKnown = true;
    sp.nodes.forEach((id, j) => {
      if (seen.has(id)) fail(i, `.nodes[${j}]`, `node "${id}" is listed twice`);
      seen.add(id);
      const node = nodes.get(id);
      if (!node) {
        allKnown = false;
        fail(i, `.nodes[${j}]`, `unknown node "${id}" (not in system.json)`);
        return;
      }
      // S4
      if (node.type === "trigger" || node.type === "outcome") {
        fail(i, `.nodes[${j}]`, `"${id}" is ${node.type === "outcome" ? "an" : "a"} ${node.type} node; trigger and outcome nodes cannot be grouped`);
      }
      // S5
      const others = (claims.get(id) ?? []).filter((k) => k !== i).map((k) => `"${declared[k]!.id}"`);
      if (others.length > 0) fail(i, `.nodes[${j}]`, `node "${id}" also belongs to subprocess ${others.join(", ")}; subprocesses must not overlap`);
    });
    if (!allKnown) return;

    // S6
    const owners = new Set(sp.nodes.map((id) => nodes.get(id)!.component ?? null));
    if (owners.size > 1) {
      fail(i, ".nodes", `members belong to different components (${[...owners].map((c) => c ?? "none").join(", ")}); a subprocess must have one owner`);
    } else components[i] = [...owners][0] ?? null;

    // S7
    const members = new Set(sp.nodes);
    const incoming = edges.filter((e) => members.has(e.to) && !members.has(e.from));
    const entryIds = [...new Set(incoming.map((e) => e.to))];
    if (entryIds.length === 0) {
      fail(i, ".nodes", "no transition from outside the subprocess enters it, so it can never run");
      return;
    }
    if (entryIds.length > 1) {
      const detail = entryIds.map((to) => `"${to}" (from ${incoming.filter((e) => e.to === to).map((e) => `"${e.from}"`).join(", ")})`).join(" and ");
      fail(i, ".nodes", `ambiguous entry: the flow enters at ${detail}; a subprocess must have a single entry node`);
      return;
    }
    const entry = entryIds[0]!;
    entries[i] = entry;

    // S8
    const reached = new Set([entry]);
    const queue = [entry];
    while (queue.length > 0) {
      const from = queue.shift()!;
      for (const e of edges) {
        if (e.from === from && members.has(e.to) && !reached.has(e.to)) {
          reached.add(e.to);
          queue.push(e.to);
        }
      }
    }
    const unreached = sp.nodes.filter((id) => !reached.has(id));
    if (unreached.length > 0) {
      fail(i, ".nodes", `not connected: ${unreached.map((id) => `"${id}"`).join(", ")} cannot be reached from the entry "${entry}" within the subprocess`);
    }

    // S9
    const exitTargets = new Set(edges.filter((e) => members.has(e.from) && !members.has(e.to)).map((e) => e.to));
    if (exitTargets.size === 0) fail(i, ".nodes", "no transition leaves the subprocess");

    // S10
    const labelled = new Set<string>();
    sp.exits.forEach((exit, j) => {
      const at = `.exits[${j}].to`;
      if (labelled.has(exit.to)) fail(i, at, `exit to "${exit.to}" is labelled more than once`);
      labelled.add(exit.to);
      if (!nodes.has(exit.to)) fail(i, at, `unknown node "${exit.to}"`);
      else if (members.has(exit.to)) fail(i, at, `"${exit.to}" is inside the subprocess, so it is not an exit`);
      else if (!exitTargets.has(exit.to)) fail(i, at, `no member transitions to "${exit.to}", so there is no such exit`);
    });
  });

  const subprocesses = declared.flatMap((sp, i): Subprocess[] =>
    invalid.has(i)
      ? []
      : [{ id: sp.id, label: sp.label, description: sp.description, nodes: sp.nodes, exits: sp.exits, entry: entries[i]!, component: components[i]! }],
  );
  return { subprocesses, problems };
}
