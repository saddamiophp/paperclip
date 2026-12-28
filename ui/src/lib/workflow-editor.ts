import {
  factoryWorkflowDefinitionSchema,
  type FactoryWorkflowDefinition,
  type FactoryWorkflowEdge,
  type FactoryWorkflowNode,
} from "@paperclipai/shared";

export type FactoryWorkflowNodeType = FactoryWorkflowNode["type"];
export type FactoryWorkflowPosition = FactoryWorkflowNode["position"];

export function createFactoryWorkflowNode(
  type: FactoryWorkflowNodeType,
  id: string,
  position: FactoryWorkflowPosition,
): FactoryWorkflowNode {
  const base = { id, position };
  switch (type) {
    case "trigger":
      return { ...base, type, config: { triggerType: "manual" } };
    case "agent_task":
      return {
        ...base,
        type,
        config: {
          role: "developer",
          instructions: "Describe the work this agent must complete.",
          retry: { maxAttempts: 2, initialBackoffMs: 1_000 },
        },
      };
    case "approval":
      return {
        ...base,
        type,
        config: { approverRole: "engineering_lead", instructions: "Review the proposed work and approve or request changes." },
      };
    case "condition":
      return {
        ...base,
        type,
        config: { field: "result.approved", operator: "equals", value: true },
      };
    case "parallel":
      return { ...base, type, config: {} };
    case "join":
      return { ...base, type, config: { joinPolicy: "all" } };
    case "end":
      return { ...base, type, config: { outcome: "completed" } };
  }
}

export function createStarterFactoryWorkflow(workflowId: string): FactoryWorkflowDefinition {
  const nodes: FactoryWorkflowNode[] = [
    createFactoryWorkflowNode("trigger", "start", { x: 80, y: 170 }),
    createFactoryWorkflowNode("agent_task", "requirements", { x: 390, y: 170 }),
    createFactoryWorkflowNode("approval", "approval", { x: 700, y: 170 }),
    createFactoryWorkflowNode("end", "complete", { x: 1_010, y: 170 }),
  ];
  const requirements = nodes.find((node) => node.id === "requirements");
  if (requirements?.type === "agent_task") {
    requirements.config.role = "business_analyst";
    requirements.config.instructions = "Turn the project idea into structured requirements and acceptance criteria.";
  }
  const approval = nodes.find((node) => node.id === "approval");
  if (approval?.type === "approval") {
    approval.config.approverRole = "product_owner";
    approval.config.instructions = "Review and approve the requirements before architecture begins.";
  }
  return {
    schemaVersion: 1,
    workflowId,
    name: "Idea to approved requirements",
    description: "A starter workflow for turning an idea into an approved requirements baseline.",
    version: 1,
    nodes,
    edges: [
      { id: "start-requirements", source: "start", target: "requirements" },
      { id: "requirements-approval", source: "requirements", target: "approval" },
      { id: "approval-complete", source: "approval", target: "complete" },
    ],
  };
}

export function moveFactoryWorkflowNode(
  nodes: FactoryWorkflowNode[],
  nodeId: string,
  position: FactoryWorkflowPosition,
): FactoryWorkflowNode[] {
  return nodes.map((node) => node.id === nodeId ? { ...node, position } as FactoryWorkflowNode : node);
}

export function removeFactoryWorkflowNode(
  nodes: FactoryWorkflowNode[],
  edges: FactoryWorkflowEdge[],
  nodeId: string,
): { nodes: FactoryWorkflowNode[]; edges: FactoryWorkflowEdge[] } {
  return {
    nodes: nodes.filter((node) => node.id !== nodeId),
    edges: edges.filter((edge) => edge.source !== nodeId && edge.target !== nodeId),
  };
}

export function connectFactoryWorkflowNodes(
  edges: FactoryWorkflowEdge[],
  source: string,
  target: string,
  id: string,
  label?: string,
): FactoryWorkflowEdge[] | null {
  if (source === target || edges.some((edge) => edge.source === source && edge.target === target)) return null;
  return [...edges, { id, source, target, ...(label ? { label } : {}) }];
}

export function validateFactoryWorkflow(workflow: FactoryWorkflowDefinition): string[] {
  const result = factoryWorkflowDefinitionSchema.safeParse(workflow);
  if (result.success) return [];
  return result.error.issues.map((issue) => {
    const path = issue.path.length > 0 ? `${issue.path.join(".")}: ` : "";
    return `${path}${issue.message}`;
  });
}

// Wide enough after a 240px agent card for a hand-off message on the connection.
const LAYOUT_COLUMN_GAP = 420;
const LAYOUT_ROW_GAP = 190;
const LAYOUT_ORIGIN = { x: 60, y: 60 };

/**
 * Left-to-right layered layout: each node's column is its longest path from
 * a root, rows follow the authored order. Cycles (rejected by validation)
 * fall back to column 0 rather than looping.
 */
export function layoutFactoryWorkflow(
  nodes: FactoryWorkflowNode[],
  edges: FactoryWorkflowEdge[],
): FactoryWorkflowNode[] {
  const incoming = new Map<string, string[]>();
  for (const edge of edges) incoming.set(edge.target, [...(incoming.get(edge.target) ?? []), edge.source]);
  const column = new Map<string, number>();
  const visiting = new Set<string>();
  function columnOf(nodeId: string): number {
    const known = column.get(nodeId);
    if (known !== undefined) return known;
    if (visiting.has(nodeId)) return 0;
    visiting.add(nodeId);
    const sources = (incoming.get(nodeId) ?? []).filter((source) => nodes.some((node) => node.id === source));
    const value = sources.length === 0 ? 0 : Math.max(...sources.map(columnOf)) + 1;
    visiting.delete(nodeId);
    column.set(nodeId, value);
    return value;
  }
  const rows = new Map<number, number>();
  return nodes.map((node) => {
    const col = columnOf(node.id);
    const row = rows.get(col) ?? 0;
    rows.set(col, row + 1);
    return { ...node, position: { x: LAYOUT_ORIGIN.x + col * LAYOUT_COLUMN_GAP, y: LAYOUT_ORIGIN.y + row * LAYOUT_ROW_GAP } } as FactoryWorkflowNode;
  });
}

/** True when two node cards would cover each other on the canvas. */
export function factoryWorkflowNodesOverlap(
  nodes: FactoryWorkflowNode[],
  size: { width: number; height: number },
): boolean {
  for (let i = 0; i < nodes.length; i += 1) {
    for (let j = i + 1; j < nodes.length; j += 1) {
      const a = nodes[i]!.position;
      const b = nodes[j]!.position;
      if (Math.abs(a.x - b.x) < size.width && Math.abs(a.y - b.y) < size.height) return true;
    }
  }
  return false;
}
