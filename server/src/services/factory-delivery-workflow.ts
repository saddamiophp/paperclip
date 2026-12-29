import { and, asc, desc, eq, gte, inArray } from "drizzle-orm";
import {
  agents,
  approvals,
  factoryWorkflowExecutions,
  factoryWorkflowNodeExecutions,
  factoryWorkflowVersions,
  factoryWorkflows,
  issues,
  type Db,
} from "@paperclipai/db";
import {
  factoryWorkflowDefinitionSchema,
  pickFactoryWorkflowAgent,
  type CreateFactoryWorkflowInput,
  type FactoryAgentRole,
  type FactoryWorkflowNode,
} from "@paperclipai/shared";
import { readFactoryWorkflowDeliveryIssueId } from "./factory-workflow-engine.js";

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

const UNASSIGNABLE_AGENT_STATUSES = ["terminated", "pending_approval"];

/** Company agents that can take workflow steps. */
export async function assignableAgents(db: Db | Tx, companyId: string) {
  const rows = await db.select({ id: agents.id, name: agents.name, role: agents.role, status: agents.status })
    .from(agents).where(eq(agents.companyId, companyId)).orderBy(asc(agents.createdAt));
  return rows.filter((agent) => !UNASSIGNABLE_AGENT_STATUSES.includes(agent.status));
}

/**
 * Gives every agent step without an agent the company's best agent for its
 * role. Steps that already name an available agent keep it. Returns the roles
 * nobody can fill.
 */
export function assignFactoryWorkflowRoles(
  nodes: FactoryWorkflowNode[],
  team: Array<{ id: string; role: string }>,
): { nodes: FactoryWorkflowNode[]; missingRoles: FactoryAgentRole[]; changed: boolean } {
  const known = new Set(team.map((agent) => agent.id));
  const missing = new Set<FactoryAgentRole>();
  let changed = false;
  const next = nodes.map((node) => {
    if (node.type !== "agent_task") return node;
    if (node.config.agentId && known.has(node.config.agentId)) return node;
    const agent = pickFactoryWorkflowAgent(node.config.role, team);
    if (!agent) {
      missing.add(node.config.role);
      if (!node.config.agentId) return node;
      changed = true;
      const { agentId: _gone, ...config } = node.config;
      return { ...node, config };
    }
    changed = true;
    return { ...node, config: { ...node.config, agentId: agent.id } };
  });
  return { nodes: next, missingRoles: [...missing], changed };
}

/**
 * Stores the manager's workflow as the project's delivery workflow: a new
 * workflow the first time, a new version of the same one on a redraft. It is
 * left as a draft for the board to review in the designer.
 */
export async function saveFactoryDeliveryWorkflow(tx: Tx, input: {
  companyId: string;
  projectId: string;
  workflowId: string | null;
  workflow: CreateFactoryWorkflowInput;
}) {
  const team = await assignableAgents(tx, input.companyId);
  const assigned = assignFactoryWorkflowRoles(input.workflow.nodes, team);
  const body = { ...input.workflow, nodes: assigned.nodes };
  const [existing] = input.workflowId
    ? await tx.select().from(factoryWorkflows).where(and(
      eq(factoryWorkflows.companyId, input.companyId),
      eq(factoryWorkflows.projectId, input.projectId),
      eq(factoryWorkflows.id, input.workflowId),
    )).for("update")
    : [];
  let workflowId: string;
  let version: number;
  if (existing) {
    workflowId = existing.id;
    version = existing.currentVersion + 1;
    await tx.update(factoryWorkflows).set({
      name: body.name, description: body.description ?? null, currentVersion: version, status: "draft", updatedAt: new Date(),
    }).where(eq(factoryWorkflows.id, existing.id));
  } else {
    const [created] = await tx.insert(factoryWorkflows).values({
      companyId: input.companyId, projectId: input.projectId, name: body.name, description: body.description ?? null,
    }).returning();
    workflowId = created!.id;
    version = 1;
  }
  const definition = factoryWorkflowDefinitionSchema.parse({ ...body, workflowId, version });
  await tx.insert(factoryWorkflowVersions).values({
    companyId: input.companyId, workflowId, version, schemaVersion: definition.schemaVersion, definition,
  });
  return { workflowId, version, missingRoles: assigned.missingRoles };
}

/** The workflow's current version with missing agents filled by role, saved as a new version when anything changed. */
export async function prepareFactoryDeliveryWorkflow(db: Db, companyId: string, workflowId: string, userId: string | null) {
  return db.transaction(async (tx) => {
    const [workflow] = await tx.select().from(factoryWorkflows)
      .where(and(eq(factoryWorkflows.companyId, companyId), eq(factoryWorkflows.id, workflowId))).for("update");
    if (!workflow) return null;
    const [revision] = await tx.select().from(factoryWorkflowVersions).where(and(
      eq(factoryWorkflowVersions.companyId, companyId),
      eq(factoryWorkflowVersions.workflowId, workflowId),
      eq(factoryWorkflowVersions.version, workflow.currentVersion),
    ));
    if (!revision) return null;
    const current = factoryWorkflowDefinitionSchema.parse(revision.definition);
    const assigned = assignFactoryWorkflowRoles(current.nodes, await assignableAgents(tx, companyId));
    if (assigned.missingRoles.length > 0 || !assigned.changed) {
      return { workflow, version: workflow.currentVersion, missingRoles: assigned.missingRoles };
    }
    const version = workflow.currentVersion + 1;
    const definition = factoryWorkflowDefinitionSchema.parse({ ...current, nodes: assigned.nodes, version });
    await tx.insert(factoryWorkflowVersions).values({
      companyId, workflowId, version, schemaVersion: definition.schemaVersion, definition, createdByUserId: userId,
    });
    const [updated] = await tx.update(factoryWorkflows).set({ currentVersion: version, updatedByUserId: userId, updatedAt: new Date() })
      .where(eq(factoryWorkflows.id, workflowId)).returning();
    return { workflow: updated!, version, missingRoles: [] as FactoryAgentRole[] };
  });
}

