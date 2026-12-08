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
