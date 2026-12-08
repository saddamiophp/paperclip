import { useEffect, useMemo, useRef, useState, type DragEvent, type PointerEvent } from "react";
import {
  FACTORY_AGENT_ROLES,
  FACTORY_APPROVER_ROLES,
  type FactoryWorkflowDefinition,
  type FactoryWorkflowNode,
} from "@paperclipai/shared";
import {
  ArrowDownToLine,
  Check,
  CircleDot,
  GitBranch,
  GitMerge,
  Hand,
  MousePointer2,
  Play,
  Plus,
  Save,
  ShieldCheck,
  Sparkles,
  Trash2,
  Workflow,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { useCompany } from "../context/CompanyContext";
import { factoryWorkflowsApi } from "../api/factory-workflows";
import { useBreadcrumbs } from "../context/BreadcrumbContext";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  connectFactoryWorkflowNodes,
  createFactoryWorkflowNode,
  createStarterFactoryWorkflow,
  moveFactoryWorkflowNode,
  removeFactoryWorkflowNode,
  validateFactoryWorkflow,
  type FactoryWorkflowNodeType,
} from "../lib/workflow-editor";

const NODE_LIBRARY: Array<{ type: FactoryWorkflowNodeType; label: string; description: string }> = [
  { type: "trigger", label: "Trigger", description: "Start a workflow" },
  { type: "agent_task", label: "Agent task", description: "Delegate work to an agent" },
  { type: "approval", label: "Human approval", description: "Wait for a decision" },
  { type: "condition", label: "Condition", description: "Branch on a result" },
  { type: "parallel", label: "Parallel", description: "Run branches together" },
  { type: "join", label: "Join", description: "Wait for branches" },
  { type: "end", label: "End", description: "Finish with an outcome" },
];

const NODE_COLORS: Record<FactoryWorkflowNodeType, string> = {
  trigger: "border-sky-500/50 bg-sky-500/10",
  agent_task: "border-violet-500/50 bg-violet-500/10",
  approval: "border-amber-500/50 bg-amber-500/10",
  condition: "border-cyan-500/50 bg-cyan-500/10",
  parallel: "border-indigo-500/50 bg-indigo-500/10",
  join: "border-indigo-500/50 bg-indigo-500/10",
  end: "border-emerald-500/50 bg-emerald-500/10",
};

const NODE_TITLES: Record<FactoryWorkflowNodeType, string> = {
  trigger: "Trigger",
  agent_task: "Agent task",
  approval: "Human approval",
  condition: "Condition",
  parallel: "Parallel",
  join: "Join",
  end: "End",
};

const NODE_WIDTH = 244;
const NODE_HEIGHT = 124;
const STAGE_WIDTH = 4_000;
const STAGE_HEIGHT = 2_400;

type Interaction =
  | { kind: "node"; nodeId: string; startX: number; startY: number; originX: number; originY: number }
  | { kind: "pan"; startX: number; startY: number; originX: number; originY: number };

function nodeSubtitle(node: FactoryWorkflowNode): string {
  switch (node.type) {
    case "trigger": return node.config.triggerType.replaceAll("_", " ");
    case "agent_task": return node.config.role.replaceAll("_", " ");
    case "approval": return node.config.approverRole.replaceAll("_", " ");
    case "condition": return node.config.field;
    case "parallel": return "Fan out branches";
    case "join": return `Wait for ${node.config.joinPolicy} branches`;
    case "end": return node.config.outcome;
  }
}

function newId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

function parseConditionValue(input: string): string | number | boolean | null {
  if (input.trim() === "") return null;
  try {
    const parsed: unknown = JSON.parse(input);
    if (parsed === null || typeof parsed === "string" || typeof parsed === "number" || typeof parsed === "boolean") {
      return parsed;
    }
  } catch {
    // Plain text is a valid string comparison value.
  }
  return input;
}

