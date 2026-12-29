import { z } from "zod";
import {
  createFactoryWorkflowSchema,
  FACTORY_AGENT_ROLES,
  FACTORY_APPROVER_ROLES,
  type CreateFactoryWorkflowInput,
  type FactoryWorkflowEdge,
  type FactoryWorkflowNode,
} from "./factory-workflows.js";

/** The issue document the manager writes its delivery workflow to. */
export const FACTORY_DELIVERY_WORKFLOW_DOCUMENT_KEY = "delivery-workflow";

export type FactoryAgentRole = (typeof FACTORY_AGENT_ROLES)[number];

/** Paperclip agent roles, in order of preference, that fill each workflow role. */
export const FACTORY_WORKFLOW_ROLE_AGENTS: Record<FactoryAgentRole, readonly string[]> = {
  business_analyst: ["pm", "researcher", "general"],
  product_manager: ["pm", "ceo", "general"],
  architect: ["cto", "engineer"],
  developer: ["engineer", "cto"],
  qa: ["qa", "engineer"],
  devops: ["devops", "engineer"],
  security_reviewer: ["security", "cto", "engineer"],
};

/** Picks an agent for a workflow role: the first preferred Paperclip role that has an agent wins. */
export function pickFactoryWorkflowAgent<T extends { id: string; role: string }>(role: FactoryAgentRole, agents: readonly T[]): T | null {
  for (const preferred of FACTORY_WORKFLOW_ROLE_AGENTS[role]) {
    const agent = agents.find((candidate) => candidate.role === preferred);
    if (agent) return agent;
  }
  return null;
}

export interface ParsedFactoryDeliveryWorkflow {
  workflow: CreateFactoryWorkflowInput | null;
  errors: string[];
}

const DEFAULT_RETRY = { maxAttempts: 2, initialBackoffMs: 60_000 };
const COLUMN_GAP = 280;
const ROW_GAP = 140;

