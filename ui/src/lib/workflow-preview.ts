import type { FactoryWorkflowDefinition, FactoryWorkflowNodeExecutionStatus } from "@paperclipai/shared";
import type { FactoryWorkflowNodeExecution } from "../api/factory-workflows";

/**
 * Client-only "preview run": walks the graph the way the engine would so the
 * designer can show steps glowing and agents handing work to each other,
 * without creating tasks or contacting any agent. Conditions take "yes".
 */
export type PreviewStatuses = Record<string, FactoryWorkflowNodeExecutionStatus>;

const RESOLVED = new Set<FactoryWorkflowNodeExecutionStatus>(["succeeded", "skipped", "failed"]);

function edgeState(
  workflow: FactoryWorkflowDefinition,
  statuses: PreviewStatuses,
  edge: FactoryWorkflowDefinition["edges"][number],
): "live" | "dead" | "open" {
  const source = workflow.nodes.find((node) => node.id === edge.source);
  const status = statuses[edge.source];
  if (status === "skipped" || status === "failed") return "dead";
  if (status !== "succeeded") return "open";
  if (source?.type === "condition") return edge.label === "no" ? "dead" : "live";
  return "live";
}

/** First frame: every trigger starts. */
export function startPreview(workflow: FactoryWorkflowDefinition): PreviewStatuses {
  const statuses: PreviewStatuses = {};
  for (const node of workflow.nodes) if (node.type === "trigger") statuses[node.id] = "running";
  return statuses;
}

/** Advances the preview one tick; returns null once nothing is left to run. */
export function stepPreview(workflow: FactoryWorkflowDefinition, current: PreviewStatuses): PreviewStatuses | null {
  const next: PreviewStatuses = { ...current };
  let progressed = false;
  for (const node of workflow.nodes) {
    const status = current[node.id];
    if (status === "running" && node.type === "approval") { next[node.id] = "waiting_approval"; progressed = true; }
    else if (status === "running" || status === "waiting_approval") { next[node.id] = "succeeded"; progressed = true; }
  }
  // An end step finishes the run: anything still open is skipped.
  if (workflow.nodes.some((node) => node.type === "end" && next[node.id] === "succeeded")) {
    for (const node of workflow.nodes) if (!next[node.id]) next[node.id] = "skipped";
    return progressed ? next : null;
  }
  let changed = true;
  while (changed) {
    changed = false;
    for (const node of workflow.nodes) {
      if (next[node.id]) continue;
      const incoming = workflow.edges.filter((edge) => edge.target === node.id);
      if (incoming.length === 0) continue;
      const states = incoming.map((edge) => edgeState(workflow, next, edge));
      if (states.every((state) => state === "dead")) { next[node.id] = "skipped"; changed = true; continue; }
      const waitsForAll = node.type === "join" && node.config.joinPolicy === "all";
      const ready = waitsForAll ? states.every((state) => state !== "open") : states.includes("live");
      // Newly reached steps start on this tick, so they light up as their sources finish.
      if (ready) {
        next[node.id] = "running";
        progressed = true;
      }
    }
  }
  const active = Object.values(next).some((status) => !RESOLVED.has(status));
  return progressed || active ? next : null;
}

/** Shapes preview statuses like real run steps so the canvas renders them the same way. */
export function previewRunNodes(
  workflow: FactoryWorkflowDefinition,
  statuses: PreviewStatuses,
  agentNames: Record<string, string>,
): Record<string, FactoryWorkflowNodeExecution> {
  const result: Record<string, FactoryWorkflowNodeExecution> = {};
  workflow.nodes.forEach((node, index) => {
    const status = statuses[node.id];
    if (!status) return;
    const taskTitle = node.type === "agent_task" ? node.config.instructions.split("\n")[0] ?? "" : "";
    const agentName = node.type === "agent_task"
      ? (node.config.agentId ? agentNames[node.config.agentId] : undefined) ?? node.config.role.replaceAll("_", " ")
      : null;
    result[node.id] = {
      id: `preview-${node.id}`,
      nodeId: node.id,
      nodeType: node.type,
      status,
      attempt: 1,
      output: node.type === "condition" && status === "succeeded" ? { result: true } : status === "succeeded" ? { preview: true } : null,
      issueId: null,
      approvalId: null,
      nextAttemptAt: null,
      startedAt: null,
      finishedAt: null,
      error: null,
      work: agentName
        ? {
            issue: { id: `preview-issue-${node.id}`, identifier: `PREVIEW-${index + 1}`, title: taskTitle || agentName, status: status === "succeeded" ? "done" : "in_progress" },
            agent: { id: `preview-agent-${node.id}`, name: agentName, status: "active", icon: null },
            run: status === "running" ? { id: `preview-run-${node.id}`, status: "running" } : null,
          }
        : null,
    };
  });
  return result;
}
