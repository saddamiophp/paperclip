import { and, asc, desc, eq } from "drizzle-orm";
import {
  factoryWorkflowExecutions,
  factoryWorkflowNodeExecutions,
  factoryWorkflowVersions,
  factoryWorkflows,
  type Db,
} from "@paperclipai/db";
import { factoryWorkflowDefinitionSchema } from "@paperclipai/shared";
import { conflict, notFound } from "../errors.js";

export function factoryWorkflowExecutionService(db: Db) {
  return {
    async activate(companyId: string, workflowId: string) {
      const [workflow] = await db.select().from(factoryWorkflows).where(and(
        eq(factoryWorkflows.companyId, companyId),
        eq(factoryWorkflows.id, workflowId),
      ));
      if (!workflow) throw notFound("Factory workflow not found");
      const [revision] = await db.select().from(factoryWorkflowVersions).where(and(
        eq(factoryWorkflowVersions.companyId, companyId),
        eq(factoryWorkflowVersions.workflowId, workflowId),
        eq(factoryWorkflowVersions.version, workflow.currentVersion),
      ));
      if (!revision) throw notFound("Current factory workflow version not found");
      factoryWorkflowDefinitionSchema.parse(revision.definition);
      const [updated] = await db.update(factoryWorkflows).set({
        status: "active",
        updatedAt: new Date(),
      }).where(and(
        eq(factoryWorkflows.companyId, companyId),
        eq(factoryWorkflows.id, workflowId),
      )).returning();
      return updated;
    },

    async startManual(companyId: string, workflowId: string, userId: string | null, triggerPayload: Record<string, unknown>, idempotencyKey?: string) {
      return db.transaction(async (tx) => {
        if (idempotencyKey) {
          const [existing] = await tx.select().from(factoryWorkflowExecutions).where(and(
            eq(factoryWorkflowExecutions.companyId, companyId),
            eq(factoryWorkflowExecutions.idempotencyKey, idempotencyKey),
          ));
          if (existing) {
            const nodes = await tx.select().from(factoryWorkflowNodeExecutions)
              .where(eq(factoryWorkflowNodeExecutions.executionId, existing.id))
              .orderBy(asc(factoryWorkflowNodeExecutions.createdAt), asc(factoryWorkflowNodeExecutions.nodeId));
            return { ...existing, nodes, reused: true };
          }
        }

        const [workflow] = await tx.select().from(factoryWorkflows).where(and(
          eq(factoryWorkflows.companyId, companyId),
          eq(factoryWorkflows.id, workflowId),
        ));
        if (!workflow) throw notFound("Factory workflow not found");
        if (workflow.status !== "active") throw conflict("Only active workflows can be executed");

        const [revision] = await tx.select().from(factoryWorkflowVersions).where(and(
          eq(factoryWorkflowVersions.companyId, companyId),
          eq(factoryWorkflowVersions.workflowId, workflowId),
          eq(factoryWorkflowVersions.version, workflow.currentVersion),
        ));
        if (!revision) throw notFound("Current factory workflow version not found");
        const definition = factoryWorkflowDefinitionSchema.parse(revision.definition);
        const trigger = definition.nodes.find((node) => node.type === "trigger");
        if (!trigger || trigger.config.triggerType !== "manual") {
          throw conflict("This workflow does not have a manual trigger");
        }

        const [execution] = await tx.insert(factoryWorkflowExecutions).values({
          companyId,
          workflowId,
          workflowVersion: revision.version,
          definition,
          status: "queued",
          triggerPayload,
          currentNodeId: definition.edges.find((edge) => edge.source === trigger.id)?.target ?? null,
          idempotencyKey: idempotencyKey ?? null,
          createdByUserId: userId,
        }).onConflictDoNothing().returning();

        if (!execution && idempotencyKey) {
          const [concurrent] = await tx.select().from(factoryWorkflowExecutions).where(and(
            eq(factoryWorkflowExecutions.companyId, companyId),
            eq(factoryWorkflowExecutions.idempotencyKey, idempotencyKey),
          ));
          if (concurrent) {
            const nodes = await tx.select().from(factoryWorkflowNodeExecutions)
              .where(eq(factoryWorkflowNodeExecutions.executionId, concurrent.id));
            return { ...concurrent, nodes, reused: true };
          }
        }
        if (!execution) throw conflict("Could not create workflow execution");

        const firstTargets = new Set(definition.edges.filter((edge) => edge.source === trigger.id).map((edge) => edge.target));
        const nodeRows = definition.nodes.map((node) => ({
          companyId,
          executionId: execution.id,
          nodeId: node.id,
          nodeType: node.type,
          status: node.id === trigger.id ? "succeeded" as const : firstTargets.has(node.id) ? "ready" as const : "pending" as const,
          attempt: 0,
          input: node.id === trigger.id ? triggerPayload : null,
          output: null,
          startedAt: node.id === trigger.id ? new Date() : null,
          finishedAt: node.id === trigger.id ? new Date() : null,
        }));
        await tx.insert(factoryWorkflowNodeExecutions).values(nodeRows);
        return { ...execution, nodes: nodeRows, reused: false };
      });
    },

    async list(companyId: string, workflowId: string) {
      return db.select().from(factoryWorkflowExecutions).where(and(
        eq(factoryWorkflowExecutions.companyId, companyId),
        eq(factoryWorkflowExecutions.workflowId, workflowId),
      )).orderBy(desc(factoryWorkflowExecutions.createdAt), desc(factoryWorkflowExecutions.id));
    },

    async read(companyId: string, workflowId: string, executionId: string) {
      const [execution] = await db.select().from(factoryWorkflowExecutions).where(and(
        eq(factoryWorkflowExecutions.companyId, companyId),
        eq(factoryWorkflowExecutions.workflowId, workflowId),
        eq(factoryWorkflowExecutions.id, executionId),
      ));
      if (!execution) throw notFound("Factory workflow execution not found");
      const nodes = await db.select().from(factoryWorkflowNodeExecutions).where(and(
        eq(factoryWorkflowNodeExecutions.companyId, companyId),
        eq(factoryWorkflowNodeExecutions.executionId, executionId),
      )).orderBy(asc(factoryWorkflowNodeExecutions.createdAt), asc(factoryWorkflowNodeExecutions.nodeId));
      return { ...execution, nodes };
    },
  };
}
