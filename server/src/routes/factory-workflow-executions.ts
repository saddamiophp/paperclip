import { Router, type Request } from "express";
import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { factoryWorkflows, type Db } from "@paperclipai/db";
import { assertBoard, assertCompanyAccess } from "./authz.js";
import { conflict, notFound } from "../errors.js";
import { accessService } from "../services/index.js";
import { factoryGenerationService } from "../services/factory-generation.js";
import { factoryWorkflowProjectHandoff } from "../services/factory-workflow-handoff.js";
import { logActivity } from "../services/activity-log.js";
import { factoryWorkflowEngine } from "../services/factory-workflow-engine.js";
import { factoryWorkflowExecutionService } from "../services/factory-workflow-executions.js";
import { wakeFactoryWorkflowWork } from "../services/factory-workflow-worker.js";

const uuidSchema = z.string().uuid();
const startExecutionSchema = z.object({
  triggerPayload: z.record(z.string(), z.unknown()).optional().default({}),
  idempotencyKey: z.string().trim().min(1).max(200).optional(),
}).strict();

function boardUserId(req: Parameters<typeof assertBoard>[0]): string {
  return req.actor.type === "board" ? req.actor.userId ?? "board" : "board";
}

export function factoryWorkflowExecutionRoutes(db: Db) {
  const router = Router();
  const service = factoryWorkflowExecutionService(db);
  const engine = factoryWorkflowEngine(db);
  const access = accessService(db);
  const generation = factoryGenerationService(db);

  /** The workflow's project, after checking the actor can read it. */
  async function workflowProject(req: Request, companyId: string, workflowId: string) {
    const [workflow] = await db.select({ projectId: factoryWorkflows.projectId, currentVersion: factoryWorkflows.currentVersion })
      .from(factoryWorkflows)
      .where(and(eq(factoryWorkflows.companyId, companyId), eq(factoryWorkflows.id, workflowId)));
    if (!workflow) throw notFound("Factory workflow not found");
    if (workflow.projectId) {
      const decision = await access.decide({ actor: req.actor, action: "project:read", resource: { type: "project", companyId, projectId: workflow.projectId } });
      if (!decision.allowed) throw notFound("Factory workflow not found");
    }
    return workflow;
  }

  const projectHandoff = factoryWorkflowProjectHandoff(db, generation);

  router.post("/companies/:companyId/factory-workflows/:id/activate", async (req, res) => {
    const companyId = uuidSchema.parse(req.params.companyId);
    const workflowId = uuidSchema.parse(req.params.id);
    assertCompanyAccess(req, companyId);
    assertBoard(req);
    await workflowProject(req, companyId, workflowId);
    const workflow = await service.activate(companyId, workflowId);
    await logActivity(db, {
      companyId,
      actorType: "user",
      actorId: boardUserId(req),
      action: "factory_workflow.activated",
      entityType: "factory_workflow",
      entityId: workflowId,
      details: { version: workflow?.currentVersion ?? null },
    });
    res.json(workflow);
  });

  router.post("/companies/:companyId/factory-workflows/:id/executions", async (req, res) => {
    const companyId = uuidSchema.parse(req.params.companyId);
    const workflowId = uuidSchema.parse(req.params.id);
    assertCompanyAccess(req, companyId);
    assertBoard(req);
    const body = startExecutionSchema.parse(req.body ?? {});
    const workflow = await workflowProject(req, companyId, workflowId);
    if (!workflow.projectId) {
      throw conflict("This is a company template. Create a workflow from it inside a project, then run it there.", { code: "template_not_runnable" });
    }
    const handoff = await projectHandoff(companyId, workflowId, workflow.projectId, workflow.currentVersion);
    const execution = await service.startManual(
      companyId,
      workflowId,
      req.actor.type === "board" ? req.actor.userId ?? null : null,
      { ...body.triggerPayload, handoff },
      body.idempotencyKey,
    );
    if (!execution.reused) {
      await logActivity(db, {
        companyId,
        actorType: "user",
        actorId: boardUserId(req),
        action: "factory_workflow.execution_started",
        entityType: "factory_workflow_execution",
        entityId: execution.id,
        details: { workflowId, version: execution.workflowVersion },
      });
      wakeFactoryWorkflowWork(db);
    }
    res.status(execution.reused ? 200 : 202).json(execution);
  });

  router.get("/companies/:companyId/factory-workflows/:id/executions", async (req, res) => {
    const companyId = uuidSchema.parse(req.params.companyId);
    const workflowId = uuidSchema.parse(req.params.id);
    assertCompanyAccess(req, companyId);
    await workflowProject(req, companyId, workflowId);
    res.json(await service.list(companyId, workflowId));
  });

  router.get("/companies/:companyId/factory-workflows/:id/executions/:executionId", async (req, res) => {
    const companyId = uuidSchema.parse(req.params.companyId);
    const workflowId = uuidSchema.parse(req.params.id);
    const executionId = uuidSchema.parse(req.params.executionId);
    assertCompanyAccess(req, companyId);
    await workflowProject(req, companyId, workflowId);
    res.json(await service.read(companyId, workflowId, executionId));
  });

  router.post("/companies/:companyId/factory-workflows/:id/executions/:executionId/cancel", async (req, res) => {
    const companyId = uuidSchema.parse(req.params.companyId);
    const workflowId = uuidSchema.parse(req.params.id);
    const executionId = uuidSchema.parse(req.params.executionId);
    assertCompanyAccess(req, companyId);
    assertBoard(req);
    await workflowProject(req, companyId, workflowId);
    const result = await engine.cancel(companyId, workflowId, executionId);
    if (!result) throw notFound("Factory workflow execution not found");
    if (result.changed) {
      await logActivity(db, {
        companyId,
        actorType: "user",
        actorId: boardUserId(req),
        action: "factory_workflow.execution_cancelled",
        entityType: "factory_workflow_execution",
        entityId: executionId,
        details: { workflowId },
      });
      wakeFactoryWorkflowWork(db);
    }
    res.json(await service.read(companyId, workflowId, executionId));
  });

  return router;
}
