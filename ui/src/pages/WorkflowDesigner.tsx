import { useCallback, useEffect, useMemo, useState } from "react";
import {
  FACTORY_AGENT_ROLES,
  FACTORY_APPROVER_ROLES,
  type FactoryWorkflowDefinition,
  type FactoryWorkflowNode,
} from "@paperclipai/shared";
import {
  ArrowDownToLine,
  CircleDot,
  LayoutGrid,
  MousePointer2,
  Play,
  Plus,
  Save,
  Square,
  Workflow,
} from "lucide-react";
import { useCompany } from "../context/CompanyContext";
import { factoryWorkflowsApi, type FactoryWorkflowNodeExecution } from "../api/factory-workflows";
import { agentsApi } from "../api/agents";
import { useBreadcrumbs } from "../context/BreadcrumbContext";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { StatusBadge } from "../components/StatusBadge";
import { FactoryWorkflowRunsPanel } from "../components/FactoryWorkflowRunsPanel";
import { FactoryWorkflowCanvas, type FactoryAddContext } from "../components/factory-workflow/FactoryWorkflowCanvas";
import { FactoryNodesPanel, FactoryStepDetailsPanel } from "../components/factory-workflow/FactoryWorkflowPanels";
import { NODE_TITLES } from "../components/factory-workflow/node-meta";
import { previewRunNodes, startPreview, stepPreview, type PreviewStatuses } from "../lib/workflow-preview";
import {
  connectFactoryWorkflowNodes,
  createFactoryWorkflowNode,
  createStarterFactoryWorkflow,
  factoryWorkflowNodesOverlap,
  layoutFactoryWorkflow,
  moveFactoryWorkflowNode,
  removeFactoryWorkflowNode,
  validateFactoryWorkflow,
  type FactoryWorkflowNodeType,
} from "../lib/workflow-editor";

// Widest card footprint on the canvas (agent cards plus tile captions), for detecting overlapping saved layouts.
const NODE_WIDTH = 240;
const NODE_HEIGHT = 136;
// How long each preview frame stays on screen.
const PREVIEW_TICK_MS = 1800;

type SidePanel =
  | { kind: "nodes"; context: FactoryAddContext }
  | { kind: "details"; nodeId: string };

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

export interface WorkflowDesignerProps {
  /** Project mode: edit and run this project's workflow. Without it the page edits company templates. */
  project?: { id: string; name: string; workflowId: string };
}

