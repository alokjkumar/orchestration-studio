import {
  Background,
  BaseEdge,
  Controls,
  EdgeLabelRenderer,
  Handle,
  MarkerType,
  MiniMap,
  Position,
  ReactFlow,
  useReactFlow,
  type Edge,
  type EdgeProps,
  type Node,
  type NodeProps,
} from "@xyflow/react";
import { memo, useEffect, useMemo, useRef } from "react";
import type { ExecutionOverlay } from "../lib/execution";
import { subgraph, type ComponentInfo, type WorkflowGraph as Graph } from "../lib/graph";
import { layoutGraph, type Direction, type Point, type PositionedNode } from "../lib/layout";
import { NODE_TYPE_META, NODE_TYPES_IN_ORDER, componentColor } from "../lib/format";

export type ViewMode = "full" | "path";

type NodeStatus = "idle" | "executed" | "dimmed" | "outcome" | "error";

type WorkflowNodeData = {
  node: PositionedNode;
  status: NodeStatus;
  steps: number[];
  selected: boolean;
  direction: Direction;
};

type RoutedEdgeData = {
  points: Point[];
  labelPosition: Point | null;
  label: string | null;
  executed: boolean;
  dimmed: boolean;
};

type WorkflowFlowNode = Node<WorkflowNodeData, "workflow">;
type RoutedFlowEdge = Edge<RoutedEdgeData, "routed">;

interface Props {
  graph: Graph;
  overlay: ExecutionOverlay | null;
  direction: Direction;
  viewMode: ViewMode;
  selectedNodeId: string | null;
  onSelectNode: (id: string | null) => void;
  /** Changes whenever the graph should be re-fitted (system switch, layout change). */
  fitKey: string;
  stale: boolean;
}