function text(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

function extractJson(markdown: string): unknown {
  const fenced = [...markdown.matchAll(/```(?:json)?\s*\n([\s\S]*?)```/g)].map((match) => match[1]!);
  const candidates = fenced.length > 0 ? fenced : [markdown];
  for (const candidate of candidates) {
    const start = candidate.indexOf("{");
    const end = candidate.lastIndexOf("}");
    if (start < 0 || end <= start) continue;
    try {
      return JSON.parse(candidate.slice(start, end + 1));
    } catch {
      // try the next block
    }
  }
  return null;
}

/** Builds one node from the manager's loose JSON, keeping only the fields the engine reads. */
function normalizeNode(raw: Record<string, unknown>, errors: string[]): Omit<FactoryWorkflowNode, "position"> | null {
  const id = text(raw.id);
  const type = text(raw.type);
  const config = (raw.config && typeof raw.config === "object" ? raw.config : raw) as Record<string, unknown>;
  if (!id) {
    errors.push("A step has no id.");
    return null;
  }
  switch (type) {
    case "trigger":
      return { id, type, config: { triggerType: "manual" } };
    case "agent_task": {
      const role = text(config.role) as FactoryAgentRole;
      if (!FACTORY_AGENT_ROLES.includes(role)) {
        errors.push(`Step ${id}: role must be one of ${FACTORY_AGENT_ROLES.join(", ")}.`);
        return null;
      }
      const retry = config.retry as { maxAttempts?: unknown } | undefined;
      const maxAttempts = Math.min(5, Math.max(1, Math.round(Number(retry?.maxAttempts) || DEFAULT_RETRY.maxAttempts)));
      return { id, type, config: { role, instructions: text(config.instructions), retry: { ...DEFAULT_RETRY, maxAttempts } } };
    }
    case "approval": {
      const approverRole = text(config.approverRole) as (typeof FACTORY_APPROVER_ROLES)[number];
      return {
        id,
        type,
        config: {
          approverRole: FACTORY_APPROVER_ROLES.includes(approverRole) ? approverRole : "product_owner",
          instructions: text(config.instructions),
        },
      };
    }
    case "parallel":
      return { id, type, config: {} };
    case "join":
      return { id, type, config: { joinPolicy: text(config.joinPolicy) === "any" ? "any" : "all" } };
    case "end": {
      const outcome = text(config.outcome);
      return { id, type, config: { outcome: outcome === "rejected" || outcome === "failed" ? outcome : "completed" } };
    }
    default:
      errors.push(`Step ${id}: type "${type || "missing"}" is not supported in a delivery workflow (use trigger, agent_task, approval, parallel, join or end).`);
      return null;
  }
}

/** Lays steps out left to right by their longest distance from the trigger. */
export function layoutFactoryWorkflow<N extends { id: string }>(nodes: N[], edges: Pick<FactoryWorkflowEdge, "source" | "target">[]) {
  const depth = new Map<string, number>(nodes.map((node) => [node.id, 0]));
  // Longest path on a DAG: relax edges as often as there are nodes.
  for (let pass = 0; pass < nodes.length; pass += 1) {
    let changed = false;
    for (const edge of edges) {
      const next = (depth.get(edge.source) ?? 0) + 1;
      if (depth.has(edge.target) && next > depth.get(edge.target)!) {
        depth.set(edge.target, next);
        changed = true;
      }
    }
    if (!changed) break;
  }
  const columns = new Map<number, string[]>();
  for (const node of nodes) {
    const column = depth.get(node.id) ?? 0;
    columns.set(column, [...(columns.get(column) ?? []), node.id]);
  }
  const positions = new Map<string, { x: number; y: number }>();
  for (const [column, ids] of columns) {
    ids.forEach((id, row) => positions.set(id, { x: column * COLUMN_GAP, y: (row - (ids.length - 1) / 2) * ROW_GAP }));
  }
  return nodes.map((node) => ({ ...node, position: positions.get(node.id) ?? { x: 0, y: 0 } }));
}

/**
 * Reads the delivery workflow the manager wrote: a JSON block with steps and
 * links. Positions and retry policies are filled in, and the graph is checked
 * with the same rules the designer uses, so only a runnable workflow comes back.
 */
export function parseFactoryDeliveryWorkflow(markdown: string, fallbackName: string): ParsedFactoryDeliveryWorkflow {
  const errors: string[] = [];
  const raw = extractJson(markdown);
  if (!raw || typeof raw !== "object") {
    return { workflow: null, errors: ["The delivery-workflow document has no JSON block with steps and links."] };
  }
  const value = raw as Record<string, unknown>;
  const rawNodes = Array.isArray(value.nodes) ? value.nodes : Array.isArray(value.steps) ? value.steps : [];
  const rawEdges = Array.isArray(value.edges) ? value.edges : Array.isArray(value.links) ? value.links : [];
  const nodes = rawNodes
    .filter((node): node is Record<string, unknown> => Boolean(node) && typeof node === "object")
    .map((node) => normalizeNode(node, errors))
    .filter((node): node is Omit<FactoryWorkflowNode, "position"> => node !== null);
  const edges = rawEdges
    .filter((edge): edge is Record<string, unknown> => Boolean(edge) && typeof edge === "object")
    .map((edge, index) => ({
      id: text(edge.id) || `e${index + 1}`,
      source: text(edge.source) || text(edge.from),
      target: text(edge.target) || text(edge.to),
      ...(text(edge.label) ? { label: text(edge.label).slice(0, 80) } : {}),
    }));
  if (errors.length > 0) return { workflow: null, errors };
  const parsed = createFactoryWorkflowSchema.safeParse({
    schemaVersion: 1,
    name: (text(value.name) || fallbackName).slice(0, 200),
    ...(text(value.description) ? { description: text(value.description).slice(0, 4_000) } : {}),
    nodes: layoutFactoryWorkflow(nodes, edges),
    edges,
  });
  if (!parsed.success) {
    return {
      workflow: null,
      errors: parsed.error.issues.map((issue) => `${issue.path.join(".") || "workflow"}: ${issue.message}`),
    };
  }
  return { workflow: parsed.data, errors: [] };
}

/** Asking the manager for the delivery workflow again, optionally with what to change. */
export const restartFactoryHandoverSchema = z.object({
  feedback: z.string().trim().max(4_000).optional(),
}).strict();
export type RestartFactoryHandoverInput = z.infer<typeof restartFactoryHandoverSchema>;
