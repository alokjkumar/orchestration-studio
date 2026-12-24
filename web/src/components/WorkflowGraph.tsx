import {
  Background,
  BaseEdge,
  ControlButton,
  Controls,
  EdgeLabelRenderer,
  getSmoothStepPath,
  Handle,
  MarkerType,
  MiniMap,
  Panel,
  Position,
  ReactFlow,
  useReactFlow,
  type Edge,
  type EdgeProps,
  type Node,
  type NodeProps,
  type Viewport,
} from "@xyflow/react";
import { Minus, Plus, Scan } from "lucide-react";
import { memo, useEffect, useMemo, useRef } from "react";
import {
  callExecuted,
  callsOf,
  isSubprocess,
  presentedSubgraph,
  presentOverlay,
  subprocessRun,
  type CallRef,
  type PresentedEdge,
  type PresentedGraph,
  type PresentedNode,
  type SubprocessNode,
  type SubprocessRun,
} from "../lib/collapse";
import { serviceNodesRunCount, type ExecutionOverlay, type Resumption } from "../lib/execution";
import type { ComponentInfo, WorkflowGraph as BaseGraph } from "../lib/graph";
import { orthogonalRoute, roundedPath, type EdgeStyle } from "../lib/edgeRouting";
import { layoutGraph, placeFrames, type Density, type Direction, type PlacedFrame, type Point, type PositionedNode } from "../lib/layout";
import { layoutSwimlanes, type CallStub, type Lane, type Side } from "../lib/swimlanes";
import type { LayoutKind } from "../lib/viewState";
import { NODE_TYPE_META, NODE_TYPES_IN_ORDER, componentColor } from "../lib/format";

type NodeStatus = "idle" | "executed" | "dimmed" | "outcome" | "error" | "waiting";

type WorkflowNodeData = {
  node: PositionedNode<PresentedNode>;
  status: NodeStatus;
  steps: number[];
  /** Wait nodes (or a subprocess containing them): suspensions that were resumed. */
  resumptions: Resumption[];
  selected: boolean;
  direction: Direction;
  density: Density;
  details: boolean;
  /** The outcome node the run reached (original id), so a merged terminal can show its reason. */
  reachedOutcome: string | null;
  /** Subprocess nodes: how the underlying nodes ran, with member labels for display. */
  run: (SubprocessRun & { labelOf: (id: string) => string }) | null;
  /**
   * Service calls this node made in the run: for a service node, its own executions
   * (node-level); for a collapsed subprocess, the executions of the member service nodes
   * that make each call. Never the operation's run-wide total.
   */
  calls: CallCount[];
  onToggle: (id: string) => void;
};
type FrameData = { frame: PlacedFrame; onToggle: (id: string) => void; status: "idle" | "executed" | "dimmed" };
type LaneData = { lane: Lane; direction: Direction };
type CallCount = { operationId: string; label: string; count: number };
type StubData = { stub: CallStub; executed: boolean; dimmed: boolean; steps: number[]; details: boolean; direction: Direction };

type RoutedEdgeData = {
  /** Dagre's routed points (flow layout), or anchors for a smooth-step route (swimlanes). */
  points: Point[];
  /** Draw `points` as horizontal and vertical runs (already routed) rather than a curve. */
  rectangular: boolean;
  anchors: { source: Point; target: Point; sourceSide: Side; targetSide: Side; } | null;
  labelPosition: Point | null;
  label: string | null;
  labelClass: string;
  title: string | null;
  executed: boolean;
  dimmed: boolean;
  call: boolean;
};

type WorkflowFlowNode = Node<WorkflowNodeData, "workflow">;
type FrameFlowNode = Node<FrameData, "frame">;
type LaneFlowNode = Node<LaneData, "lane">;
type StubFlowNode = Node<StubData, "stub">;
type AnyFlowNode = WorkflowFlowNode | FrameFlowNode | LaneFlowNode | StubFlowNode;
type RoutedFlowEdge = Edge<RoutedEdgeData, "routed">;