export function WorkflowGraph({ graph, overlay, direction, viewMode, selectedNodeId, onSelectNode, fitKey, stale }: Props) {
  const { setViewport } = useReactFlow();
  const container = useRef<HTMLDivElement>(null);
  const showPathOnly = viewMode === "path" && overlay !== null && overlay.pathNodes.size > 0;

  const laidOut = useMemo(() => {
    const visible = showPathOnly ? subgraph(graph, overlay!.pathNodes, overlay!.executedEdges) : graph;
    return layoutGraph(visible, direction);
  }, [graph, overlay, direction, showPathOnly]);

  const nodes = useMemo<WorkflowFlowNode[]>(
    () =>
      laidOut.nodes.map((node) => {
        let status: NodeStatus = "idle";
        if (overlay && overlay.pathNodes.size > 0) {
          if (node.id === overlay.errorNodeId) status = "error";
          else if (node.id === overlay.outcomeNodeId) status = "outcome";
          else if (overlay.pathNodes.has(node.id)) status = "executed";
          else status = "dimmed";
        }
        return {
          id: node.id,
          type: "workflow",
          position: { x: node.x, y: node.y },
          width: node.width,
          height: node.height,
          draggable: false,
          connectable: false,
          selected: node.id === selectedNodeId,
          data: { node, status, steps: overlay?.stepsByNode.get(node.id) ?? [], selected: node.id === selectedNodeId, direction },
        };
      }),
    [laidOut, overlay, selectedNodeId, direction],
  );

  const edges = useMemo<RoutedFlowEdge[]>(
    () =>
      laidOut.edges.map((edge) => {
        const active = overlay !== null && overlay.pathNodes.size > 0;
        const executed = active && overlay!.executedEdges.has(edge.id);
        return {
          id: edge.id,
          type: "routed",
          source: edge.source,
          target: edge.target,
          selectable: false,
          markerEnd: { type: MarkerType.ArrowClosed, width: 16, height: 16, color: executed ? "var(--path)" : "var(--edge)" },
          data: { points: edge.points, labelPosition: edge.labelPosition, label: edge.label, executed, dimmed: active && !executed },
        };
      }),
    [laidOut, overlay],
  );

  // Initial view: readable on a shared screen rather than fitted and tiny. Start at
  // the trigger at a legible zoom (fitting the cross-axis when it already fits); the
  // toolbar's Fit buttons show the whole workflow or the executed path on demand.
  useEffect(() => {
    const el = container.current;
    const trigger = laidOut.nodes.find((n) => n.nodeType === "trigger") ?? laidOut.nodes[0];
    if (!el || !trigger) return;
    const { width, height } = el.getBoundingClientRect();
    const pad = 24;
    const crossFit = direction === "TB" ? (width - pad * 2) / Math.max(laidOut.width, 1) : (height - pad * 2) / Math.max(laidOut.height, 1);
    const zoom = Math.min(1, Math.max(READABLE_ZOOM, crossFit));
    const cx = trigger.x + trigger.width / 2;
    const cy = trigger.y + trigger.height / 2;
    void setViewport(
      direction === "TB" ? { x: width / 2 - cx * zoom, y: pad - trigger.y * zoom, zoom } : { x: pad - trigger.x * zoom, y: height / 2 - cy * zoom, zoom },
      { duration: 200 },
    );
    // Only when the system, layout direction or view changes, not on every edit.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fitKey, direction, showPathOnly, setViewport]);

  return (
    <div ref={container} className={`graph ${stale ? "graph--stale" : ""}`}>
      <ReactFlow<WorkflowFlowNode, RoutedFlowEdge>
        nodes={nodes}
        edges={edges}
        nodeTypes={NODE_TYPES}
        edgeTypes={EDGE_TYPES}
        onNodeClick={(_, node) => onSelectNode(node.id)}
        onPaneClick={() => onSelectNode(null)}
        forceColorMode="light"
        nodesDraggable={false}
        nodesConnectable={false}
        elementsSelectable
        minZoom={0.1}
        maxZoom={2}
        proOptions={{ hideAttribution: true }}
      >
        <Background gap={24} size={1} color="var(--grid)" />
        <Controls showInteractive={false} position="bottom-right" />
        <MiniMap pannable zoomable position="top-right" nodeColor={(n) => minimapColor((n.data as WorkflowNodeData).status)} />
      </ReactFlow>
    </div>
  );
}

function minimapColor(status: NodeStatus): string {
  switch (status) {
    case "executed":
    case "outcome":
      return "#2f6fdf";
    case "error":
      return "#c62828";
    case "dimmed":
      return "#d7dbe2";
    default:
      return "#9aa3b2";
  }
}

// ---------------------------------------------------------------------------
// Node renderer
// ---------------------------------------------------------------------------

const WorkflowNode = memo(function WorkflowNode({ data }: NodeProps<WorkflowFlowNode>) {
  const { node, status, steps, selected, direction } = data;
  const meta = NODE_TYPE_META[node.nodeType];
  const [targetPos, sourcePos] = direction === "LR" ? [Position.Left, Position.Right] : [Position.Top, Position.Bottom];
  return (
    <div
      className={`wf-node wf-node--${node.nodeType} is-${status} ${selected ? "is-selected" : ""} ${node.unreachable ? "is-unreachable" : ""}`}
      style={{ width: node.width, minHeight: node.height }}
      title={node.description}
    >
      <Handle type="target" position={targetPos} className="wf-handle" isConnectable={false} />
      <div className="wf-node__type">
        <span className="wf-node__glyph" aria-hidden>
          {meta.glyph}
        </span>
        {meta.label}
        {node.unreachable && <span className="wf-node__warn" title="Not reachable from the trigger">⚠ unreachable</span>}
        {steps.length > 0 && (
          <span className="wf-node__steps" title={`Executed at step ${steps.join(", ")}`}>
            {steps.length === 1 ? `step ${steps[0]}` : `steps ${steps.join(", ")}`}
          </span>
        )}
        {status === "error" && <span className="wf-node__error">error here</span>}
      </div>
      <div className="wf-node__label">{node.label}</div>
      {node.operation && node.target && (
        <div className="wf-node__detail">
          → <ComponentName component={node.target} /> · {node.operation.label}
        </div>
      )}
      {node.condition && <div className="wf-node__detail wf-node__mono">{node.condition}</div>}
      {node.computation && <div className="wf-node__detail wf-node__mono">{node.computation}</div>}
      {node.nodeType === "stateUpdate" && node.writes && <div className="wf-node__detail">sets {node.writes.join(", ")}</div>}
      {node.result && (
        <div className="wf-node__detail">
          result <strong>{node.result}</strong>
          {node.reason && <span className="wf-node__mono"> · reason {node.reason}</span>}
        </div>
      )}
      {node.component && (
        <div className="wf-node__owner">
          <span className="chip" style={{ ["--chip" as string]: componentColor(node.component.colorIndex) }}>
            {node.component.label}
          </span>
        </div>
      )}
      <Handle type="source" position={sourcePos} className="wf-handle" isConnectable={false} />
    </div>
  );
});

function ComponentName({ component }: { component: ComponentInfo }) {
  return (
    <span className="wf-node__target" style={{ ["--chip" as string]: componentColor(component.colorIndex) }}>
      {component.label}
    </span>
  );
}

// ---------------------------------------------------------------------------
// Edge renderer: draws dagre's routed points as a smooth B-spline
// ---------------------------------------------------------------------------

function RoutedEdge({ id, data, markerEnd }: EdgeProps<RoutedFlowEdge>) {
  if (!data) return null;
  const path = basisPath(data.points);
  const className = `wf-edge ${data.executed ? "wf-edge--executed" : ""} ${data.dimmed ? "wf-edge--dimmed" : ""}`;
  return (
    <>
      <BaseEdge id={id} path={path} markerEnd={markerEnd} className={className} />
      {data.label && data.labelPosition && (
        <EdgeLabelRenderer>
          <div
            className={`wf-edge-label wf-edge-label--${data.label} ${data.executed ? "wf-edge-label--executed" : ""} ${data.dimmed ? "wf-edge-label--dimmed" : ""}`}
            style={{ transform: `translate(-50%, -50%) translate(${data.labelPosition.x}px, ${data.labelPosition.y}px)` }}
          >
            {data.label}
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  );
}

/** Uniform cubic B-spline through dagre's control points (same curve as d3.curveBasis). */
export function basisPath(points: Point[]): string {
  if (points.length < 2) return "";
  const [first, second] = points as [Point, Point];
  if (points.length === 2) return `M${first.x},${first.y} L${second.x},${second.y}`;
  let [x0, y0, x1, y1] = [first.x, first.y, second.x, second.y];
  let d = `M${x0},${y0} L${(5 * x0 + x1) / 6},${(5 * y0 + y1) / 6}`;
  const segment = (x: number, y: number) =>
    ` C${(2 * x0 + x1) / 3},${(2 * y0 + y1) / 3} ${(x0 + 2 * x1) / 3},${(y0 + 2 * y1) / 3} ${(x0 + 4 * x1 + x) / 6},${(y0 + 4 * y1 + y) / 6}`;
  for (const { x, y } of points.slice(2)) {
    d += segment(x, y);
    [x0, y0, x1, y1] = [x1, y1, x, y];
  }
  d += segment(x1, y1) + ` L${x1},${y1}`;
  return d;
}

const NODE_TYPES = { workflow: WorkflowNode };
/** Lowest zoom used for the initial view; node labels stay legible when screen sharing. */
const READABLE_ZOOM = 0.8;
const EDGE_TYPES = { routed: RoutedEdge };

// ---------------------------------------------------------------------------
// Legend
// ---------------------------------------------------------------------------

export function Legend({ components }: { components: ComponentInfo[] }) {
  return (
    <div className="legend" aria-label="Legend">
      <div className="legend__group">
        {NODE_TYPES_IN_ORDER.map((type) => (
          <span key={type} className={`legend__type legend__type--${type}`}>
            <span aria-hidden>{NODE_TYPE_META[type].glyph}</span> {NODE_TYPE_META[type].label}
          </span>
        ))}
      </div>
      {components.length > 0 && (
        <div className="legend__group">
          {components.map((c) => (
            <span key={c.id} className="chip" style={{ ["--chip" as string]: componentColor(c.colorIndex) }}>
              {c.label}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