export function WorkflowDesigner({ project }: WorkflowDesignerProps = {}) {
  const { selectedCompanyId } = useCompany();
  const projectWorkflowId = project?.workflowId ?? null;
  const { setBreadcrumbs } = useBreadcrumbs();
  const [workflow, setWorkflow] = useState<FactoryWorkflowDefinition>(() => createStarterFactoryWorkflow(makeWorkflowId()));
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>("requirements");
  const [fitViewSignal, setFitViewSignal] = useState(0);
  const [notice, setNotice] = useState("Changes are unsaved until you save this draft.");
  const [savedWorkflowId, setSavedWorkflowId] = useState<string | null>(null);
  const [isLoadingWorkflow, setIsLoadingWorkflow] = useState(false);
  const [isSavingWorkflow, setIsSavingWorkflow] = useState(false);
  const [showJson, setShowJson] = useState(false);
  const [savedStatus, setSavedStatus] = useState<string | null>(null);
  const [savedDefinitionJson, setSavedDefinitionJson] = useState<string | null>(null);
  const [runNodes, setRunNodes] = useState<Record<string, FactoryWorkflowNodeExecution> | null>(null);
  const onRunNodesChange = useCallback((nodes: Record<string, FactoryWorkflowNodeExecution> | null) => setRunNodes(nodes), []);
  const [companyAgents, setCompanyAgents] = useState<Array<{ id: string; name: string }>>([]);
  const [panel, setPanel] = useState<SidePanel | null>(null);
  const [preview, setPreview] = useState<PreviewStatuses | null>(null);
  const agentNames = useMemo(() => Object.fromEntries(companyAgents.map((agent) => [agent.id, agent.name])), [companyAgents]);

  useEffect(() => {
    let cancelled = false;
    setCompanyAgents([]);
    if (!selectedCompanyId) return;
    agentsApi.list(selectedCompanyId)
      .then((list) => { if (!cancelled) setCompanyAgents(list.map((agent) => ({ id: agent.id, name: agent.name }))); })
      .catch(() => { if (!cancelled) setNotice("Unable to load this company's agents for task assignment."); });
    return () => { cancelled = true; };
  }, [selectedCompanyId]);

  useEffect(() => {
    setBreadcrumbs(project
      ? [{ label: "Command Center", href: "/factory" }, { label: project.name, href: `/factory/projects/${project.id}?tab=workflow` }, { label: "Workflow" }]
      : [{ label: "Workflow templates" }]);
  }, [setBreadcrumbs, project?.id, project?.name]);

  // Preview run: advance one frame per tick, then hold the final frame briefly.
  useEffect(() => {
    if (!preview) return;
    const next = stepPreview(workflow, preview);
    const timer = window.setTimeout(() => {
      if (next) setPreview(next);
      else {
        setPreview(null);
        setNotice("Preview finished. Activate and run the workflow to hand real work to agents.");
      }
    }, next ? PREVIEW_TICK_MS : PREVIEW_TICK_MS * 2);
    return () => window.clearTimeout(timer);
  }, [preview, workflow]);

  useEffect(() => {
    let cancelled = false;
    setSavedWorkflowId(null);
    setIsLoadingWorkflow(Boolean(selectedCompanyId));
    if (!selectedCompanyId) {
      return;
    }
    const companyId = selectedCompanyId;
    async function loadWorkflow() {
      try {
        const saved = projectWorkflowId ? [{ id: projectWorkflowId }] : await factoryWorkflowsApi.list(companyId);
        if (cancelled) return;
        if (saved.length === 0) {
          setWorkflow(createStarterFactoryWorkflow(makeWorkflowId()));
          setSavedWorkflowId(null);
          setSavedStatus(null);
          setSavedDefinitionJson(null);
          setSelectedNodeId("requirements");
          setNotice("Loaded a new starter workflow. Save it to persist it on the server.");
          return;
        }
        const latest = await factoryWorkflowsApi.get(companyId, saved[0]!.id);
        if (cancelled) return;
        const overlapping = factoryWorkflowNodesOverlap(latest.definition.nodes, { width: NODE_WIDTH, height: NODE_HEIGHT });
        setWorkflow(overlapping
          ? { ...latest.definition, nodes: layoutFactoryWorkflow(latest.definition.nodes, latest.definition.edges) }
          : latest.definition);
        setSavedWorkflowId(latest.id);
        setSavedStatus(latest.status);
        setSavedDefinitionJson(JSON.stringify(latest.definition));
        setSelectedNodeId(null);
        setPanel(null);
        setFitViewSignal((value) => value + 1);
        setNotice(overlapping
          ? `Loaded version ${latest.version} and arranged overlapping steps. Save to keep this layout.`
          : `Loaded server workflow version ${latest.version}.`);
      } catch {
        if (!cancelled) setNotice("Unable to load workflows from the server. Check your access and try again.");
      } finally {
        if (!cancelled) setIsLoadingWorkflow(false);
      }
    }
    void loadWorkflow();
    return () => { cancelled = true; };
  }, [selectedCompanyId, projectWorkflowId]);

  const selectedNode = workflow.nodes.find((node) => node.id === selectedNodeId) ?? null;
  const displayRunNodes = useMemo(
    () => preview ? previewRunNodes(workflow, preview, agentNames) : runNodes,
    [preview, workflow, agentNames, runNodes],
  );
  const detailsNode = panel?.kind === "details" ? workflow.nodes.find((node) => node.id === panel.nodeId) ?? null : null;
  const detailsUpstream = useMemo(() => detailsNode
    ? workflow.edges.filter((edge) => edge.target === detailsNode.id).flatMap((edge) => {
        const node = workflow.nodes.find((item) => item.id === edge.source);
        return node ? [{ node, run: displayRunNodes?.[node.id] ?? null, label: edge.label }] : [];
      })
    : [], [detailsNode, workflow, displayRunNodes]);
  const validationErrors = useMemo(() => validateFactoryWorkflow(workflow), [workflow]);
  const isValid = validationErrors.length === 0;
  const hasUnsavedChanges = savedDefinitionJson !== null && JSON.stringify(workflow) !== savedDefinitionJson;

  async function refreshSavedStatus() {
    if (!selectedCompanyId || !savedWorkflowId) return;
    try {
      const saved = await factoryWorkflowsApi.get(selectedCompanyId, savedWorkflowId);
      setSavedStatus(saved.status);
      setNotice(saved.status === "active" ? `Version ${saved.version} is active and can run.` : `Workflow is ${saved.status}.`);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Unable to refresh the workflow status.");
    }
  }

  function addNode(type: FactoryWorkflowNodeType, position?: { x: number; y: number }, context: FactoryAddContext = { kind: "free" }) {
    const id = newId(type);
    let edges = workflow.edges;
    let at = position;
    if (context.kind === "after") {
      const from = workflow.nodes.find((node) => node.id === context.nodeId);
      if (from) {
        const siblings = workflow.edges.filter((edge) => edge.source === from.id).length;
        at ??= { x: from.position.x + (from.type === "agent_task" ? 340 : 200), y: from.position.y + siblings * 160 + (context.label === "no" ? 160 : 0) };
        edges = connectFactoryWorkflowNodes(edges, from.id, id, newId("edge"), context.label) ?? edges;
      }
    } else if (context.kind === "between") {
      const edge = workflow.edges.find((item) => item.id === context.edgeId);
      const source = edge ? workflow.nodes.find((node) => node.id === edge.source) : undefined;
      const target = edge ? workflow.nodes.find((node) => node.id === edge.target) : undefined;
      if (edge && source && target) {
        at ??= { x: (source.position.x + target.position.x) / 2, y: (source.position.y + target.position.y) / 2 + 40 };
        const rest = edges.filter((item) => item.id !== edge.id);
        const withIn = connectFactoryWorkflowNodes(rest, source.id, id, newId("edge"), edge.label) ?? rest;
        // A condition's own branches leave from "yes"; the new step forwards everything else.
        edges = connectFactoryWorkflowNodes(withIn, id, target.id, newId("edge"), type === "condition" ? "yes" : undefined) ?? withIn;
      }
    }
    const node = createFactoryWorkflowNode(type, id, at ?? {
      x: 220 + (workflow.nodes.length % 4) * 270,
      y: 120 + Math.floor(workflow.nodes.length / 4) * 190,
    });
    setWorkflow((current) => ({ ...current, nodes: [...current.nodes, node], edges }));
    setSelectedNodeId(node.id);
    setPanel({ kind: "details", nodeId: node.id });
    setNotice(context.kind === "free"
      ? `${NODE_TITLES[type]} added. Drag from its right handle, or use its "+", to connect it.`
      : `${NODE_TITLES[type]} added and connected.`);
  }

  const openNode = useCallback((nodeId: string) => {
    setSelectedNodeId(nodeId);
    setPanel({ kind: "details", nodeId });
  }, []);

  // Clicking another step while its details are open switches the panel to it.
  const selectNode = useCallback((nodeId: string | null) => {
    setSelectedNodeId(nodeId);
    if (nodeId) setPanel((current) => current?.kind === "details" ? { kind: "details", nodeId } : current);
  }, []);

  const requestAdd = useCallback((context: FactoryAddContext) => {
    setPanel({ kind: "nodes", context });
  }, []);

  function removeNode(nodeId: string) {
    setWorkflow((current) => ({
      ...current,
      ...removeFactoryWorkflowNode(current.nodes, current.edges, nodeId),
    }));
    setSelectedNodeId(null);
    setPanel((current) => current?.kind === "details" && current.nodeId === nodeId ? null : current);
  }

  function togglePreview() {
    if (preview) {
      setPreview(null);
      setNotice("Preview stopped.");
      return;
    }
    setPanel(null);
    setPreview(startPreview(workflow));
    setNotice("Previewing the run: no tasks are created and no agents are contacted.");
  }

  function connectNodes(sourceId: string, targetId: string, handleLabel?: "yes" | "no") {
    const source = workflow.nodes.find((node) => node.id === sourceId);
    const outgoing = workflow.edges.filter((edge) => edge.source === sourceId);
    let label: string | undefined;
    if (source?.type === "condition") {
      label = handleLabel ?? (outgoing.some((edge) => edge.label === "yes") ? "no" : "yes");
      if (outgoing.some((edge) => edge.label === label)) {
        setNotice(`This condition already has a "${label}" branch. Delete it first to reconnect.`);
        return;
      }
    }
    const next = connectFactoryWorkflowNodes(workflow.edges, sourceId, targetId, newId("edge"), label);
    if (!next) {
      setNotice("That connection already exists or is not allowed.");
      return;
    }
    setWorkflow((current) => ({ ...current, edges: next }));
    setNotice("Connection added.");
  }

  const moveNode = useCallback((nodeId: string, position: { x: number; y: number }) => {
    setWorkflow((current) => ({ ...current, nodes: moveFactoryWorkflowNode(current.nodes, nodeId, position) }));
  }, []);

  function arrangeSteps() {
    setWorkflow((current) => ({ ...current, nodes: layoutFactoryWorkflow(current.nodes, current.edges) }));
    setFitViewSignal((value) => value + 1);
    setNotice("Steps arranged. Save to keep this layout.");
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
      setSavedStatus(saved.status);
      setSavedDefinitionJson(JSON.stringify(saved.definition));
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
              Assigned agent
              <select className={fieldClass} value={node.config.agentId ?? ""} onChange={(event) => updateSelectedNode((current) => {
                if (current.type !== "agent_task") return current;
                const { agentId: _previous, ...config } = current.config;
                return { ...current, config: event.target.value ? { ...config, agentId: event.target.value } : config };
              })}>
                <option value="">Unassigned (assign the task manually)</option>
                {companyAgents.map((agent) => <option key={agent.id} value={agent.id}>{agent.name}</option>)}
                {node.config.agentId && !companyAgents.some((agent) => agent.id === node.config.agentId)
                  ? <option value={node.config.agentId}>Unknown agent</option> : null}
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
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <Workflow className="h-5 w-5 text-primary" />
            <h1 className="text-lg font-semibold">{project ? `${project.name} workflow` : "Workflow templates"}</h1>
            <Badge variant="outline" className={isValid ? "border-emerald-500/40 text-emerald-600" : "border-amber-500/40 text-amber-600"}>{isValid ? "Valid graph" : `${validationErrors.length} issues`}</Badge>
            {savedStatus ? <StatusBadge status={savedStatus === "active" ? "active" : "draft"} label={savedStatus} /> : null}
          </div>
          <p className="mt-1 text-sm text-muted-foreground">
            {project
              ? "This project's delivery workflow. Each agent step receives the approved SRD, SLD and requirements. Add steps with “+”, drag to connect them, double-click a step to assign its agent."
              : "Company templates that projects start their workflows from. Templates do not run; create a workflow from one inside a project."}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="outline" onClick={() => setShowJson((value) => !value)}><MousePointer2 className="mr-1.5 h-3.5 w-3.5" />{showJson ? "Hide JSON" : "View JSON"}</Button>
          <Button size="sm" variant="outline" onClick={exportJson}><ArrowDownToLine className="mr-1.5 h-3.5 w-3.5" />Export</Button>
          <Button size="sm" onClick={saveDraft} disabled={!isValid || isLoadingWorkflow || isSavingWorkflow}><Save className="mr-1.5 h-3.5 w-3.5" />{isLoadingWorkflow ? "Loading…" : isSavingWorkflow ? "Saving…" : "Save draft"}</Button>
        </div>
      </div>

      <div className="flex flex-col overflow-clip rounded-xl border border-border bg-card">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-3 py-2.5">
          <input
            aria-label="Workflow name"
            className="min-w-48 flex-1 bg-transparent text-sm font-medium outline-none"
            value={workflow.name}
            onChange={(event) => setWorkflow((current) => ({ ...current, name: event.target.value }))}
          />
          <div className="flex items-center gap-1.5">
            <span className="mr-2 text-xs text-muted-foreground">{workflow.nodes.length} nodes · {workflow.edges.length} connections</span>
            <Button size="sm" variant="ghost" onClick={arrangeSteps}><LayoutGrid className="mr-1.5 h-3.5 w-3.5" />Arrange</Button>
          </div>
        </div>

        <div className="relative h-170 min-w-0 overflow-clip">
          <FactoryWorkflowCanvas
            workflow={workflow}
            runNodes={displayRunNodes}
            agentNames={agentNames}
            selectedNodeId={selectedNodeId}
            fitViewSignal={fitViewSignal}
            onSelectNode={selectNode}
            onOpenNode={openNode}
            onMoveNode={moveNode}
            onConnect={connectNodes}
            onRemoveNodes={(nodeIds) => { for (const nodeId of nodeIds) removeNode(nodeId); }}
            onRemoveEdges={(edgeIds) => setWorkflow((current) => ({ ...current, edges: current.edges.filter((edge) => !edgeIds.includes(edge.id)) }))}
            onDropNode={(type, position) => addNode(type, position)}
            onRequestAdd={requestAdd}
          />

          <div className="pointer-events-none absolute inset-x-0 top-3 flex justify-center">
            {preview ? (
              <span className="pointer-events-auto rounded-full border border-border bg-card px-3 py-1 text-(length:--text-micro) text-muted-foreground shadow-sm">
                Preview: no tasks are created and no agents are contacted
              </span>
            ) : null}
          </div>
          <Button
            size="icon"
            variant="outline"
            aria-label="Add a step"
            className="absolute right-3 top-3 shadow-sm"
            onClick={() => requestAdd({ kind: "free" })}
          >
            <Plus className="h-4 w-4" />
          </Button>
          <div className="absolute inset-x-0 bottom-4 flex justify-center">
            <Button size="sm" className="shadow-md" variant={preview ? "outline" : "default"} onClick={togglePreview} disabled={!isValid && !preview}>
              {preview ? <Square className="mr-1.5 h-3.5 w-3.5" /> : <Play className="mr-1.5 h-3.5 w-3.5" />}
              {preview ? "Stop preview" : "Preview run"}
            </Button>
          </div>

          <FactoryNodesPanel
            open={panel?.kind === "nodes"}
            title={panel?.kind === "nodes" && panel.context.kind !== "free" ? "What happens next?" : "Add a step"}
            onClose={() => setPanel(null)}
            onPick={(type) => addNode(type, undefined, panel?.kind === "nodes" ? panel.context : { kind: "free" })}
          />
          <FactoryStepDetailsPanel
            node={detailsNode}
            run={detailsNode ? displayRunNodes?.[detailsNode.id] ?? null : null}
            upstream={detailsUpstream}
            parameters={detailsNode && detailsNode.id === selectedNode?.id ? renderNodeEditor(detailsNode) : null}
            onClose={() => setPanel(null)}
            onDelete={removeNode}
          />
        </div>
      </div>

      {project ? (
        <section className="rounded-xl border border-border bg-card p-3" aria-label="Workflow runs">
          <p className="mb-2 text-xs font-semibold">Runs</p>
          <FactoryWorkflowRunsPanel
            companyId={selectedCompanyId}
            workflowId={savedWorkflowId}
            workflowStatus={savedStatus}
            hasUnsavedChanges={hasUnsavedChanges}
            onActivated={() => void refreshSavedStatus()}
            onRunNodesChange={onRunNodesChange}
          />
        </section>
      ) : null}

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
          <span>{hasUnsavedChanges ? "Unsaved changes" : "Saved"}</span>
        </div>
      </div>

      {showJson ? (
        <pre className="max-h-80 overflow-auto rounded-lg border border-border bg-muted/30 p-3 text-(length:--text-micro) leading-5">{JSON.stringify(workflow, null, 2)}</pre>
      ) : null}
    </div>
  );
}