interface Props {
  /** The presented graph (subprocesses already collapsed as chosen). */
  graph: PresentedGraph;
  /** The original graph, to describe how a subprocess's members ran. */
  baseGraph: BaseGraph;
  /** Execution overlay over ORIGINAL node and edge ids. */
  overlay: ExecutionOverlay | null;
  direction: Direction;
  edgeStyle: EdgeStyle;
  layout: LayoutKind;
  pathOnly: boolean;
  presenter: boolean;
  details: boolean;
  selectedNodeId: string | null;
  onSelectNode: (id: string | null) => void;
  onToggleSubprocess: (id: string) => void;
  /** Changes whenever the graph should be re-fitted (system, mode, expand/collapse all). */
  fitKey: string;
  stale: boolean;
  /** Whether the minimap (Workspace only) is open; it can be minimised to a button. */
  minimap: boolean;
  onToggleMinimap: () => void;
  /**
   * Export rendering: no grid, controls or map, and a fixed viewport. Without `viewport`
   * the whole diagram is drawn at 100% with a margin. `onReady` reports the size to draw
   * at and how many nodes and edges to wait for.
   */
  capture?: { viewport?: Viewport; onReady: (info: CaptureInfo) => void };
}

export interface CaptureInfo {
  width: number;
  height: number;
  nodes: number;
  edges: number;
}

/** The margin around an exported full diagram. */
export const CAPTURE_MARGIN = 32;

