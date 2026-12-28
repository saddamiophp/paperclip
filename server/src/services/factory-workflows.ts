import { and, desc, eq, isNull } from "drizzle-orm";
import { factoryWorkflowVersions, factoryWorkflows, activityLog, type Db } from "@paperclipai/db";
import {
  factoryWorkflowDefinitionSchema,
  type CreateFactoryWorkflowInput,
  type FactoryWorkflowDefinition,
} from "@paperclipai/shared";
import { conflict, notFound } from "../errors.js";

function toDefinition(
  workflowId: string,
  version: number,
  input: CreateFactoryWorkflowInput,
): FactoryWorkflowDefinition {
  return factoryWorkflowDefinitionSchema.parse({ ...input, workflowId, version });
}

export function factoryWorkflowService(db: Db) {
  return {
    /** Company templates (projectId null) or one project's workflows. */
    async list(companyId: string, projectId: string | null = null) {
      return db.select({
        id: factoryWorkflows.id,
        companyId: factoryWorkflows.companyId,
        projectId: factoryWorkflows.projectId,
        name: factoryWorkflows.name,
        description: factoryWorkflows.description,
        status: factoryWorkflows.status,
        currentVersion: factoryWorkflows.currentVersion,
        createdAt: factoryWorkflows.createdAt,
        updatedAt: factoryWorkflows.updatedAt,
      }).from(factoryWorkflows)
        .where(and(
          eq(factoryWorkflows.companyId, companyId),
          projectId ? eq(factoryWorkflows.projectId, projectId) : isNull(factoryWorkflows.projectId),
        ))
        .orderBy(desc(factoryWorkflows.updatedAt), desc(factoryWorkflows.id));
    },

    async create(companyId: string, userId: string | null, input: CreateFactoryWorkflowInput, projectId: string | null = null) {
      return db.transaction(async (tx) => {
        const [workflow] = await tx.insert(factoryWorkflows).values({
          companyId,
          projectId,
          name: input.name,
          description: input.description ?? null,
          createdByUserId: userId,
          updatedByUserId: userId,
        }).returning();
        if (!workflow) throw new Error("Factory workflow insert returned no row");
        const definition = toDefinition(workflow.id, 1, input);
        await tx.insert(factoryWorkflowVersions).values({
          companyId,
          workflowId: workflow.id,
          version: 1,
          schemaVersion: definition.schemaVersion,
          definition,
          createdByUserId: userId,
        });
        await tx.insert(activityLog).values({
          companyId,
          actorType: "user",
          actorId: userId ?? "board",
          action: "factory_workflow.created",
          entityType: "factory_workflow",
          entityId: workflow.id,
          responsibleUserId: userId,
          details: { name: workflow.name, version: 1, projectId },
        });
        return { ...workflow, definition, version: 1 };
      });
    },

    async read(companyId: string, workflowId: string, version?: number) {
      const [workflow] = await db.select().from(factoryWorkflows)
        .where(and(eq(factoryWorkflows.companyId, companyId), eq(factoryWorkflows.id, workflowId)));
      if (!workflow) throw notFound("Factory workflow not found");
      const targetVersion = version ?? workflow.currentVersion;
      const [revision] = await db.select().from(factoryWorkflowVersions).where(and(
        eq(factoryWorkflowVersions.companyId, companyId),
        eq(factoryWorkflowVersions.workflowId, workflowId),
        eq(factoryWorkflowVersions.version, targetVersion),
      ));
      if (!revision) throw notFound("Factory workflow version not found");
      return { ...workflow, definition: revision.definition, version: revision.version };
    },

    async listVersions(companyId: string, workflowId: string) {
      const [workflow] = await db.select({ id: factoryWorkflows.id }).from(factoryWorkflows)
        .where(and(eq(factoryWorkflows.companyId, companyId), eq(factoryWorkflows.id, workflowId)));
      if (!workflow) throw notFound("Factory workflow not found");
      return db.select({
        id: factoryWorkflowVersions.id,
        version: factoryWorkflowVersions.version,
        schemaVersion: factoryWorkflowVersions.schemaVersion,
        createdByUserId: factoryWorkflowVersions.createdByUserId,
        createdAt: factoryWorkflowVersions.createdAt,
      }).from(factoryWorkflowVersions).where(and(
        eq(factoryWorkflowVersions.companyId, companyId),
        eq(factoryWorkflowVersions.workflowId, workflowId),
      )).orderBy(desc(factoryWorkflowVersions.version));
    },

    async save(
      companyId: string,
      workflowId: string,
      userId: string | null,
      expectedVersion: number,
      input: CreateFactoryWorkflowInput,
    ) {
      return db.transaction(async (tx) => {
        const [current] = await tx.select().from(factoryWorkflows).where(and(
          eq(factoryWorkflows.companyId, companyId),
          eq(factoryWorkflows.id, workflowId),
        ));
        if (!current) throw notFound("Factory workflow not found");
        if (current.currentVersion !== expectedVersion) {
          throw conflict("This workflow has changed since you opened it. Reload the latest version before saving.");
        }
        const nextVersion = current.currentVersion + 1;
        const definition = toDefinition(workflowId, nextVersion, input);
        const [updated] = await tx.update(factoryWorkflows).set({
          name: input.name,
          description: input.description ?? null,
          currentVersion: nextVersion,
          updatedByUserId: userId,
          updatedAt: new Date(),
        }).where(and(
          eq(factoryWorkflows.companyId, companyId),
          eq(factoryWorkflows.id, workflowId),
          eq(factoryWorkflows.currentVersion, expectedVersion),
        )).returning();
        if (!updated) throw conflict("This workflow was saved by someone else. Reload the latest version.");
        await tx.insert(factoryWorkflowVersions).values({
          companyId,
          workflowId,
          version: nextVersion,
          schemaVersion: definition.schemaVersion,
          definition,
          createdByUserId: userId,
        });
        await tx.insert(activityLog).values({
          companyId,
          actorType: "user",
          actorId: userId ?? "board",
          action: "factory_workflow.version_created",
          entityType: "factory_workflow",
          entityId: workflowId,
          responsibleUserId: userId,
          details: { name: input.name, version: nextVersion, previousVersion: expectedVersion },
        });
        return { ...updated, definition, version: nextVersion };
      });
    },
  };
}