export type FactoryDeliveryStep = {
  nodeId: string;
  type: string;
  title: string;
  role: string | null;
  status: string;
  issue: { id: string; identifier: string | null; status: string } | null;
  approval: { id: string; status: string } | null;
};

/**
 * The project's delivery workflow and its latest run since the workflow was
 * drafted: steps with their tasks and approvals, for the idea page.
 */
export async function readFactoryDeliveryWorkflow(db: Db, companyId: string, workflowId: string, since: Date) {
  const [workflow] = await db.select().from(factoryWorkflows)
    .where(and(eq(factoryWorkflows.companyId, companyId), eq(factoryWorkflows.id, workflowId)));
  if (!workflow) return null;
  const [revision] = await db.select({ definition: factoryWorkflowVersions.definition }).from(factoryWorkflowVersions).where(and(
    eq(factoryWorkflowVersions.companyId, companyId),
    eq(factoryWorkflowVersions.workflowId, workflowId),
    eq(factoryWorkflowVersions.version, workflow.currentVersion),
  ));
  const definition = revision ? factoryWorkflowDefinitionSchema.safeParse(revision.definition) : null;
  const nodes = definition?.success ? definition.data.nodes : [];
  const team = await assignableAgents(db, companyId);
  const missingRoles = assignFactoryWorkflowRoles(nodes, team).missingRoles;
  const agentSteps = nodes.filter((node) => node.type === "agent_task").length;

  const [execution] = await db.select().from(factoryWorkflowExecutions).where(and(
    eq(factoryWorkflowExecutions.companyId, companyId),
    eq(factoryWorkflowExecutions.workflowId, workflowId),
    gte(factoryWorkflowExecutions.createdAt, since),
  )).orderBy(desc(factoryWorkflowExecutions.createdAt)).limit(1);

  let run: {
    id: string;
    status: string;
    outcome: string | null;
    error: string | null;
    startedAt: Date | null;
    finishedAt: Date | null;
    deliveryIssueId: string | null;
    steps: FactoryDeliveryStep[];
  } | null = null;
  if (execution) {
    const runNodes = factoryWorkflowDefinitionSchema.safeParse(execution.definition);
    const byId = new Map((runNodes.success ? runNodes.data.nodes : []).map((node) => [node.id, node]));
    const rows = await db.select().from(factoryWorkflowNodeExecutions)
      .where(and(eq(factoryWorkflowNodeExecutions.companyId, companyId), eq(factoryWorkflowNodeExecutions.executionId, execution.id)));
    const issueIds = rows.map((row) => row.issueId).filter((id): id is string => Boolean(id));
    const approvalIds = rows.map((row) => row.approvalId).filter((id): id is string => Boolean(id));
    const issueRows = issueIds.length > 0
      ? await db.select({ id: issues.id, identifier: issues.identifier, status: issues.status }).from(issues)
        .where(and(eq(issues.companyId, companyId), inArray(issues.id, issueIds)))
      : [];
    const approvalRows = approvalIds.length > 0
      ? await db.select({ id: approvals.id, status: approvals.status }).from(approvals)
        .where(and(eq(approvals.companyId, companyId), inArray(approvals.id, approvalIds)))
      : [];
    const issueById = new Map(issueRows.map((row) => [row.id, row]));
    const approvalById = new Map(approvalRows.map((row) => [row.id, row]));
    const order = new Map([...byId.keys()].map((id, index) => [id, index]));
    run = {
      id: execution.id,
      status: execution.status,
      outcome: execution.outcome ?? null,
      error: execution.error ?? null,
      startedAt: execution.startedAt,
      finishedAt: execution.finishedAt,
      deliveryIssueId: readFactoryWorkflowDeliveryIssueId(execution.triggerPayload),
      steps: rows
        .filter((row) => {
          const node = byId.get(row.nodeId);
          return node?.type === "agent_task" || node?.type === "approval";
        })
        .sort((a, b) => (order.get(a.nodeId) ?? 0) - (order.get(b.nodeId) ?? 0))
        .map((row) => {
          const node = byId.get(row.nodeId)!;
          const instructions = node.type === "agent_task" || node.type === "approval" ? node.config.instructions : "";
          return {
            nodeId: row.nodeId,
            type: node.type,
            title: instructions.split("\n")[0]!.trim().slice(0, 200) || row.nodeId,
            role: node.type === "agent_task" ? node.config.role : node.type === "approval" ? node.config.approverRole : null,
            status: row.status,
            issue: row.issueId ? issueById.get(row.issueId) ?? null : null,
            approval: row.approvalId ? approvalById.get(row.approvalId) ?? null : null,
          };
        }),
    };
  }
  return {
    workflowId: workflow.id,
    name: workflow.name,
    status: workflow.status,
    version: workflow.currentVersion,
    agentSteps,
    missingRoles,
    run,
  };
}
