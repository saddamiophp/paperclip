import { Router } from "express";
import { z } from "zod";
import type { Db } from "@paperclipai/db";
import { assertBoard, assertCompanyAccess } from "./authz.js";
import { factoryWorkflowExecutionService } from "../services/factory-workflow-executions.js";

const uuidSchema = z.string().uuid();
const startExecutionSchema = z.object({
  triggerPayload: z.record(z.string(), z.unknown()).optional().default({}),
  idempotencyKey: z.string().trim().min(1).max(200).optional(),
}).strict();

export function factoryWorkflowExecutionRoutes(db: Db) {
  const router = Router();
  const service = factoryWorkflowExecutionService(db);

  router.post("/companies/:companyId/factory-workflows/:id/activate", async (req, res) => {
    const companyId = uuidSchema.parse(req.params.companyId);
    const workflowId = uuidSchema.parse(req.params.id);
    assertCompanyAccess(req, companyId);
    assertBoard(req);
    res.json(await service.activate(companyId, workflowId));
  });

  router.post("/companies/:companyId/factory-workflows/:id/executions", async (req, res) => {
    const companyId = uuidSchema.parse(req.params.companyId);
    const workflowId = uuidSchema.parse(req.params.id);
    assertCompanyAccess(req, companyId);
    assertBoard(req);
    const body = startExecutionSchema.parse(req.body ?? {});
    const execution = await service.startManual(
      companyId,
      workflowId,
      req.actor.type === "board" ? req.actor.userId ?? null : null,
      body.triggerPayload,
      body.idempotencyKey,
    );
    res.status(execution.reused ? 200 : 202).json(execution);
  });

  router.get("/companies/:companyId/factory-workflows/:id/executions", async (req, res) => {
    const companyId = uuidSchema.parse(req.params.companyId);
    const workflowId = uuidSchema.parse(req.params.id);
    assertCompanyAccess(req, companyId);
    res.json(await service.list(companyId, workflowId));
  });

  router.get("/companies/:companyId/factory-workflows/:id/executions/:executionId", async (req, res) => {
    const companyId = uuidSchema.parse(req.params.companyId);
    const workflowId = uuidSchema.parse(req.params.id);
    const executionId = uuidSchema.parse(req.params.executionId);
    assertCompanyAccess(req, companyId);
    res.json(await service.read(companyId, workflowId, executionId));
  });

  return router;
}
