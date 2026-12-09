import { z } from "zod";

export const FACTORY_WORKFLOW_SCHEMA_VERSION = 1;

export const FACTORY_AGENT_ROLES = [
  "business_analyst",
  "product_manager",
  "architect",
  "developer",
  "qa",
  "devops",
  "security_reviewer",
] as const;

export const FACTORY_APPROVER_ROLES = [
  "product_owner",
  "engineering_lead",
  "qa_lead",
  "security_reviewer",
  "admin",
] as const;

const nodeIdSchema = z.string().min(1).max(80).regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/);
const positionSchema = z.object({
  x: z.number().finite(),
  y: z.number().finite(),
}).strict();

const retryPolicySchema = z.object({
  maxAttempts: z.number().int().min(1).max(5),
  initialBackoffMs: z.number().int().min(0).max(300_000),
}).strict();

const nodeBase = {
  id: nodeIdSchema,
  position: positionSchema,
};

const triggerNodeSchema = z.object({
  ...nodeBase,
  type: z.literal("trigger"),
  config: z.object({
    triggerType: z.enum(["manual", "project_created", "webhook"]),
  }).strict(),
}).strict();

const agentTaskNodeSchema = z.object({
  ...nodeBase,
  type: z.literal("agent_task"),
  config: z.object({
    role: z.enum(FACTORY_AGENT_ROLES),
    agentId: z.string().uuid().optional(),
    instructions: z.string().trim().min(1).max(20_000),
    retry: retryPolicySchema,
  }).strict(),
}).strict();

const approvalNodeSchema = z.object({
  ...nodeBase,
  type: z.literal("approval"),
  config: z.object({
    approverRole: z.enum(FACTORY_APPROVER_ROLES),
    instructions: z.string().trim().min(1).max(10_000),
  }).strict(),
}).strict();

const conditionNodeSchema = z.object({
  ...nodeBase,
  type: z.literal("condition"),
  config: z.object({
    field: z.string().trim().min(1).max(200),
    operator: z.enum(["equals", "not_equals", "contains", "greater_than", "less_than", "is_empty", "is_not_empty"]),
    value: z.union([z.string().max(2_000), z.number().finite(), z.boolean(), z.null()]).optional(),
  }).strict(),
}).strict();

const parallelNodeSchema = z.object({
  ...nodeBase,
  type: z.literal("parallel"),
  config: z.object({}).strict(),
}).strict();

const joinNodeSchema = z.object({
  ...nodeBase,
  type: z.literal("join"),
  config: z.object({
    joinPolicy: z.enum(["all", "any"]),
  }).strict(),
}).strict();

const endNodeSchema = z.object({
  ...nodeBase,
  type: z.literal("end"),
  config: z.object({
    outcome: z.enum(["completed", "rejected", "failed"]),
  }).strict(),
}).strict();

export const factoryWorkflowNodeSchema = z.discriminatedUnion("type", [
  triggerNodeSchema,
  agentTaskNodeSchema,
  approvalNodeSchema,
  conditionNodeSchema,
  parallelNodeSchema,
  joinNodeSchema,
  endNodeSchema,
]);

export const factoryWorkflowEdgeSchema = z.object({
  id: nodeIdSchema,
  source: nodeIdSchema,
  target: nodeIdSchema,
  label: z.string().trim().min(1).max(80).optional(),
}).strict();

const factoryWorkflowGraphSchema = z.object({
  schemaVersion: z.literal(FACTORY_WORKFLOW_SCHEMA_VERSION),
  workflowId: z.string().uuid(),
  name: z.string().trim().min(1).max(200),
  description: z.string().max(4_000).optional(),
  version: z.number().int().min(1),
  nodes: z.array(factoryWorkflowNodeSchema).min(1).max(100),
  edges: z.array(factoryWorkflowEdgeSchema).max(200),
}).strict();

type FactoryWorkflowGraphShape = Pick<z.infer<typeof factoryWorkflowGraphSchema>, "nodes" | "edges">;

