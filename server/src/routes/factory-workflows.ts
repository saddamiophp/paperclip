import { Router } from "express";
import { z } from "zod";
import type { Db } from "@paperclipai/db";
import { createFactoryWorkflowSchema } from "@paperclipai/shared";
import { validate } from "../middleware/validate.js";
import { assertBoard, assertCompanyAccess } from "./authz.js";
import { factoryWorkflowService } from "../services/factory-workflows.js";

const workflowIdSchema = z.string().uuid();
const versionQuerySchema = z.object({ version: z.coerce.number().int().min(1).optional() });
const saveWorkflowSchema = z.object({
  expectedVersion: z.number().int().min(1),
  definition: createFactoryWorkflowSchema,
}).strict();

export function factoryWorkflowRoutes(db: Db) {
  const router = Router();
  const service = factoryWorkflowService(db);

  router.get("/companies/:companyId/factory-workflows", async (req, res) => {
    const companyId = z.string().uuid().parse(req.params.companyId);
    assertCompanyAccess(req, companyId);
    res.json(await service.list(companyId));
  });

  router.post(
    "/companies/:companyId/factory-workflows",
    validate(createFactoryWorkflowSchema),
    async (req, res) => {
      const companyId = z.string().uuid().parse(req.params.companyId);
      assertCompanyAccess(req, companyId);
      assertBoard(req);
      res.status(201).json(await service.create(companyId, req.actor.type === "board" ? req.actor.userId ?? null : null, req.body));
    },
  );

  router.get("/companies/:companyId/factory-workflows/:id/versions", async (req, res) => {
    const companyId = z.string().uuid().parse(req.params.companyId);
    const workflowId = workflowIdSchema.parse(req.params.id);
    assertCompanyAccess(req, companyId);
    res.json(await service.listVersions(companyId, workflowId));
  });

  router.get("/companies/:companyId/factory-workflows/:id", async (req, res) => {
    const companyId = z.string().uuid().parse(req.params.companyId);
    const workflowId = workflowIdSchema.parse(req.params.id);
    assertCompanyAccess(req, companyId);
    const query = versionQuerySchema.parse(req.query);
    res.json(await service.read(companyId, workflowId, query.version));
  });

  router.put(
    "/companies/:companyId/factory-workflows/:id",
    validate(saveWorkflowSchema),
    async (req, res) => {
      const companyId = z.string().uuid().parse(req.params.companyId);
      const workflowId = workflowIdSchema.parse(req.params.id);
      assertCompanyAccess(req, companyId);
      assertBoard(req);
      const { expectedVersion, definition } = req.body;
      res.json(await service.save(companyId, workflowId, req.actor.type === "board" ? req.actor.userId ?? null : null, expectedVersion, definition));
    },
  );

  return router;
}
