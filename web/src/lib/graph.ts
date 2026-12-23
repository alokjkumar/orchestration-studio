/**
 * Builds a directed workflow graph from a validated system definition. Structure
 * only: no business logic. Transitions come from the engine (nodeTransitions); this
 * module only attaches each target to its branch name so the UI can label it.
 */
import { nodeTransitions } from "../../../engine/schema";
import type { Node, NodeType, SystemDefinition, Transition, ValidationWarning, ValueSource } from "../../../engine/types";

export type Via = Transition["via"];

export interface Branch {
  via: Via;
  to: string;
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
  /** Decision nodes: the condition in readable form. */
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
  /** `${source}:${via}:${target}`; unique even when both branches share a target. */
  id: string;
  source: string;
  target: string;
  via: Via;
  label: string | null;
}

export interface WorkflowGraph {
  nodes: GraphNode[];
  edges: GraphEdge[];
  components: ComponentInfo[];
}

export function edgeId(source: string, via: Via, target: string): string {
  return `${source}:${via}:${target}`;
}

const BRANCH_NAMES: Record<Exclude<NodeType, "outcome">, Via[]> = {
  trigger: ["next"],
  service: ["next"],
  action: ["next"],
  stateUpdate: ["next"],
  wait: ["next"],
  decision: ["onTrue", "onFalse"],
};

/**
 * The engine's transitions for a node, each paired with its branch name. Targets
 * and their order come from the engine's nodeTransitions(); tests assert the two
 * stay in step for every node type.
 */
export function nodeBranches(node: Node): Branch[] {
  const targets = nodeTransitions(node);
  if (node.type === "outcome") return [];
  const names = BRANCH_NAMES[node.type];
  return targets.map((to, i) => ({ via: names[i]!, to }));
}

export const BRANCH_LABELS: Record<Via, string | null> = { next: null, onTrue: "true", onFalse: "false" };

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
        return { ...base, target: byId.get(node.target), operation: { id: node.operation, label: op?.label ?? node.operation } };
      }
      case "decision":
        return { ...base, condition: describeCondition(node.condition) };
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
    nodeBranches(node).map(({ via, to }) => ({
      id: edgeId(node.id, via, to),
      source: node.id,
      target: to,
      via,
      label: BRANCH_LABELS[via],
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

export function describeCondition(condition: { left: ValueSource; op: string; right: ValueSource | { value: unknown } }): string {
  return `${describeValue(condition.left)} ${OPERATOR_SYMBOLS[condition.op] ?? condition.op} ${describeValue(condition.right)}`;
}

export function describeValue(source: ValueSource | { value: unknown }): string {
  if ("ref" in source) return source.ref;
  return JSON.stringify(source.value);
}

export function operatorSymbol(op: string): string {
  return OPERATOR_SYMBOLS[op] ?? op;
}