function makeWorkflowId(): string {
  return globalThis.crypto?.randomUUID?.() ?? "6b89f55e-f57e-44d6-a7dd-7dfc29b3e1a1";
}

export function WorkflowDesigner() {
  const { selectedCompanyId } = useCompany();
  const { setBreadcrumbs } = useBreadcrumbs();
  const [workflow, setWorkflow] = useState<FactoryWorkflowDefinition>(() => createStarterFactoryWorkflow(makeWorkflowId()));
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>("requirements");
  const [pendingSourceId, setPendingSourceId] = useState<string | null>(null);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 24, y: 24 });
  const [notice, setNotice] = useState("Changes are unsaved until you save this draft.");
  const [savedWorkflowId, setSavedWorkflowId] = useState<string | null>(null);
  const [isLoadingWorkflow, setIsLoadingWorkflow] = useState(false);
  const [isSavingWorkflow, setIsSavingWorkflow] = useState(false);
  const [showJson, setShowJson] = useState(false);
  const interactionRef = useRef<Interaction | null>(null);

  useEffect(() => {
    setBreadcrumbs([{ label: "Workflow Designer" }]);
  }, [setBreadcrumbs]);

  useEffect(() => {
    let cancelled = false;
    setSavedWorkflowId(null);
    setIsLoadingWorkflow(Boolean(selectedCompanyId));
    if (!selectedCompanyId) {
      return;
    }
    async function loadWorkflow() {
      try {
        const saved = await factoryWorkflowsApi.list(selectedCompanyId);
        if (cancelled) return;
        if (saved.length === 0) {
          setWorkflow(createStarterFactoryWorkflow(makeWorkflowId()));
          setSavedWorkflowId(null);
          setSelectedNodeId("requirements");
          setNotice("Loaded a new starter workflow. Save it to persist it on the server.");
          return;
        }
        const latest = await factoryWorkflowsApi.get(selectedCompanyId, saved[0]!.id);
        if (cancelled) return;
        setWorkflow(latest.definition);
        setSavedWorkflowId(latest.id);
        setSelectedNodeId(latest.definition.nodes[0]?.id ?? null);
        setNotice(`Loaded server workflow version ${latest.version}.`);
      } catch {
        if (!cancelled) setNotice("Unable to load workflows from the server. Check your access and try again.");
      } finally {
        if (!cancelled) setIsLoadingWorkflow(false);
      }
    }
    void loadWorkflow();
    return () => { cancelled = true; };
  }, [selectedCompanyId]);

  const selectedNode = workflow.nodes.find((node) => node.id === selectedNodeId) ?? null;
  const validationErrors = useMemo(() => validateFactoryWorkflow(workflow), [workflow]);
  const isValid = validationErrors.length === 0;

  function addNode(type: FactoryWorkflowNodeType, position?: { x: number; y: number }) {
    const node = createFactoryWorkflowNode(type, newId(type), position ?? {
      x: 220 + (workflow.nodes.length % 4) * 270,
      y: 120 + Math.floor(workflow.nodes.length / 4) * 190,
    });
    setWorkflow((current) => ({ ...current, nodes: [...current.nodes, node] }));
    setSelectedNodeId(node.id);
    setPendingSourceId(null);
    setNotice(`${NODE_TITLES[type]} added. Connect it to the workflow.`);
  }

  function removeNode(nodeId: string) {
    setWorkflow((current) => ({
      ...current,
      ...removeFactoryWorkflowNode(current.nodes, current.edges, nodeId),
    }));
    setSelectedNodeId(null);
    setPendingSourceId(null);
  }

  function connectNodes(sourceId: string, targetId: string) {
    const source = workflow.nodes.find((node) => node.id === sourceId);
    const outgoing = workflow.edges.filter((edge) => edge.source === sourceId);
    let label: string | undefined;
    if (source?.type === "condition") {
      if (outgoing.length >= 2) {
        setNotice("A condition can have only two outgoing branches: yes and no.");
        setPendingSourceId(null);
        return;
      }
      label = outgoing.some((edge) => edge.label === "yes") ? "no" : "yes";
    }
    const next = connectFactoryWorkflowNodes(workflow.edges, sourceId, targetId, newId("edge"), label);
    if (!next) {
      setNotice("That connection already exists or is not allowed.");
    } else {
      setWorkflow((current) => ({ ...current, edges: next }));
      setNotice("Connection added.");
    }
    setPendingSourceId(null);
  }

  function updateSelectedNode(update: (node: FactoryWorkflowNode) => FactoryWorkflowNode) {
    if (!selectedNodeId) return;
    setWorkflow((current) => ({
      ...current,
      nodes: current.nodes.map((node) => node.id === selectedNodeId ? update(node) : node),
    }));
  }

  async function saveDraft() {
    if (isLoadingWorkflow || isSavingWorkflow) return;
    if (!selectedCompanyId) {
      setNotice("Select an organization before saving this workflow.");
      return;
    }
    if (!isValid) {
      setNotice("Fix the validation issues before saving this draft.");
      return;
    }
    const definition = {
      schemaVersion: workflow.schemaVersion,
      name: workflow.name,
      description: workflow.description,
      nodes: workflow.nodes,
      edges: workflow.edges,
    };
    setIsSavingWorkflow(true);
    try {
      const saved = savedWorkflowId
        ? await factoryWorkflowsApi.update(selectedCompanyId, savedWorkflowId, {
            expectedVersion: workflow.version,
            definition,
          })
        : await factoryWorkflowsApi.create(selectedCompanyId, definition);
      setWorkflow(saved.definition);
      setSavedWorkflowId(saved.id);
      setNotice(`Saved to the server as version ${saved.version}.`);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Unable to save this workflow to the server.");
    } finally {
      setIsSavingWorkflow(false);
    }
  }

  function exportJson() {
    const blob = new Blob([JSON.stringify(workflow, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `${workflow.name.toLowerCase().replace(/[^a-z0-9]+/g, "-") || "workflow"}.json`;
    anchor.click();
    URL.revokeObjectURL(url);
  }

  function onPaletteDragStart(event: DragEvent<HTMLButtonElement>, type: FactoryWorkflowNodeType) {
    event.dataTransfer.setData("application/x-paperclip-factory-node", type);
    event.dataTransfer.effectAllowed = "copy";
  }

  function onCanvasDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    const type = event.dataTransfer.getData("application/x-paperclip-factory-node") as FactoryWorkflowNodeType;
    if (!NODE_LIBRARY.some((item) => item.type === type)) return;
    const rect = event.currentTarget.getBoundingClientRect();
    addNode(type, {
      x: (event.clientX - rect.left - pan.x) / zoom,
      y: (event.clientY - rect.top - pan.y) / zoom,
    });
  }

  function beginNodeDrag(event: PointerEvent<HTMLDivElement>, node: FactoryWorkflowNode) {
    if ((event.target as HTMLElement).closest("button")) return;
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    interactionRef.current = {
      kind: "node",
      nodeId: node.id,
      startX: event.clientX,
      startY: event.clientY,
      originX: node.position.x,
      originY: node.position.y,
    };
  }

  function beginPan(event: PointerEvent<HTMLDivElement>) {
    if ((event.target as HTMLElement).closest("[data-node-card]")) return;
    interactionRef.current = {
      kind: "pan",
      startX: event.clientX,
      startY: event.clientY,
      originX: pan.x,
      originY: pan.y,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function movePointer(event: PointerEvent<HTMLDivElement>) {
    const interaction = interactionRef.current;
    if (!interaction) return;
    const dx = event.clientX - interaction.startX;
    const dy = event.clientY - interaction.startY;
    if (interaction.kind === "node") {
      setWorkflow((current) => ({
        ...current,
        nodes: moveFactoryWorkflowNode(current.nodes, interaction.nodeId, {
          x: Math.max(0, interaction.originX + dx / zoom),
          y: Math.max(0, interaction.originY + dy / zoom),
        }),
      }));
    } else {
      setPan({ x: interaction.originX + dx, y: interaction.originY + dy });
    }
  }

  function endPointer() {
    interactionRef.current = null;
  }

  function renderNodeEditor(node: FactoryWorkflowNode) {
    const fieldClass = "w-full rounded-md border border-input bg-background px-2.5 py-2 text-sm text-foreground";
    switch (node.type) {
      case "trigger":
        return (
          <label className="block space-y-1.5 text-xs text-muted-foreground">
            Trigger type
            <select className={fieldClass} value={node.config.triggerType} onChange={(event) => updateSelectedNode((current) => current.type === "trigger" ? { ...current, config: { triggerType: event.target.value as typeof current.config.triggerType } } : current)}>
              <option value="manual">Manual</option>
              <option value="project_created">Project created</option>
              <option value="webhook">Webhook</option>
            </select>
          </label>
        );
      case "agent_task":
        return (
          <>
            <label className="block space-y-1.5 text-xs text-muted-foreground">
              Agent role
              <select className={fieldClass} value={node.config.role} onChange={(event) => updateSelectedNode((current) => current.type === "agent_task" ? { ...current, config: { ...current.config, role: event.target.value as typeof current.config.role } } : current)}>
                {FACTORY_AGENT_ROLES.map((role) => <option key={role} value={role}>{role.replaceAll("_", " ")}</option>)}
              </select>
            </label>
            <label className="block space-y-1.5 text-xs text-muted-foreground">
              Instructions
              <textarea className={fieldClass + " min-h-28 resize-y"} value={node.config.instructions} onChange={(event) => updateSelectedNode((current) => current.type === "agent_task" ? { ...current, config: { ...current.config, instructions: event.target.value } } : current)} />
            </label>
            <div className="grid grid-cols-2 gap-2">
              <label className="block space-y-1.5 text-xs text-muted-foreground">
                Max attempts
                <input className={fieldClass} type="number" min={1} max={5} value={node.config.retry.maxAttempts} onChange={(event) => updateSelectedNode((current) => current.type === "agent_task" ? { ...current, config: { ...current.config, retry: { ...current.config.retry, maxAttempts: Number(event.target.value) } } } : current)} />
              </label>
              <label className="block space-y-1.5 text-xs text-muted-foreground">
                Backoff (ms)
                <input className={fieldClass} type="number" min={0} max={300000} value={node.config.retry.initialBackoffMs} onChange={(event) => updateSelectedNode((current) => current.type === "agent_task" ? { ...current, config: { ...current.config, retry: { ...current.config.retry, initialBackoffMs: Number(event.target.value) } } } : current)} />
              </label>
            </div>
          </>
        );
      case "approval":
        return (
          <>
            <label className="block space-y-1.5 text-xs text-muted-foreground">
              Approver role
              <select className={fieldClass} value={node.config.approverRole} onChange={(event) => updateSelectedNode((current) => current.type === "approval" ? { ...current, config: { ...current.config, approverRole: event.target.value as typeof current.config.approverRole } } : current)}>
                {FACTORY_APPROVER_ROLES.map((role) => <option key={role} value={role}>{role.replaceAll("_", " ")}</option>)}
              </select>
            </label>
            <label className="block space-y-1.5 text-xs text-muted-foreground">
              Instructions
              <textarea className={fieldClass + " min-h-24 resize-y"} value={node.config.instructions} onChange={(event) => updateSelectedNode((current) => current.type === "approval" ? { ...current, config: { ...current.config, instructions: event.target.value } } : current)} />
            </label>
          </>
        );
      case "condition":
        return (
          <>
            <label className="block space-y-1.5 text-xs text-muted-foreground">
              Result field
              <input className={fieldClass} value={node.config.field} onChange={(event) => updateSelectedNode((current) => current.type === "condition" ? { ...current, config: { ...current.config, field: event.target.value } } : current)} />
            </label>
            <label className="block space-y-1.5 text-xs text-muted-foreground">
              Operator
              <select className={fieldClass} value={node.config.operator} onChange={(event) => updateSelectedNode((current) => current.type === "condition" ? { ...current, config: { ...current.config, operator: event.target.value as typeof current.config.operator } } : current)}>
                {["equals", "not_equals", "contains", "greater_than", "less_than", "is_empty", "is_not_empty"].map((operator) => <option key={operator} value={operator}>{operator.replaceAll("_", " ")}</option>)}
              </select>
            </label>
            <label className="block space-y-1.5 text-xs text-muted-foreground">
              Compare value
              <input className={fieldClass} value={node.config.value == null ? "" : String(node.config.value)} onChange={(event) => updateSelectedNode((current) => current.type === "condition" ? { ...current, config: { ...current.config, value: parseConditionValue(event.target.value) } } : current)} />
            </label>
          </>
        );
      case "parallel":
        return <p className="text-xs leading-5 text-muted-foreground">Connect this node to two or more branches. The branches start together.</p>;
      case "join":
        return (
          <label className="block space-y-1.5 text-xs text-muted-foreground">
            Join policy
            <select className={fieldClass} value={node.config.joinPolicy} onChange={(event) => updateSelectedNode((current) => current.type === "join" ? { ...current, config: { joinPolicy: event.target.value as typeof current.config.joinPolicy } } : current)}>
              <option value="all">Wait for all branches</option>
              <option value="any">Continue when any branch completes</option>
            </select>
          </label>
        );
      case "end":
        return (
          <label className="block space-y-1.5 text-xs text-muted-foreground">
            Outcome
            <select className={fieldClass} value={node.config.outcome} onChange={(event) => updateSelectedNode((current) => current.type === "end" ? { ...current, config: { outcome: event.target.value as typeof current.config.outcome } } : current)}>
              <option value="completed">Completed</option>
              <option value="rejected">Rejected</option>
              <option value="failed">Failed</option>
            </select>
          </label>
        );
    }
  }

  return (
    <div className="flex h-full min-h-0 flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <Workflow className="h-5 w-5 text-primary" />
            <h1 className="text-lg font-semibold">Workflow Designer</h1>
            <Badge variant="outline" className={isValid ? "border-emerald-500/40 text-emerald-600" : "border-amber-500/40 text-amber-600"}>{isValid ? "Valid graph" : `${validationErrors.length} issues`}</Badge>
          </div>
          <p className="mt-1 text-sm text-muted-foreground">Build an agent workflow visually. Drag nodes, connect steps and configure approvals.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="outline" onClick={() => setShowJson((value) => !value)}><MousePointer2 className="mr-1.5 h-3.5 w-3.5" />{showJson ? "Hide JSON" : "View JSON"}</Button>
          <Button size="sm" variant="outline" onClick={exportJson}><ArrowDownToLine className="mr-1.5 h-3.5 w-3.5" />Export</Button>
          <Button size="sm" onClick={saveDraft} disabled={!isValid || isLoadingWorkflow || isSavingWorkflow}><Save className="mr-1.5 h-3.5 w-3.5" />{isLoadingWorkflow ? "Loading…" : isSavingWorkflow ? "Saving…" : "Save draft"}</Button>
        </div>
      </div>

      <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-card">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-3 py-2.5">
          <input
            aria-label="Workflow name"
            className="min-w-48 flex-1 bg-transparent text-sm font-medium outline-none"
            value={workflow.name}
            onChange={(event) => setWorkflow((current) => ({ ...current, name: event.target.value }))}
          />
          <div className="flex items-center gap-1.5">
            <span className="mr-2 text-xs text-muted-foreground">{workflow.nodes.length} nodes · {workflow.edges.length} connections</span>
            <Button size="icon-sm" variant="ghost" aria-label="Zoom out" onClick={() => setZoom((value) => Math.max(0.45, value - 0.1))}><ZoomOut className="h-4 w-4" /></Button>
            <span className="w-12 text-center text-xs tabular-nums text-muted-foreground">{Math.round(zoom * 100)}%</span>
            <Button size="icon-sm" variant="ghost" aria-label="Zoom in" onClick={() => setZoom((value) => Math.min(1.6, value + 0.1))}><ZoomIn className="h-4 w-4" /></Button>
            <Button size="icon-sm" variant="ghost" aria-label="Reset zoom" onClick={() => { setZoom(1); setPan({ x: 24, y: 24 }); }}><Hand className="h-4 w-4" /></Button>
          </div>
        </div>

        <div className="grid min-h-0 flex-1 grid-cols-1 xl:grid-cols-[190px_minmax(0,1fr)_270px]">
          <aside className="border-b border-border p-3 xl:border-b-0 xl:border-r">
            <p className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Node library</p>
            <div className="grid grid-cols-2 gap-2 xl:grid-cols-1">
              {NODE_LIBRARY.map((item) => (
                <button
                  key={item.type}
                  type="button"
                  draggable
                  onDragStart={(event) => onPaletteDragStart(event, item.type)}
                  onClick={() => addNode(item.type)}
                  className="flex min-w-0 items-center gap-2 rounded-lg border border-border bg-background px-2.5 py-2 text-left transition-colors hover:border-primary/50 hover:bg-accent"
                >
                  <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-md border ${NODE_COLORS[item.type]}`}>
                    {item.type === "approval" ? <ShieldCheck className="h-3.5 w-3.5" /> : item.type === "condition" ? <GitBranch className="h-3.5 w-3.5" /> : item.type === "parallel" || item.type === "join" ? <GitMerge className="h-3.5 w-3.5" /> : item.type === "end" ? <Check className="h-3.5 w-3.5" /> : item.type === "trigger" ? <Play className="h-3.5 w-3.5" /> : <Sparkles className="h-3.5 w-3.5" />}
                  </span>
                  <span className="min-w-0">
                    <span className="block truncate text-xs font-medium">{item.label}</span>
                    <span className="hidden truncate text-[10px] text-muted-foreground xl:block">{item.description}</span>
                  </span>
                  <Plus className="ml-auto hidden h-3 w-3 shrink-0 text-muted-foreground xl:block" />
                </button>
              ))}
            </div>
            <p className="mt-3 hidden text-[10px] leading-4 text-muted-foreground xl:block">Drag a node onto the canvas or click to add it.</p>
          </aside>

          <div
            className="relative min-h-[520px] overflow-hidden bg-[radial-gradient(var(--border)_0.8px,transparent_0.8px)] [background-size:20px_20px] xl:min-h-[620px]"
            onPointerDown={beginPan}
            onPointerMove={movePointer}
            onPointerUp={endPointer}
            onPointerCancel={endPointer}
            onDragOver={(event) => event.preventDefault()}
            onDrop={onCanvasDrop}
          >
            <div
              className="absolute left-0 top-0"
              style={{ width: STAGE_WIDTH, height: STAGE_HEIGHT, transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`, transformOrigin: "0 0" }}
            >
              <svg aria-hidden="true" className="pointer-events-none absolute left-0 top-0 overflow-visible" width={STAGE_WIDTH} height={STAGE_HEIGHT}>
                <defs>
                  <marker id="factory-workflow-arrow" markerWidth="8" markerHeight="8" refX="6" refY="3" orient="auto">
                    <path d="M0,0 L0,6 L7,3 z" className="fill-muted-foreground" />
                  </marker>
                </defs>
                {workflow.edges.map((edge) => {
                  const source = workflow.nodes.find((node) => node.id === edge.source);
                  const target = workflow.nodes.find((node) => node.id === edge.target);
                  if (!source || !target) return null;
                  const x1 = source.position.x + NODE_WIDTH;
                  const y1 = source.position.y + NODE_HEIGHT / 2;
                  const x2 = target.position.x;
                  const y2 = target.position.y + NODE_HEIGHT / 2;
                  const curve = Math.max(56, Math.abs(x2 - x1) * 0.45);
                  return (
                    <g key={edge.id}>
                      <path d={`M ${x1} ${y1} C ${x1 + curve} ${y1}, ${x2 - curve} ${y2}, ${x2} ${y2}`} fill="none" stroke="currentColor" strokeOpacity="0.42" strokeWidth="2" markerEnd="url(#factory-workflow-arrow)" />
                      {edge.label ? <text x={(x1 + x2) / 2} y={(y1 + y2) / 2 - 9} textAnchor="middle" className="fill-muted-foreground" fontSize="12">{edge.label}</text> : null}
                    </g>
                  );
                })}
              </svg>
              {workflow.nodes.map((node) => (
                <div
                  key={node.id}
                  data-node-card
                  role="group"
                  tabIndex={0}
                  aria-label={`${NODE_TITLES[node.type]} node ${node.id}`}
                  onClick={() => setSelectedNodeId(node.id)}
                  onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") setSelectedNodeId(node.id); }}
                  onPointerDown={(event) => beginNodeDrag(event, node)}
                  className={`absolute flex flex-col rounded-xl border bg-card shadow-sm transition-shadow ${NODE_COLORS[node.type]} ${selectedNodeId === node.id ? "ring-2 ring-primary ring-offset-2 ring-offset-background shadow-lg" : "hover:shadow-md"}`}
                  style={{ left: node.position.x, top: node.position.y, width: NODE_WIDTH, minHeight: NODE_HEIGHT, touchAction: "none" }}
                >
                  <button type="button" aria-label={`Connect from ${node.id}`} title="Select, then choose a target input" onClick={(event) => { event.stopPropagation(); setSelectedNodeId(node.id); setPendingSourceId(node.id); setNotice("Choose an input handle on another node to connect."); }} className="absolute -right-2.5 top-1/2 z-10 h-5 w-5 -translate-y-1/2 rounded-full border-2 border-primary bg-background shadow-sm" />
                  <button type="button" aria-label={`Connect to ${node.id}`} title="Connect to this node" onClick={(event) => { event.stopPropagation(); if (pendingSourceId) connectNodes(pendingSourceId, node.id); else setSelectedNodeId(node.id); }} className="absolute -left-2.5 top-1/2 z-10 h-5 w-5 -translate-y-1/2 rounded-full border-2 border-muted-foreground bg-background shadow-sm" />
                  <div className="flex items-center justify-between gap-2 border-b border-border/70 px-3 py-2">
                    <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">{NODE_TITLES[node.type]}</span>
                    <span className="text-[10px] text-muted-foreground">{node.id}</span>
                  </div>
                  <div className="flex flex-1 items-center gap-2 px-3 py-2.5">
                    <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-border bg-background/70">
                      {node.type === "approval" ? <ShieldCheck className="h-4 w-4" /> : node.type === "condition" ? <GitBranch className="h-4 w-4" /> : node.type === "parallel" || node.type === "join" ? <GitMerge className="h-4 w-4" /> : node.type === "end" ? <Check className="h-4 w-4" /> : node.type === "trigger" ? <Play className="h-4 w-4" /> : <Sparkles className="h-4 w-4" />}
                    </span>
                    <span className="min-w-0">
                      <span className="block truncate text-sm font-medium">{node.type === "agent_task" ? node.config.role.replaceAll("_", " ") : NODE_TITLES[node.type]}</span>
                      <span className="block truncate text-[11px] capitalize text-muted-foreground">{nodeSubtitle(node)}</span>
                    </span>
                  </div>
                </div>
              ))}
            </div>
            {pendingSourceId ? (
              <div className="absolute bottom-3 left-3 right-3 flex items-center justify-between gap-2 rounded-lg border border-primary/30 bg-background/95 px-3 py-2 text-xs shadow">
                <span>Connecting from <strong>{pendingSourceId}</strong> — choose a target handle.</span>
                <Button size="xs" variant="ghost" onClick={() => setPendingSourceId(null)}>Cancel</Button>
              </div>
            ) : (
              <div className="absolute bottom-3 left-3 rounded-md border border-border bg-background/90 px-2.5 py-1.5 text-[10px] text-muted-foreground">Drag canvas to pan · Drag nodes to move · Use handles to connect</div>
            )}
          </div>

          <aside className="flex min-h-0 flex-col border-t border-border xl:border-l xl:border-t-0">
            <div className="border-b border-border px-3 py-3">
              <p className="text-xs font-semibold">Configuration</p>
              <p className="mt-1 text-[11px] text-muted-foreground">{selectedNode ? `Editing ${NODE_TITLES[selectedNode.type].toLowerCase()}` : "Select a node to edit its settings."}</p>
            </div>
            {selectedNode ? (
              <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium">{selectedNode.id}</span>
                  <Button size="icon-sm" variant="ghost" aria-label="Delete selected node" onClick={() => removeNode(selectedNode.id)}><Trash2 className="h-3.5 w-3.5 text-destructive" /></Button>
                </div>
                {renderNodeEditor(selectedNode)}
                <div className="border-t border-border pt-3">
                  <p className="mb-2 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">Connections</p>
                  {workflow.edges.filter((edge) => edge.source === selectedNode.id || edge.target === selectedNode.id).length === 0 ? (
                    <p className="text-xs text-muted-foreground">No connections yet.</p>
                  ) : workflow.edges.filter((edge) => edge.source === selectedNode.id || edge.target === selectedNode.id).map((edge) => (
                    <div key={edge.id} className="mb-1 flex items-center justify-between gap-2 rounded-md bg-muted/40 px-2 py-1.5 text-[10px]">
                      <span className="truncate">{edge.source} → {edge.target}{edge.label ? ` (${edge.label})` : ""}</span>
                      <button type="button" aria-label={`Remove connection ${edge.id}`} onClick={() => setWorkflow((current) => ({ ...current, edges: current.edges.filter((item) => item.id !== edge.id) }))} className="text-muted-foreground hover:text-destructive"><Trash2 className="h-3 w-3" /></button>
                    </div>
                  ))}
                </div>
              </div>
            ) : (
              <div className="p-3 text-xs text-muted-foreground">Choose a node on the canvas to configure it.</div>
            )}
          </aside>
        </div>
      </div>

      <div className="flex flex-wrap items-start justify-between gap-3 text-xs">
        <div className="min-w-0 flex-1">
          <p className="text-muted-foreground" role="status">{notice}</p>
          {validationErrors.length > 0 ? (
            <ul className="mt-2 space-y-1 text-destructive">
              {validationErrors.slice(0, 5).map((error, index) => <li key={index}>• {error}</li>)}
              {validationErrors.length > 5 ? <li>And {validationErrors.length - 5} more issues.</li> : null}
            </ul>
          ) : <p className="mt-1 flex items-center gap-1 text-emerald-600"><CircleDot className="h-3 w-3" /> Graph passes structural validation.</p>}
        </div>
        <div className="flex items-center gap-2 text-muted-foreground">
          <span>v{workflow.version}</span>
          <span>·</span>
          <span>Local editor prototype</span>
        </div>
      </div>

      {showJson ? (
        <pre className="max-h-80 overflow-auto rounded-lg border border-border bg-muted/30 p-3 text-[11px] leading-5">{JSON.stringify(workflow, null, 2)}</pre>
      ) : null}
    </div>
  );
}