// Zod 4 forbids .omit() on a refined object, so derived schemas omit first and
// then apply this same graph validation.
function validateFactoryWorkflowGraph(workflow: FactoryWorkflowGraphShape, ctx: z.RefinementCtx) {
  const nodeById = new Map<string, z.infer<typeof factoryWorkflowNodeSchema>>();
  const nodeIds = new Set<string>();
  for (const [index, node] of workflow.nodes.entries()) {
    if (nodeIds.has(node.id)) {
      ctx.addIssue({ code: "custom", path: ["nodes", index, "id"], message: "Node IDs must be unique" });
    }
    nodeIds.add(node.id);
    nodeById.set(node.id, node);
  }

  const edgeIds = new Set<string>();
  const edgePairs = new Set<string>();
  const outgoing = new Map<string, string[]>();
  const incoming = new Map<string, string[]>();
  for (const [index, edge] of workflow.edges.entries()) {
    if (edgeIds.has(edge.id)) {
      ctx.addIssue({ code: "custom", path: ["edges", index, "id"], message: "Edge IDs must be unique" });
    }
    edgeIds.add(edge.id);

    if (!nodeById.has(edge.source)) {
      ctx.addIssue({ code: "custom", path: ["edges", index, "source"], message: "Edge source does not exist" });
    }
    if (!nodeById.has(edge.target)) {
      ctx.addIssue({ code: "custom", path: ["edges", index, "target"], message: "Edge target does not exist" });
    }
    if (edge.source === edge.target) {
      ctx.addIssue({ code: "custom", path: ["edges", index], message: "Self-connections are not allowed" });
    }

    const pair = `${edge.source}->${edge.target}`;
    if (edgePairs.has(pair)) {
      ctx.addIssue({ code: "custom", path: ["edges", index], message: "Duplicate connections are not allowed" });
    }
    edgePairs.add(pair);
    outgoing.set(edge.source, [...(outgoing.get(edge.source) ?? []), edge.target]);
    incoming.set(edge.target, [...(incoming.get(edge.target) ?? []), edge.source]);
  }

  const triggers = workflow.nodes.filter((node) => node.type === "trigger");
  const ends = workflow.nodes.filter((node) => node.type === "end");
  if (triggers.length !== 1) {
    ctx.addIssue({ code: "custom", path: ["nodes"], message: "A workflow must have exactly one trigger node" });
  }
  if (ends.length === 0) {
    ctx.addIssue({ code: "custom", path: ["nodes"], message: "A workflow must have at least one end node" });
  }

  for (const [index, node] of workflow.nodes.entries()) {
    const nodeOutgoing = outgoing.get(node.id) ?? [];
    const nodeIncoming = incoming.get(node.id) ?? [];
    if (node.type === "trigger" && nodeIncoming.length > 0) {
      ctx.addIssue({ code: "custom", path: ["nodes", index], message: "Trigger nodes cannot have incoming connections" });
    }
    if (node.type === "end" && nodeOutgoing.length > 0) {
      ctx.addIssue({ code: "custom", path: ["nodes", index], message: "End nodes cannot have outgoing connections" });
    }
    if (node.type === "condition") {
      const labels = workflow.edges.filter((edge) => edge.source === node.id).map((edge) => edge.label);
      if (labels.length !== 2 || !labels.includes("yes") || !labels.includes("no")) {
        ctx.addIssue({ code: "custom", path: ["nodes", index], message: "Condition nodes need exactly two outgoing edges labelled yes and no" });
      }
    }
    if (node.type === "parallel" && nodeOutgoing.length < 2) {
      ctx.addIssue({ code: "custom", path: ["nodes", index], message: "Parallel nodes need at least two outgoing connections" });
    }
    if (node.type === "join" && nodeIncoming.length < 2) {
      ctx.addIssue({ code: "custom", path: ["nodes", index], message: "Join nodes need at least two incoming connections" });
    }
  }

  if (triggers.length === 1) {
    const visited = new Set<string>();
    const stack = [triggers[0].id];
    while (stack.length > 0) {
      const current = stack.pop()!;
      if (visited.has(current)) continue;
      visited.add(current);
      stack.push(...(outgoing.get(current) ?? []));
    }
    for (const [index, node] of workflow.nodes.entries()) {
      if (!visited.has(node.id)) {
        ctx.addIssue({ code: "custom", path: ["nodes", index], message: "Every node must be reachable from the trigger" });
      }
    }

    const canReachEnd = new Set<string>();
    const reverseStack = ends.map((node) => node.id);
    while (reverseStack.length > 0) {
      const current = reverseStack.pop()!;
      if (canReachEnd.has(current)) continue;
      canReachEnd.add(current);
      reverseStack.push(...(incoming.get(current) ?? []));
    }
    for (const [index, node] of workflow.nodes.entries()) {
      if (!canReachEnd.has(node.id)) {
        ctx.addIssue({ code: "custom", path: ["nodes", index], message: "Every node must lead to an end node" });
      }
    }

    const indegree = new Map(workflow.nodes.map((node) => [node.id, (incoming.get(node.id) ?? []).length]));
    const queue = workflow.nodes.filter((node) => indegree.get(node.id) === 0).map((node) => node.id);
    let visitedCount = 0;
    while (queue.length > 0) {
      const current = queue.shift()!;
      visitedCount += 1;
      for (const target of outgoing.get(current) ?? []) {
        const nextDegree = (indegree.get(target) ?? 0) - 1;
        indegree.set(target, nextDegree);
        if (nextDegree === 0) queue.push(target);
      }
    }
    if (visitedCount !== workflow.nodes.length) {
      ctx.addIssue({ code: "custom", path: ["edges"], message: "Cycles are not supported in workflow version 1; configure bounded retries on task nodes instead" });
    }
  }
}

export const factoryWorkflowDefinitionSchema = factoryWorkflowGraphSchema.superRefine(validateFactoryWorkflowGraph);

export const createFactoryWorkflowSchema = factoryWorkflowGraphSchema.omit({
  workflowId: true,
  version: true,
}).superRefine(validateFactoryWorkflowGraph);

export type FactoryWorkflowNode = z.infer<typeof factoryWorkflowNodeSchema>;
export type FactoryWorkflowEdge = z.infer<typeof factoryWorkflowEdgeSchema>;
export type FactoryWorkflowDefinition = z.infer<typeof factoryWorkflowDefinitionSchema>;
export type CreateFactoryWorkflowInput = z.infer<typeof createFactoryWorkflowSchema>;
