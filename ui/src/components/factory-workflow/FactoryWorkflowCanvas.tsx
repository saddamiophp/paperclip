import { createContext, memo, useCallback, useContext, useEffect, useMemo, useState, type DragEvent } from "react";
import {
  applyNodeChanges,
  Background,
  BackgroundVariant,
  BaseEdge,
  Controls,
  EdgeLabelRenderer,
  getBezierPath,
  Handle,
  MarkerType,
  MiniMap,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  type Connection,
  type Edge,
  type EdgeChange,
  type EdgeProps,
  type Node,
  type NodeChange,
  type NodeProps,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { Bot, Check, Loader2, MessageSquare, PencilLine, Plus, Trash2, X } from "lucide-react";
import type { FactoryWorkflowDefinition, FactoryWorkflowNode } from "@paperclipai/shared";
import { cn } from "../../lib/utils";
import type { FactoryWorkflowNodeType } from "../../lib/workflow-editor";
import type { FactoryWorkflowNodeExecution } from "../../api/factory-workflows";
import { AgentStatusCapsule } from "../StatusBadge";
import { factoryAgentActivity } from "../FactoryWorkflowRunsPanel";
import { NODE_DRAG_MIME, NODE_ICON_COLORS, NODE_LIBRARY, NodeIcon, nodeHeading, nodeSubtitle } from "./node-meta";

const SNAP_GRID: [number, number] = [20, 20];
const ACTIVE_STATUSES = new Set(["running", "waiting_approval", "ready"]);

/** Where a step picked in the nodes panel goes. */
export type FactoryAddContext =
  | { kind: "free" }
  | { kind: "after"; nodeId: string; label?: "yes" | "no" }
  | { kind: "between"; edgeId: string };

type RunState = "idle" | "active" | "done" | "failed" | "skipped";

type StepData = {
  step: FactoryWorkflowNode;
  run: FactoryWorkflowNodeExecution | null;
  /** Name of the agent assigned in the step's settings, when known. */
  assignedAgentName: string | null;
  /** Output handles with no connection yet: they show an n8n-style "+". */
  openOutputs: Array<"default" | "yes" | "no">;
};
type StepNode = Node<StepData, "step">;

type FlowEdgeData = {
  label?: string;
  state: "idle" | "flowing" | "done" | "skipped";
  message: string | null;
};
type FlowEdge = Edge<FlowEdgeData, "flow">;

/** Canvas actions for node and edge controls, kept out of node data so cards stay memoized. */
interface CanvasActions {
  openNode: (nodeId: string) => void;
  removeNode: (nodeId: string) => void;
  removeEdge: (edgeId: string) => void;
  requestAdd: (context: FactoryAddContext) => void;
  hoverEdge: (edgeId: string | null) => void;
  hoveredEdgeId: string | null;
}
const CanvasActionsContext = createContext<CanvasActions | null>(null);
function useCanvasActions(): CanvasActions {
  const actions = useContext(CanvasActionsContext);
  if (!actions) throw new Error("Canvas actions are missing");
  return actions;
}

function runState(run: FactoryWorkflowNodeExecution | null): RunState {
  if (!run) return "idle";
  if (run.status === "succeeded") return "done";
  if (run.status === "failed") return "failed";
  if (run.status === "skipped") return "skipped";
  return ACTIVE_STATUSES.has(run.status) ? "active" : "idle";
}

function stepName(step: FactoryWorkflowNode, run: FactoryWorkflowNodeExecution | null, assigned: string | null): string {
  return run?.work?.agent?.name ?? assigned ?? nodeHeading(step);
}

function RunCorner({ state }: { state: RunState }) {
  if (state === "idle" || state === "skipped") return null;
  return (
    <span className="factory-node-corner" data-state={state} aria-hidden>
      {state === "done" ? <Check className="h-3 w-3" /> : state === "failed" ? <X className="h-3 w-3" /> : <Loader2 className="h-3 w-3 animate-spin" />}
    </span>
  );
}

/** Speech bubble over a working step: who is doing what right now. */
function WorkBubble({ step, run, assigned }: { step: FactoryWorkflowNode; run: FactoryWorkflowNodeExecution | null; assigned: string | null }) {
  if (!run || runState(run) !== "active") return null;
  let text: string;
  if (step.type === "agent_task") {
    const name = stepName(step, run, assigned);
    text = run.work?.run ? `${name} is working${run.work.issue.identifier ? ` on ${run.work.issue.identifier}` : ""}` : `${name} is picking this up`;
  } else if (run.status === "waiting_approval") {
    text = "Waiting for a human decision";
  } else if (run.status === "ready" && run.nextAttemptAt) {
    text = `Retrying at ${new Date(run.nextAttemptAt).toLocaleTimeString()}`;
  } else {
    text = "Running";
  }
  return (
    <div className="factory-node-bubble" role="status">
      <span className="factory-typing" aria-hidden><span /><span /><span /></span>
      <span className="truncate">{text}</span>
    </div>
  );
}

function OutputStubs({ step, openOutputs }: { step: FactoryWorkflowNode; openOutputs: StepData["openOutputs"] }) {
  const actions = useCanvasActions();
  return (
    <>
      {openOutputs.map((output) => (
        <div key={output} className="factory-node-add nodrag nopan" data-output={output}>
          <span className="factory-node-add-line" />
          {output !== "default" ? <span className="factory-node-add-label">{output}</span> : null}
          <button
            type="button"
            aria-label={`Add a step after ${nodeHeading(step)}${output === "default" ? "" : ` (${output})`}`}
            onClick={(event) => {
              event.stopPropagation();
              actions.requestAdd({ kind: "after", nodeId: step.id, label: output === "default" ? undefined : output });
            }}
          >
            <Plus className="h-3.5 w-3.5" />
          </button>
        </div>
      ))}
    </>
  );
}

const StepCard = memo(function StepCard({ data, selected }: NodeProps<StepNode>) {
  const { step, run, assignedAgentName, openOutputs } = data;
  const actions = useCanvasActions();
  const state = runState(run);
  const isAgent = step.type === "agent_task";
  const activity = isAgent && run?.work ? factoryAgentActivity(run) : null;
  return (
    <div className="factory-node" data-shape={isAgent ? "agent" : "tile"} data-run-state={state} data-selected={selected || undefined}>
      <div className="factory-node-toolbar nodrag nopan">
        <button type="button" aria-label="Open step" onClick={(event) => { event.stopPropagation(); actions.openNode(step.id); }}><PencilLine className="h-3.5 w-3.5" /></button>
        <button type="button" aria-label="Delete step" onClick={(event) => { event.stopPropagation(); actions.removeNode(step.id); }}><Trash2 className="h-3.5 w-3.5" /></button>
      </div>
      <WorkBubble step={step} run={run} assigned={assignedAgentName} />
      <div className="factory-node-frame">
        <div className="factory-node-body">
          {isAgent ? (
            <div className="flex h-full items-center gap-3 px-3">
              <span className={cn("factory-node-avatar", NODE_ICON_COLORS.agent_task)}>
                <Bot className="h-5 w-5" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-semibold">{stepName(step, run, assignedAgentName)}</span>
                <span className="block truncate text-xs capitalize text-muted-foreground">{nodeHeading(step)}</span>
                <span className="mt-1 flex items-center gap-1.5 text-(length:--text-micro) text-muted-foreground">
                  <AgentStatusCapsule status={activity?.status ?? "idle"} />
                  <span className="truncate">{activity?.label ?? (state === "done" ? "Handed off" : assignedAgentName ? "Ready" : "Any agent with this role")}</span>
                </span>
              </span>
            </div>
          ) : (
            <span className={cn("flex h-full items-center justify-center", NODE_ICON_COLORS[step.type])}>
              <NodeIcon type={step.type} className="h-8 w-8" />
            </span>
          )}
        </div>
        <RunCorner state={state} />
        {step.type !== "trigger" ? <Handle type="target" position={Position.Left} className="factory-handle" /> : null}
        {step.type === "condition" ? (
          <>
            <Handle id="yes" type="source" position={Position.Right} className="factory-handle factory-handle-yes" />
            <Handle id="no" type="source" position={Position.Right} className="factory-handle factory-handle-no" />
          </>
        ) : step.type !== "end" ? (
          <Handle type="source" position={Position.Right} className="factory-handle" />
        ) : null}
        <OutputStubs step={step} openOutputs={openOutputs} />
      </div>
      {!isAgent ? (
        <div className="factory-node-caption">
          <span className="block truncate text-xs font-semibold capitalize">{nodeHeading(step)}</span>
          <span className="block truncate text-(length:--text-micro) text-muted-foreground">{nodeSubtitle(step)}</span>
        </div>
      ) : null}
    </div>
  );
});

const FlowEdgeView = memo(function FlowEdgeView({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  markerEnd,
  data,
  selected,
}: EdgeProps<FlowEdge>) {
  const actions = useCanvasActions();
  const [path, labelX, labelY] = getBezierPath({ sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition });
  const state = data?.state ?? "idle";
  const showActions = selected || actions.hoveredEdgeId === id;
  return (
    <>
      <BaseEdge id={id} path={path} markerEnd={markerEnd} interactionWidth={28} />
      {state === "flowing" ? (
        <g className="factory-packets" aria-hidden>
          {[0, 1, 2].map((index) => (
            <circle key={index} r={4.5} className="factory-packet">
              <animateMotion dur="1.8s" begin={`${index * 0.6}s`} repeatCount="indefinite" path={path} />
            </circle>
          ))}
        </g>
      ) : null}
      <EdgeLabelRenderer>
        <div
          className="factory-edge-label nodrag nopan"
          data-state={state}
          style={{ transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)` }}
          onMouseEnter={() => actions.hoverEdge(id)}
          onMouseLeave={() => actions.hoverEdge(null)}
        >
          {state === "flowing" && data?.message ? (
            <span className="factory-edge-message"><MessageSquare className="h-3 w-3 shrink-0" /><span className="truncate">{data.message}</span></span>
          ) : state === "done" ? (
            <span className="factory-edge-pill" data-tone="done"><Check className="h-3 w-3" />{data?.label ?? "handed off"}</span>
          ) : data?.label ? (
            <span className="factory-edge-pill">{data.label}</span>
          ) : null}
          {showActions ? (
            <span className="factory-edge-actions">
              <button type="button" aria-label="Insert a step on this connection" onClick={() => actions.requestAdd({ kind: "between", edgeId: id })}><Plus className="h-3 w-3" /></button>
              <button type="button" aria-label="Delete connection" onClick={() => actions.removeEdge(id)}><Trash2 className="h-3 w-3" /></button>
            </span>
          ) : null}
        </div>
      </EdgeLabelRenderer>
    </>
  );
});

const NODE_TYPES = { step: StepCard };
const EDGE_TYPES = { flow: FlowEdgeView };

/** One-line message for work moving along a connection. */
function handoffMessage(source: FactoryWorkflowNode, target: FactoryWorkflowNode, names: (step: FactoryWorkflowNode) => string): string {
  const from = names(source);
  switch (target.type) {
    case "agent_task": return `${from} → ${names(target)}: handing off`;
    case "approval": return `${from} → asking for approval`;
    case "end": return `${from} → finishing the run`;
    case "join": return `${from} → waiting at join`;
    default: return `${from} → ${nodeHeading(target)}`;
  }
}

export interface FactoryWorkflowCanvasProps {
  workflow: FactoryWorkflowDefinition;
  runNodes: Record<string, FactoryWorkflowNodeExecution> | null;
  /** Agent id → name, to show who a step is assigned to. */
  agentNames: Record<string, string>;
  selectedNodeId: string | null;
  /** Bump to animate the viewport to fit every step (after auto-layout or load). */
  fitViewSignal: number;
  onSelectNode: (nodeId: string | null) => void;
  onOpenNode: (nodeId: string) => void;
  onMoveNode: (nodeId: string, position: { x: number; y: number }) => void;
  onConnect: (source: string, target: string, label?: "yes" | "no") => void;
  onRemoveNodes: (nodeIds: string[]) => void;
  onRemoveEdges: (edgeIds: string[]) => void;
  onDropNode: (type: FactoryWorkflowNodeType, position: { x: number; y: number }) => void;
  onRequestAdd: (context: FactoryAddContext) => void;
}

function CanvasInner({
  workflow,
  runNodes,
  agentNames,
  selectedNodeId,
  fitViewSignal,
  onSelectNode,
  onOpenNode,
  onMoveNode,
  onConnect,
  onRemoveNodes,
  onRemoveEdges,
  onDropNode,
  onRequestAdd,
}: FactoryWorkflowCanvasProps) {
  const flow = useReactFlow();
  const [nodes, setNodes] = useState<StepNode[]>([]);
  const [selectedEdgeIds, setSelectedEdgeIds] = useState<ReadonlySet<string>>(new Set());
  const [hoveredEdgeId, setHoveredEdgeId] = useState<string | null>(null);

  // React Flow owns measured sizes and in-progress drags; the workflow
  // definition owns positions and content. A node mid-drag keeps its live
  // position so a run refresh never makes it jump.
  useEffect(() => {
    setNodes((previous) => {
      const byId = new Map(previous.map((node) => [node.id, node]));
      return workflow.nodes.map((step) => {
        const prior = byId.get(step.id);
        const outgoing = workflow.edges.filter((edge) => edge.source === step.id);
        const openOutputs: StepData["openOutputs"] = step.type === "end"
          ? []
          : step.type === "condition"
            ? (["yes", "no"] as const).filter((label) => !outgoing.some((edge) => edge.label === label))
            : outgoing.length === 0 ? ["default"] : [];
        return {
          ...prior,
          id: step.id,
          type: "step" as const,
          position: prior?.dragging ? prior.position : step.position,
          selected: step.id === selectedNodeId,
          data: {
            step,
            run: runNodes?.[step.id] ?? null,
            assignedAgentName: step.type === "agent_task" && step.config.agentId ? agentNames[step.config.agentId] ?? null : null,
            openOutputs,
          },
        };
      });
    });
  }, [workflow.nodes, workflow.edges, runNodes, selectedNodeId, agentNames]);

  useEffect(() => {
    if (fitViewSignal === 0) return;
    const frame = requestAnimationFrame(() => {
      void flow.fitView({ padding: 0.25, duration: 500 });
    });
    return () => cancelAnimationFrame(frame);
  }, [fitViewSignal, flow]);

  const edges = useMemo<FlowEdge[]>(() => {
    const byId = new Map(workflow.nodes.map((node) => [node.id, node]));
    const names = (step: FactoryWorkflowNode) => {
      const assigned = step.type === "agent_task" && step.config.agentId ? agentNames[step.config.agentId] ?? null : null;
      return stepName(step, runNodes?.[step.id] ?? null, assigned);
    };
    return workflow.edges.map((edge) => {
      const source = runNodes?.[edge.source];
      const target = runNodes?.[edge.target];
      const sourceStep = byId.get(edge.source);
      const targetStep = byId.get(edge.target);
      const taken = source?.status === "succeeded"
        && (sourceStep?.type !== "condition" || edge.label === (source.output?.result === true ? "yes" : "no"));
      const flowing = taken && target != null && ACTIVE_STATUSES.has(target.status);
      const skipped = target?.status === "skipped" || (source?.status === "succeeded" && !taken);
      const state: FlowEdgeData["state"] = flowing ? "flowing" : taken ? "done" : skipped ? "skipped" : "idle";
      return {
        id: edge.id,
        type: "flow" as const,
        source: edge.source,
        target: edge.target,
        sourceHandle: sourceStep?.type === "condition" ? edge.label ?? null : null,
        selected: selectedEdgeIds.has(edge.id),
        className: cn("factory-edge", `factory-edge-${state}`),
        markerEnd: { type: MarkerType.ArrowClosed, width: 16, height: 16 },
        data: {
          label: edge.label,
          state,
          message: flowing && sourceStep && targetStep ? handoffMessage(sourceStep, targetStep, names) : null,
        },
      };
    });
  }, [workflow.edges, workflow.nodes, runNodes, selectedEdgeIds, agentNames]);

  const handleNodesChange = useCallback((changes: NodeChange<StepNode>[]) => {
    setNodes((current) => applyNodeChanges(changes, current));
    for (const change of changes) {
      // Commit a move when the drag ends, not on every pointer event.
      if (change.type === "position" && change.position && change.dragging === false) {
        onMoveNode(change.id, change.position);
      }
      if (change.type === "select" && change.selected) onSelectNode(change.id);
    }
  }, [onMoveNode, onSelectNode]);

  const handleEdgesChange = useCallback((changes: EdgeChange<FlowEdge>[]) => {
    const selections = changes.filter((change) => change.type === "select");
    if (selections.length > 0) {
      setSelectedEdgeIds((current) => {
        const next = new Set(current);
        for (const change of selections) {
          if (change.selected) next.add(change.id);
          else next.delete(change.id);
        }
        return next;
      });
    }
    const removed = changes.filter((change) => change.type === "remove").map((change) => change.id);
    if (removed.length > 0) onRemoveEdges(removed);
  }, [onRemoveEdges]);

  const handleConnect = useCallback((connection: Connection) => {
    const label = connection.sourceHandle === "yes" || connection.sourceHandle === "no" ? connection.sourceHandle : undefined;
    onConnect(connection.source, connection.target, label);
  }, [onConnect]);

  const isValidConnection = useCallback((connection: Connection | Edge) => {
    if (connection.source === connection.target) return false;
    return !workflow.edges.some((edge) => edge.source === connection.source && edge.target === connection.target);
  }, [workflow.edges]);

  function handleDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    const type = event.dataTransfer.getData(NODE_DRAG_MIME) as FactoryWorkflowNodeType;
    if (!NODE_LIBRARY.some((item) => item.type === type)) return;
    const position = flow.screenToFlowPosition({ x: event.clientX, y: event.clientY });
    onDropNode(type, { x: position.x - 44, y: position.y - 44 });
  }

  const actions = useMemo<CanvasActions>(() => ({
    openNode: onOpenNode,
    removeNode: (nodeId) => onRemoveNodes([nodeId]),
    removeEdge: (edgeId) => onRemoveEdges([edgeId]),
    requestAdd: onRequestAdd,
    hoverEdge: setHoveredEdgeId,
    hoveredEdgeId,
  }), [onOpenNode, onRemoveNodes, onRemoveEdges, onRequestAdd, hoveredEdgeId]);

  return (
    <CanvasActionsContext.Provider value={actions}>
      <ReactFlow<StepNode, FlowEdge>
        className="factory-flow"
        nodes={nodes}
        edges={edges}
        nodeTypes={NODE_TYPES}
        edgeTypes={EDGE_TYPES}
        onNodesChange={handleNodesChange}
        onEdgesChange={handleEdgesChange}
        onConnect={handleConnect}
        isValidConnection={isValidConnection}
        onNodesDelete={(deleted) => onRemoveNodes(deleted.map((node) => node.id))}
        onNodeDoubleClick={(_, node) => onOpenNode(node.id)}
        onEdgeMouseEnter={(_, edge) => setHoveredEdgeId(edge.id)}
        onEdgeMouseLeave={() => setHoveredEdgeId(null)}
        onPaneClick={() => onSelectNode(null)}
        onDragOver={(event) => { event.preventDefault(); event.dataTransfer.dropEffect = "copy"; }}
        onDrop={handleDrop}
        snapToGrid
        snapGrid={SNAP_GRID}
        fitView
        fitViewOptions={{ padding: 0.25 }}
        minZoom={0.25}
        maxZoom={1.75}
        connectionLineStyle={{ strokeWidth: 2 }}
        deleteKeyCode={["Backspace", "Delete"]}
        proOptions={{ hideAttribution: true }}
      >
        <Background variant={BackgroundVariant.Dots} gap={20} size={1.4} />
        <Controls showInteractive={false} position="bottom-left" />
        <MiniMap pannable zoomable position="bottom-right" className="factory-minimap" nodeBorderRadius={12} />
      </ReactFlow>
    </CanvasActionsContext.Provider>
  );
}

/** n8n-style node-graph editor for Factory workflows, with live run overlays. */
export function FactoryWorkflowCanvas(props: FactoryWorkflowCanvasProps) {
  return (
    <ReactFlowProvider>
      <CanvasInner {...props} />
    </ReactFlowProvider>
  );
}
