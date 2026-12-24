/**
 * Builds a directed workflow graph from a validated system definition. Structure
 * only: no business logic. Transitions come from the engine (nodeTransitions); this
 * module only attaches each target to its branch name so the UI can label it.
 */
import { decisionForm, nodeExits } from "../../../engine/schema";
import type { Condition, Node, NodeType, Primitive, SystemDefinition, Via, ValidationWarning, ValueSource } from "../../../engine/types";

export type { Via };

export interface Branch {
  via: Via;
  /** For a match case or a rule: its position in the definition. */
  index?: number;
  to: string;
  /** The text shown on the edge: definition data only (a label, case values or a condition), never invented. */
  label: string | null;
}

export interface ComponentInfo {
  id: string;
  label: string;
  /** Index into the UI's fixed component palette, in definition order. */
  colorIndex: number;
}

export interface GraphNode {
  id: string;
  nodeType: NodeType;
  label: string;
  description?: string;
  /** Owning component. */
  component: ComponentInfo | null;
  /** Service nodes: the component called and the operation invoked. */
  target?: ComponentInfo;
  operation?: { id: string; label: string };
  /**
   * Service nodes with a retry policy, shown as a badge instead of a self-edge, e.g.
   * "↻ up to 3 attempts on timeout, unavailable". Status labels come from the contract.
   */
  retry?: { maxAttempts: number; on: string[]; text: string };
  /** Decision nodes: the condition in readable form (binary), or "match <ref>" (match). */
  condition?: string;
  /** Action nodes: e.g. "availableBalance = subtract(state.availableBalance, input.amount)". */
  computation?: string;
  /** State updates and actions: the state keys written. */
  writes?: string[];
  /** Wait nodes: the event awaited. */
  awaits?: { id: string; label: string };
  /** Outcome nodes. */
  result?: string;
  reason?: string;
  unreachable: boolean;
}

export interface GraphEdge {
  /** See edgeId(): unique even when several branches share a target. */
  id: string;
  source: string;
  target: string;
  via: Via;
  /** For a match case or a rule: its position in the definition. */
  index?: number;
  label: string | null;
}

export interface WorkflowGraph {
  nodes: GraphNode[];
  edges: GraphEdge[];
  components: ComponentInfo[];
}

/** `${source}:${via}:${target}`, with the case or rule index after the branch name (e.g. "case-1"). */
export function edgeId(source: string, via: Via, target: string, index?: number): string {
  return `${source}:${index === undefined ? via : `${via}-${index}`}:${target}`;
}

const BRANCH_LABELS: Partial<Record<Via, string>> = { onTrue: "true", onFalse: "false", otherwise: "otherwise" };

/**
 * The engine's transitions for a node (nodeExits), each with the text to show on its
 * edge. Targets, branch names and their order all come from the engine.
 */
export function nodeBranches(node: Node): Branch[] {
  return nodeExits(node).map((exit) => {
    let label: string | null = exit.label ?? BRANCH_LABELS[exit.via] ?? null;
    if (!exit.label && exit.via === "case") label = exit.missing ? "absent" : exit.values!.map(describeLiteral).join(" / ");
    if (!exit.label && exit.via === "rule") label = describeCondition(exit.condition!);
    return { via: exit.via, ...(exit.index !== undefined ? { index: exit.index } : {}), to: exit.to, label };
  });
}

export function buildGraph(system: SystemDefinition, warnings: ValidationWarning[] = []): WorkflowGraph {
  const components: ComponentInfo[] = system.components.map((c, i) => ({ id: c.id, label: c.label, colorIndex: i }));
  const byId = new Map(components.map((c) => [c.id, c]));
  const unreachable = new Set(warnings.filter((w) => w.code === "UNREACHABLE_NODE").map((w) => w.nodeId));
  const operations = new Map(system.operations.map((o) => [o.id, o]));

  const nodes = system.nodes.map((node): GraphNode => {
    const base: GraphNode = {
      id: node.id,
      nodeType: node.type,
      label: node.label,
      description: node.description,
      component: node.component ? (byId.get(node.component) ?? null) : null,
      unreachable: unreachable.has(node.id),
    };
    switch (node.type) {
      case "service": {
        const op = operations.get(node.operation);
        const retry = node.retry
          ? { maxAttempts: node.retry.maxAttempts, on: node.retry.on, text: `↻ up to ${node.retry.maxAttempts} attempts on ${node.retry.on.join(", ")}` }
          : undefined;
        return { ...base, target: byId.get(node.target), operation: { id: node.operation, label: op?.label ?? node.operation }, ...(retry ? { retry } : {}) };
      }
      case "decision":
        switch (decisionForm(node)) {
          case "binary":
            return { ...base, condition: describeCondition(node.condition!) };
          case "match":
            return { ...base, condition: `match ${node.match!.ref}` };
          case "rules":
            return base;
        }
      // eslint-disable-next-line no-fallthrough
      case "action":
        return {
          ...base,
          computation: `${node.assignTo} = ${node.action}(${node.args.map(describeValue).join(", ")})`,
          writes: [node.assignTo],
        };
      case "stateUpdate":
        return { ...base, writes: Object.keys(node.set) };
      case "wait": {
        const event = system.events.find((e) => e.id === node.event);
        return { ...base, awaits: { id: node.event, label: event?.label ?? node.event } };
      }
      case "outcome":
        return { ...base, result: node.result, reason: node.reason ? describeValue(node.reason) : undefined };
      default:
        return base;
    }
  });

  const edges = system.nodes.flatMap((node) =>
    nodeBranches(node).map(({ via, index, to, label }) => ({
      id: edgeId(node.id, via, to, index),
      source: node.id,
      target: to,
      via,
      ...(index !== undefined ? { index } : {}),
      label,
    })),
  );

  return { nodes, edges, components };
}

/** Keep only the given nodes and edges (used for the executed-path view). */
export function subgraph(graph: WorkflowGraph, nodeIds: ReadonlySet<string>, edgeIds: ReadonlySet<string>): WorkflowGraph {
  return {
    ...graph,
    nodes: graph.nodes.filter((n) => nodeIds.has(n.id)),
    edges: graph.edges.filter((e) => edgeIds.has(e.id) && nodeIds.has(e.source) && nodeIds.has(e.target)),
  };
}

const OPERATOR_SYMBOLS: Record<string, string> = {
  eq: "=",
  neq: "≠",
  gt: ">",
  gte: "≥",
  lt: "<",
  lte: "≤",
  in: "in",
  hasType: "is type",
};

/** A condition in readable form: "a ≥ b", "a = 1 and b < 2", "not (a = 1)". Nested combinations get parentheses. */
export function describeCondition(condition: Condition, nested = false): string {
  const wrap = (text: string) => (nested ? `(${text})` : text);
  if ("all" in condition) return wrap(condition.all.map((c) => describeCondition(c, true)).join(" and "));
  if ("any" in condition) return wrap(condition.any.map((c) => describeCondition(c, true)).join(" or "));
  if ("not" in condition) return `not ${describeCondition(condition.not, true)}`;
  return `${describeValue(condition.left)} ${OPERATOR_SYMBOLS[condition.op] ?? condition.op} ${describeValue(condition.right)}`;
}

function describeLiteral(value: Primitive): string {
  return typeof value === "string" ? value : JSON.stringify(value);
}

export function describeValue(source: ValueSource | { value: unknown }): string {
  if ("ref" in source) return source.ref;
  return JSON.stringify(source.value);
}

export function operatorSymbol(op: string): string {
  return OPERATOR_SYMBOLS[op] ?? op;
}