export function WorkflowGraph(props: Props) {
  const { graph, baseGraph, overlay, direction, edgeStyle, layout, pathOnly, presenter, details, selectedNodeId, onSelectNode, onToggleSubprocess, fitKey, stale, minimap, onToggleMinimap, capture } = props;
  const { setViewport, getViewport, zoomIn, zoomOut, fitView } = useReactFlow();
  const container = useRef<HTMLDivElement>(null);
  const density: Density = presenter && !details ? "compact" : "full";

  const lifted = useMemo(() => (overlay ? presentOverlay(overlay, graph) : null), [overlay, graph]);
  const active = !!lifted && lifted.pathNodes.size > 0;
  const showPathOnly = pathOnly && active;

  const laidOut = useMemo(() => {
    const visible = showPathOnly ? presentedSubgraph(graph, lifted!.pathNodes, lifted!.executedEdges) : graph;
    if (layout === "swimlanes") {
      const lanes = layoutSwimlanes(visible, direction, {
        density,
        includeCall: showPathOnly ? (call: CallRef) => callExecuted(call, overlay) : undefined,
      });
      return {
        nodes: lanes.nodes,
        edges: lanes.edges.map((e) => ({ edge: e.edge, points: e.points, anchors: e.anchors, labelPosition: e.labelPosition })),
        lanes: lanes.lanes,
        stubs: lanes.stubs,
        callEdges: lanes.callEdges,
        frames: placeFrames(visible.frames, [...lanes.nodes, ...lanes.stubs]),
        width: lanes.width,
        height: lanes.height,
      };
    }
    const flow = layoutGraph(visible, direction, { density });
    return {
      nodes: flow.nodes,
      edges: flow.edges.map((e) => ({ edge: e as PresentedEdge, points: e.points, anchors: null, labelPosition: e.labelPosition })),
      lanes: [] as Lane[],
      stubs: [] as CallStub[],
      callEdges: [] as ReturnType<typeof layoutSwimlanes>["callEdges"],
      frames: placeFrames(visible.frames, flow.nodes),
      width: flow.width,
      height: flow.height,
    };
  }, [graph, lifted, overlay, direction, layout, density, showPathOnly]);

  // Keep the toggled subprocess where it was on screen when it expands or collapses.
  const anchor = useRef<{ ids: string[]; at: Point } | null>(null);
  const positions = useRef(new Map<string, Point>());
  const toggle = (id: string) => {
    const entry = graph.frames.find((f) => f.id === id)?.entry;
    const sp = graph.nodes.find((n) => n.id === id);
    const ids = [id, entry ?? (sp && isSubprocess(sp) ? sp.entry : id)];
    const at = ids.map((i) => positions.current.get(i)).find((p) => p);
    anchor.current = at ? { ids, at } : null;
    onToggleSubprocess(id);
  };
  useEffect(() => {
    const next = new Map(laidOut.nodes.map((n) => [n.id, { x: n.x, y: n.y }]));
    const a = anchor.current;
    anchor.current = null;
    positions.current = next;
    if (!a) return;
    const now = a.ids.map((i) => next.get(i)).find((p) => p);
    if (!now) return;
    const vp = getViewport();
    void setViewport({ x: vp.x - (now.x - a.at.x) * vp.zoom, y: vp.y - (now.y - a.at.y) * vp.zoom, zoom: vp.zoom }, { duration: 200 });
  }, [laidOut, getViewport, setViewport]);

  const nodes = useMemo<AnyFlowNode[]>(() => {
    const labelOf = (id: string) => baseGraph.nodes.find((n) => n.id === id)?.label ?? id;
    const out: AnyFlowNode[] = [];
    for (const lane of laidOut.lanes) {
      out.push({ id: `lane:${lane.id}`, type: "lane", position: { x: lane.x, y: lane.y }, width: lane.width, height: lane.height, zIndex: -2, selectable: false, draggable: false, connectable: false, focusable: false, data: { lane, direction } });
    }
    for (const frame of laidOut.frames) {
      const status = !active ? "idle" : frame.members.some((m) => lifted!.pathNodes.has(m)) ? "executed" : "dimmed";
      out.push({ id: `frame:${frame.id}`, type: "frame", position: { x: frame.rect.x, y: frame.rect.y }, width: frame.rect.width, height: frame.rect.height, zIndex: frame.style === "tag" ? 1 : -1, selectable: false, draggable: false, connectable: false, focusable: false, data: { frame, onToggle: toggle, status } });
    }
    for (const node of laidOut.nodes) {
      let status: NodeStatus = "idle";
      if (active) {
        if (node.id === lifted!.errorNodeId) status = "error";
        else if (node.id === lifted!.waitingNodeId) status = "waiting";
        else if (node.id === lifted!.outcomeNodeId) status = "outcome";
        else if (lifted!.pathNodes.has(node.id)) status = "executed";
        else status = "dimmed";
      }
      const run = isSubprocess(node) && overlay ? { ...subprocessRun(node.members, overlay, baseGraph), labelOf } : null;
      const calls: CallCount[] = callsOf(node).map((c) => ({ operationId: c.operationId, label: c.operationLabel, count: serviceNodesRunCount(overlay, c.serviceNodeIds) }));
      out.push({
        id: node.id,
        type: "workflow",
        position: { x: node.x, y: node.y },
        width: node.width,
        height: node.height,
        draggable: false,
        connectable: false,
        selected: node.id === selectedNodeId,
        data: {
          node,
          status,
          steps: lifted?.stepsByNode.get(node.id) ?? [],
          resumptions: lifted?.resumptions.get(node.id) ?? [],
          selected: node.id === selectedNodeId,
          direction,
          density,
          details,
          reachedOutcome: active ? (overlay?.outcomeNodeId ?? null) : null,
          run,
          calls,
          onToggle: toggle,
        },
      });
    }
    for (const stub of laidOut.stubs) {
      const executed = callExecuted(stub.call, overlay);
      const steps = stub.call.serviceNodeIds.flatMap((id) => overlay?.stepsByNode.get(id) ?? []).sort((a, b) => a - b);
      out.push({ id: stub.id, type: "stub", position: { x: stub.x, y: stub.y }, width: stub.width, height: stub.height, selectable: false, draggable: false, connectable: false, data: { stub, executed, dimmed: active && !executed, steps, details, direction } });
    }
    return out;
    // `toggle` closes over refs only; recreating nodes for it would be wasted work.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [laidOut, lifted, overlay, active, baseGraph, selectedNodeId, direction, density, details]);

  const edges = useMemo<RoutedFlowEdge[]>(() => {
    const boxes = new Map(laidOut.nodes.map((n) => [n.id, n]));
    const rectangular = edgeStyle === "rectangular";
    const out: RoutedFlowEdge[] = laidOut.edges.map(({ edge, points: waypoints, anchors, labelPosition }) => {
      const points = rectangular && !anchors ? orthogonalRoute(waypoints, direction, boxes.get(edge.source), boxes.get(edge.target)) : waypoints;
      const executed = active && lifted!.executedEdges.has(edge.id);
      // Presenter says yes/no for a binary branch. Into a merged outcome, the label is kept
      // short (the terminal lists the reasons); the reason is on hover.
      const yesNo = edge.labelKind === "branch" && presenter && (edge.via === "onTrue" || edge.via === "onFalse") ? (edge.via === "onTrue" ? "yes" : "no") : null;
      const reasons = edge.reasons?.join(" / ");
      const label = yesNo ?? edge.label;
      const labelClass = edge.labelKind === "exit" ? "exit" : edge.via === "onTrue" ? "true" : edge.via === "onFalse" ? "false" : "plain";
      const title = edge.kind === "exit" && !presenter ? exitTitle(edge, baseGraph) : reasons && label !== reasons ? `Reason: ${reasons}` : null;
      return {
        id: edge.id,
        type: "routed",
        source: edge.source,
        target: edge.target,
        selectable: false,
        markerEnd: { type: MarkerType.ArrowClosed, width: 16, height: 16, color: executed ? "var(--path)" : "var(--edge)" },
        data: { points, rectangular: rectangular && !anchors, anchors, labelPosition, label, labelClass, title, executed, dimmed: active && !executed, call: false },
      };
    });
    for (const call of laidOut.callEdges) {
      const executed = callExecuted(call.stub.call, overlay);
      out.push({
        id: call.id,
        type: "routed",
        source: call.source,
        target: call.target,
        selectable: false,
        markerEnd: { type: MarkerType.ArrowClosed, width: 14, height: 14, color: executed ? "var(--path)" : "var(--edge)" },
        data: { points: [], rectangular: false, anchors: { source: call.from, target: call.to, sourceSide: call.sourceSide, targetSide: call.targetSide }, labelPosition: null, label: null, labelClass: "plain", title: null, executed, dimmed: active && !executed, call: true },
      });
    }
    return out;
  }, [laidOut, lifted, overlay, active, presenter, baseGraph, edgeStyle, direction]);

  // Initial view: the whole diagram when it fits at a legible zoom, otherwise start at
  // the trigger at a legible zoom (fitting the cross-axis when it already fits).
  useEffect(() => {
    const el = container.current;
    const trigger = laidOut.nodes.find((n) => n.nodeType === "trigger") ?? laidOut.nodes[0];
    if (!el || !trigger || capture) return;
    const { width, height } = el.getBoundingClientRect();
    const pad = 24;
    const readable = presenter ? PRESENTER_READABLE_ZOOM : READABLE_ZOOM;
    const fitAll = Math.min((width - pad * 2) / Math.max(laidOut.width, 1), (height - pad * 2) / Math.max(laidOut.height, 1), 1.1);
    if (fitAll >= readable) {
      void setViewport({ x: (width - laidOut.width * fitAll) / 2, y: pad, zoom: fitAll }, { duration: 200 });
      return;
    }
    const crossFit = direction === "TB" ? (width - pad * 2) / Math.max(laidOut.width, 1) : (height - pad * 2) / Math.max(laidOut.height, 1);
    const zoom = Math.min(1, Math.max(readable, crossFit));
    const cx = trigger.x + trigger.width / 2;
    const cy = trigger.y + trigger.height / 2;
    // Swimlanes start at the lane headers so every lane is labelled on screen.
    const flowStart = layout === "swimlanes" ? 0 : direction === "TB" ? trigger.y : trigger.x;
    void setViewport(
      direction === "TB"
        ? { x: crossFit >= readable ? (width - laidOut.width * zoom) / 2 : width / 2 - cx * zoom, y: pad - flowStart * zoom, zoom }
        : { x: pad - flowStart * zoom, y: crossFit >= readable ? (height - laidOut.height * zoom) / 2 : height / 2 - cy * zoom, zoom },
      { duration: 200 },
    );
    // Only when the system, mode, layout or view changes, not on every edit.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fitKey, direction, showPathOnly, layout, density, setViewport]);

  // Export: a fixed viewport, then report what to wait for before capturing.
  const captureRef = useRef(capture);
  captureRef.current = capture;
  useEffect(() => {
    const c = captureRef.current;
    if (!c) return;
    const viewport = c.viewport ?? { x: CAPTURE_MARGIN, y: CAPTURE_MARGIN, zoom: 1 };
    void setViewport(viewport, { duration: 0 });
    const el = container.current?.getBoundingClientRect();
    c.onReady({
      width: c.viewport ? (el?.width ?? 0) : Math.ceil(laidOut.width + CAPTURE_MARGIN * 2),
      height: c.viewport ? (el?.height ?? 0) : Math.ceil(laidOut.height + CAPTURE_MARGIN * 2),
      nodes: nodes.length,
      edges: edges.length,
    });
  }, [laidOut, nodes.length, edges.length, setViewport]);

  return (
    <div ref={container} className={`graph ${stale && !capture ? "graph--stale" : ""} ${presenter ? "graph--presenter" : ""} ${capture ? "graph--capture" : ""}`}>
      <ReactFlow<AnyFlowNode, RoutedFlowEdge>
        nodes={nodes}
        edges={edges}
        nodeTypes={NODE_TYPES}
        edgeTypes={EDGE_TYPES}
        onNodeClick={(_, node) => node.type === "workflow" && onSelectNode(node.id)}
        onPaneClick={() => onSelectNode(null)}
        nodesDraggable={false}
        nodesConnectable={false}
        elementsSelectable
        minZoom={0.1}
        maxZoom={2}
        proOptions={{ hideAttribution: true }}
      >
        {!capture && <Background gap={24} size={1} color="var(--grid)" />}
        {/* Our own buttons, so they share the toolbar's icons and tooltips. */}
        {!capture && <Controls showInteractive={false} showZoom={false} showFitView={false} position="bottom-right">
          <ControlButton onClick={() => void zoomIn({ duration: 200 })} aria-label="Zoom in" data-tooltip="Zoom in">
            <Plus size={14} strokeWidth={2.25} aria-hidden />
          </ControlButton>
          <ControlButton onClick={() => void zoomOut({ duration: 200 })} aria-label="Zoom out" data-tooltip="Zoom out">
            <Minus size={14} strokeWidth={2.25} aria-hidden />
          </ControlButton>
          <ControlButton onClick={() => void fitView({ padding: "32px", duration: 300 })} aria-label="Fit view" data-tooltip="Fit the whole diagram in view">
            <Scan size={14} strokeWidth={2.25} aria-hidden />
          </ControlButton>
        </Controls>}
        {!presenter && minimap && !capture && (
          <MiniMap
            pannable
            zoomable
            position="top-right"
            nodeColor={(n) => (n.type === "workflow" ? minimapColor((n.data as WorkflowNodeData).status) : "transparent")}
          />
        )}
        {/* After the minimap, so it sits on top of the map's corner. */}
        {!presenter && !capture && (
          <Panel position="top-right" className="minimap-toggle-panel">
            <button
              className={`minimap-toggle ${minimap ? "" : "minimap-toggle--closed"}`}
              onClick={onToggleMinimap}
              aria-expanded={minimap}
              aria-label={minimap ? "Minimise map" : "Show map"}
              data-tooltip={minimap ? "Minimise map" : "Show map"}
            >
              {minimap ? "−" : "Map"}
            </button>
          </Panel>
        )}
      </ReactFlow>
    </div>
  );
}

function exitTitle(edge: PresentedEdge, base: BaseGraph): string {
  const labelOf = (id: string) => base.nodes.find((n) => n.id === id)?.label ?? id;
  const lines = edge.underlying.map((id) => {
    const e = base.edges.find((x) => x.id === id);
    return e ? `• ${labelOf(e.source)}${e.label ? ` (${e.label})` : ""} → ${labelOf(e.target)}` : `• ${id}`;
  });
  return `Leaves the subprocess via:\n${lines.join("\n")}`;
}

function minimapColor(status: NodeStatus): string {
  switch (status) {
    case "executed":
    case "outcome":
      return "var(--path)";
    case "error":
      return "var(--danger)";
    case "waiting":
      return "var(--waiting)";
    case "dimmed":
      return "var(--border)";
    default:
      return "var(--edge)";
  }
}

function formatSteps(steps: number[]): string {
  return steps.length === 1 ? `step ${steps[0]}` : `steps ${steps.join(", ")}`;
}

// ---------------------------------------------------------------------------
// Node renderers
// ---------------------------------------------------------------------------

const WorkflowNode = memo(function WorkflowNode({ data }: NodeProps<WorkflowFlowNode>) {
  const { node, status, steps, resumptions, selected, direction, density, details, reachedOutcome, run, calls, onToggle } = data;
  const merged = !isSubprocess(node) ? node.merged : undefined;
  const reached = merged?.find((m) => m.id === reachedOutcome);
  const [targetPos, sourcePos] = direction === "LR" ? [Position.Left, Position.Right] : [Position.Top, Position.Bottom];
  const compact = density === "compact";
  const sub = isSubprocess(node) ? node : null;
  const meta = sub ? { glyph: "▣", label: "Subprocess" } : NODE_TYPE_META[node.nodeType as keyof typeof NODE_TYPE_META];
  const showSteps = details && steps.length > 0;
  const typeClass = sub ? "subprocess" : node.nodeType;

  return (
    <div
      className={`wf-node wf-node--${typeClass} is-${status} ${selected ? "is-selected" : ""} ${node.unreachable ? "is-unreachable" : ""} ${compact ? "wf-node--compact" : ""}`}
      style={{ width: node.width, minHeight: node.height }}
      title={node.description}
    >
      <Handle type="target" position={targetPos} className="wf-handle" isConnectable={false} />
      <Handle type="source" position={sourcePos} className="wf-handle" isConnectable={false} />
      {compact ? (
        <div className="wf-node__row">
          {sub ? <ToggleButton sub={sub} onToggle={onToggle} /> : <span className="wf-node__glyph" aria-hidden>{meta.glyph}</span>}
          <div className="wf-node__label">{node.label}</div>
          <RepeatedCalls calls={calls} subprocess={!!sub} corner />
          {status === "error" && <span className="wf-node__error wf-node__error--corner">{sub ? "stopped here" : "error here"}</span>}
          {status === "waiting" && <span className="wf-node__waiting wf-node__error--corner">⏸ {sub ? "waiting inside" : "waiting"}</span>}
        </div>
      ) : null}
      {compact && reached && <div className="wf-node__merged wf-node__merged--reached">{reached.reason ?? reached.label}</div>}
      {compact ? null : (
      <>
      <div className="wf-node__type">
        {sub ? (
          <ToggleButton sub={sub} onToggle={onToggle} />
        ) : (
          <span className="wf-node__glyph" aria-hidden>
            {meta.glyph}
          </span>
        )}
        {meta.label}
        {node.unreachable && <span className="wf-node__warn" title="Not reachable from the trigger">⚠ unreachable</span>}
        {showSteps && status !== "error" && status !== "waiting" && (
          <span className="wf-node__steps" title={`Executed at ${formatSteps(steps)}`}>
            {formatSteps(steps)}
          </span>
        )}
        {status === "error" && <span className="wf-node__error">{sub ? "stopped here" : "error here"}</span>}
        {status === "waiting" && (
          <span className="wf-node__waiting" title={showSteps ? `Visited at ${formatSteps(steps)}` : undefined}>
            ⏸ {sub ? "waiting inside" : "waiting"}
          </span>
        )}
      </div>
      <div className="wf-node__label">
        {node.label}
        <RepeatedCalls calls={calls} subprocess={!!sub} />
      </div>
      {merged && (
        <ul className="wf-node__merged" aria-label="Outcomes grouped here">
          {merged.map((m) => (
            <li key={m.id} className={m.id === reachedOutcome ? "wf-node__merged--reached" : undefined} title={m.label}>
              {m.reason ?? m.label}
            </li>
          ))}
        </ul>
      )}
      {!isSubprocess(node) && !merged && <TechnicalDetail node={node} />}
      {details && resumptions.length > 0 && (
        <div className="wf-node__resumed" title="Suspended, then resumed when the event arrived. A resumption is not a second execution of the step.">
          {resumptions.map((r) => `⏸ ${r.suspendedAt} → ▶ ${r.resumedAt}`).join(" · ")}
        </div>
      )}
      {sub && (
        <>
          {sub.description && <div className="wf-node__detail">{sub.description}</div>}
          {!data.details ? null : sub.calls.map((c) => (
            <div key={c.operationId} className="wf-node__detail">
              → {c.target ? <ComponentName component={c.target} /> : "?"} · {c.operationLabel}
            </div>
          ))}
          {details && (run ? <RunSummary run={run} total={sub.members.length} /> : <div className="wf-node__run muted">{sub.members.length} steps inside</div>)}
        </>
      )}
      {node.component && (
        <div className="wf-node__owner">
          <span className="chip" style={{ ["--chip" as string]: componentColor(node.component.colorIndex) }}>
            {node.component.label}
          </span>
        </div>
      )}
      </>
      )}
    </div>
  );
});

/** "×3" on a service node called repeatedly; "Submit request ×3" on a subprocess. Shown in every mode: a retry is business-relevant. */
function RepeatedCalls({ calls, subprocess, corner = false }: { calls: CallCount[]; subprocess: boolean; corner?: boolean }) {
  const repeated = calls.filter((c) => c.count > 1);
  if (repeated.length === 0) return null;
  const badges = repeated.map((c) => (
    <span key={c.operationId} className="wf-calls" title={`${c.label}: called ${c.count} times by ${subprocess ? "the steps inside" : "this step"} in this run`}>
      {subprocess ? `${c.label} ` : ""}×{c.count}
    </span>
  ));
  // Compact nodes keep the label's full width: the badges sit above the node's corner.
  return corner ? <span className="wf-calls-corner">{badges}</span> : <>{badges}</>;
}

function ToggleButton({ sub, onToggle }: { sub: SubprocessNode; onToggle: (id: string) => void }) {
  return (
    <button
      className="wf-node__toggle"
      onClick={(e) => {
        e.stopPropagation();
        onToggle(sub.id);
      }}
      title={`Expand "${sub.label}" to show its ${sub.members.length} steps`}
      aria-label={`Expand ${sub.label}`}
    >
      ▸
    </button>
  );
}

function TechnicalDetail({ node }: { node: Exclude<PresentedNode, { nodeType: "subprocess" }> }) {
  return (
    <>
      {node.operation && node.target && (
        <div className="wf-node__detail">
          → <ComponentName component={node.target} /> · {node.operation.label}
        </div>
      )}
      {node.retry && (
        <div className="wf-node__detail wf-node__retry" title="Retry policy: the call is repeated immediately while the status is one of these, up to the limit for each visit of this step">
          {node.retry.text}
        </div>
      )}
      {node.awaits && <div className="wf-node__detail">waits for <strong>{node.awaits.label}</strong></div>}
      {node.condition && <div className="wf-node__detail wf-node__mono">{node.condition}</div>}
      {node.computation && <div className="wf-node__detail wf-node__mono">{node.computation}</div>}
      {node.nodeType === "stateUpdate" && node.writes && <div className="wf-node__detail">sets {node.writes.join(", ")}</div>}
      {node.result && (
        <div className="wf-node__detail">
          result <strong>{node.result}</strong>
          {node.reason && <span className="wf-node__mono"> · reason {node.reason}</span>}
        </div>
      )}
    </>
  );
}

function RunSummary({ run, total }: { run: SubprocessRun & { labelOf: (id: string) => string }; total: number }) {
  if (run.ran.length === 0) return <div className="wf-node__run muted">Not run · {total} steps inside</div>;
  return (
    <div className="wf-node__run">
      {run.ran.length} of {total} steps ran
      {run.waitingAt && <div>waiting at {run.labelOf(run.waitingAt)}</div>}
      {run.exitsTaken.map((x, i) => (
        <div key={i}>
          left via {run.labelOf(x.from)}
          {x.via !== "next" && x.label ? ` (${x.label})` : ""}
        </div>
      ))}
    </div>
  );
}

function ComponentName({ component }: { component: ComponentInfo }) {
  return (
    <span className="wf-node__target" style={{ ["--chip" as string]: componentColor(component.colorIndex) }}>
      {component.label}
    </span>
  );
}

function FrameNode({ data }: NodeProps<FrameFlowNode>) {
  const { frame, onToggle, status } = data;
  return (
    <div className={`wf-frame wf-frame--${frame.style} is-${status}`} title={frame.description}>
      <button className="wf-frame__header" onClick={() => onToggle(frame.id)} title={`Collapse into one step: "${frame.label}"`}>
        ▾ {frame.label}
      </button>
    </div>
  );
}

function LaneNode({ data }: NodeProps<LaneFlowNode>) {
  const { lane, direction } = data;
  const colour = lane.colorIndex === null ? "var(--muted)" : componentColor(lane.colorIndex);
  return (
    <div className={`wf-lane wf-lane--${direction} ${lane.empty ? "wf-lane--empty" : ""}`} style={{ ["--chip" as string]: colour }}>
      <div className="wf-lane__header" title={lane.empty ? `${lane.label}: no steps or calls in this view` : lane.label}>
        {lane.label}
      </div>
    </div>
  );
}

function StubNode({ data }: NodeProps<StubFlowNode>) {
  const { stub, executed, dimmed, steps, details, direction } = data;
  const [targetPos] = direction === "LR" ? [Position.Top] : [Position.Left];
  const colour = stub.call.target ? componentColor(stub.call.target.colorIndex) : "var(--muted)";
  return (
    <div
      className={`wf-stub ${executed ? "is-executed" : ""} ${dimmed ? "is-dimmed" : ""}`}
      style={{ ["--chip" as string]: colour }}
      title={`${stub.call.target?.label ?? "?"} · ${stub.call.operationLabel}: a mocked operation. Called from the connected step; the model does not describe processing inside ${stub.call.target?.label ?? "the target"}.`}
    >
      <Handle type="target" position={targetPos} className="wf-handle" isConnectable={false} />
      <span className="wf-stub__op">
        {stub.call.operationLabel}
        {steps.length > 1 && (
          <span className="wf-calls" title={`Called ${steps.length} times from the connected step in this run`}>
            ×{steps.length}
          </span>
        )}
      </span>
      {details && <span className="wf-stub__meta">operation{steps.length > 0 ? ` · ${formatSteps(steps)}` : ""}</span>}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Edge renderer
// ---------------------------------------------------------------------------

const SIDE: Record<Side, Position> = { top: Position.Top, bottom: Position.Bottom, left: Position.Left, right: Position.Right };

function RoutedEdge({ id, data, markerEnd }: EdgeProps<RoutedFlowEdge>) {
  if (!data) return null;
  let path: string;
  let labelPosition = data.labelPosition;
  if (data.anchors) {
    const [d, lx, ly] = getSmoothStepPath({
      sourceX: data.anchors.source.x,
      sourceY: data.anchors.source.y,
      sourcePosition: SIDE[data.anchors.sourceSide],
      targetX: data.anchors.target.x,
      targetY: data.anchors.target.y,
      targetPosition: SIDE[data.anchors.targetSide],
      borderRadius: 10,
      offset: 18,
    });
    path = d;
    labelPosition = { x: lx, y: ly };
  } else path = data.rectangular ? roundedPath(data.points) : basisPath(data.points);
  const className = `wf-edge ${data.executed ? "wf-edge--executed" : ""} ${data.dimmed ? "wf-edge--dimmed" : ""} ${data.call ? "wf-edge--call" : ""}`;
  return (
    <>
      <BaseEdge id={id} path={path} markerEnd={markerEnd} className={className} />
      {data.label && labelPosition && (
        <EdgeLabelRenderer>
          <div
            className={`wf-edge-label wf-edge-label--${data.labelClass} ${data.executed ? "wf-edge-label--executed" : ""} ${data.dimmed ? "wf-edge-label--dimmed" : ""}`}
            style={{ transform: `translate(-50%, -50%) translate(${labelPosition.x}px, ${labelPosition.y}px)`, pointerEvents: data.title ? "all" : "none" }}
            title={data.title ?? undefined}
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

const NODE_TYPES = { workflow: WorkflowNode, frame: FrameNode, lane: LaneNode, stub: StubNode };
/** Lowest zoom used for the initial view; node labels stay legible when screen sharing. */
const READABLE_ZOOM = 0.8;
/** Presenter labels are larger (18px), so a lower zoom stays legible on a shared screen. */
const PRESENTER_READABLE_ZOOM = 0.64;
const EDGE_TYPES = { routed: RoutedEdge };

// ---------------------------------------------------------------------------
// Legend
// ---------------------------------------------------------------------------

export function Legend({ components, presenter, swimlanes, hasSubprocesses }: { components: ComponentInfo[]; presenter: boolean; swimlanes: boolean; hasSubprocesses: boolean }) {
  if (presenter && swimlanes) return null;
  return (
    <div className="legend" aria-label="Legend">
      {!presenter && (
        <div className="legend__group">
          {NODE_TYPES_IN_ORDER.map((type) => (
            <span key={type} className={`legend__type legend__type--${type}`}>
              <span aria-hidden>{NODE_TYPE_META[type].glyph}</span> {NODE_TYPE_META[type].label}
            </span>
          ))}
          {hasSubprocesses && (
            <span className="legend__type legend__type--subprocess">
              <span aria-hidden>▣</span> Subprocess
            </span>
          )}
          {swimlanes && <span className="legend__type legend__type--stub">⇢ Operation called (mocked)</span>}
        </div>
      )}
      {!swimlanes && components.length > 0 && (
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
