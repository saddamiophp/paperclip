import { Router, type Request } from "express";
import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { factoryProjectIntakes, factoryWorkflows, projects, type Db } from "@paperclipai/db";
import {
  buildFactoryWorkflowFromTemplate,
  createFactoryProjectWorkflowSchema,
  createFactoryWorkflowSchema,
  suggestFactoryWorkflowTemplate,
  FACTORY_WORKFLOW_TEMPLATES,
} from "@paperclipai/shared";
import { validate } from "../middleware/validate.js";
import { notFound } from "../errors.js";
import { assertBoard, assertCompanyAccess } from "./authz.js";
import { accessService } from "../services/index.js";
import { factoryWorkflowService } from "../services/factory-workflows.js";

const uuid = z.string().uuid();
const versionQuerySchema = z.object({ version: z.coerce.number().int().min(1).optional() });
const listQuerySchema = z.object({ projectId: uuid.optional() });
const saveWorkflowSchema = z.object({
  expectedVersion: z.number().int().min(1),
  definition: createFactoryWorkflowSchema,
}).strict();

function boardUserId(req: Request): string | null {
  return req.actor.type === "board" ? req.actor.userId ?? null : null;
}

/**
 * Factory workflows. A workflow either belongs to a project (it delivers that
 * project and runs with its approved documents) or is a company template that
 * projects copy. Project workflows follow the project's read access.
 */
export function factoryWorkflowRoutes(db: Db) {
  const router = Router();
  const service = factoryWorkflowService(db);
  const access = accessService(db);

  async function assertProjectReadable(req: Request, companyId: string, projectId: string) {
    const decision = await access.decide({ actor: req.actor, action: "project:read", resource: { type: "project", companyId, projectId } });
    if (!decision.allowed) throw notFound("Project not found");
  }

  /** Company access, plus project access when the workflow belongs to a project. */
  async function readableWorkflow(req: Request) {
    const companyId = uuid.parse(req.params.companyId);
    const workflowId = uuid.parse(req.params.id);
    assertCompanyAccess(req, companyId);
    const [workflow] = await db.select({ projectId: factoryWorkflows.projectId }).from(factoryWorkflows)
      .where(and(eq(factoryWorkflows.companyId, companyId), eq(factoryWorkflows.id, workflowId)));
    if (!workflow) throw notFound("Factory workflow not found");
    if (workflow.projectId) await assertProjectReadable(req, companyId, workflow.projectId);
    return { companyId, workflowId };
  }

  router.get("/companies/:companyId/factory-workflows", async (req, res) => {
    const companyId = uuid.parse(req.params.companyId);
    assertCompanyAccess(req, companyId);
    const { projectId } = listQuerySchema.parse(req.query);
    if (projectId) await assertProjectReadable(req, companyId, projectId);
    res.json(await service.list(companyId, projectId ?? null));
  });

  router.post("/companies/:companyId/factory-workflows", validate(createFactoryWorkflowSchema), async (req, res) => {
    const companyId = uuid.parse(req.params.companyId);
    assertCompanyAccess(req, companyId);
    assertBoard(req);
    res.status(201).json(await service.create(companyId, boardUserId(req), req.body));
  });

  /** Built-in starters, with the one that fits the project's intake marked. */
  router.get("/companies/:companyId/projects/:projectId/factory/workflow-templates", async (req, res) => {
    const companyId = uuid.parse(req.params.companyId);
    const projectId = uuid.parse(req.params.projectId);
    assertCompanyAccess(req, companyId);
    await assertProjectReadable(req, companyId, projectId);
    const [intake] = await db.select({ answers: factoryProjectIntakes.answers }).from(factoryProjectIntakes)
      .where(and(eq(factoryProjectIntakes.companyId, companyId), eq(factoryProjectIntakes.projectId, projectId)));
    const suggested = suggestFactoryWorkflowTemplate(intake?.answers ?? {});
    res.json(Object.values(FACTORY_WORKFLOW_TEMPLATES).map((template) => ({
      id: template.id,
      name: template.name,
      description: template.description,
      suggested: template.id === suggested,
    })));
  });

  /** Creates a project's workflow from a built-in template or a copy of a company template. */
  router.post("/companies/:companyId/projects/:projectId/factory/workflows", validate(createFactoryProjectWorkflowSchema), async (req, res) => {
    const companyId = uuid.parse(req.params.companyId);
    const projectId = uuid.parse(req.params.projectId);
    assertCompanyAccess(req, companyId);
    await assertProjectReadable(req, companyId, projectId);
    assertBoard(req);
    const body = createFactoryProjectWorkflowSchema.parse(req.body);
    const [project] = await db.select({ name: projects.name }).from(projects)
      .where(and(eq(projects.companyId, companyId), eq(projects.id, projectId)));
    if (!project) throw notFound("Project not found");
    let definition;
    if (body.fromWorkflowId) {
      const source = await service.read(companyId, body.fromWorkflowId);
      if (source.projectId && source.projectId !== projectId) await assertProjectReadable(req, companyId, source.projectId);
      const { workflowId: _workflowId, version: _version, ...copy } = source.definition;
      definition = { ...copy, name: body.name ?? `${project.name} — ${source.name}` };
    } else {
      const [intake] = await db.select({ answers: factoryProjectIntakes.answers }).from(factoryProjectIntakes)
        .where(and(eq(factoryProjectIntakes.companyId, companyId), eq(factoryProjectIntakes.projectId, projectId)));
      const templateId = body.templateId ?? suggestFactoryWorkflowTemplate(intake?.answers ?? {});
      definition = buildFactoryWorkflowFromTemplate(templateId, body.name ?? `${project.name} — ${FACTORY_WORKFLOW_TEMPLATES[templateId].name}`);
    }
    res.status(201).json(await service.create(companyId, boardUserId(req), createFactoryWorkflowSchema.parse(definition), projectId));
  });

  router.get("/companies/:companyId/factory-workflows/:id/versions", async (req, res) => {
    const { companyId, workflowId } = await readableWorkflow(req);
    res.json(await service.listVersions(companyId, workflowId));
  });

  router.get("/companies/:companyId/factory-workflows/:id", async (req, res) => {
    const { companyId, workflowId } = await readableWorkflow(req);
    const query = versionQuerySchema.parse(req.query);
    res.json(await service.read(companyId, workflowId, query.version));
  });

  router.put("/companies/:companyId/factory-workflows/:id", validate(saveWorkflowSchema), async (req, res) => {
    const { companyId, workflowId } = await readableWorkflow(req);
    assertBoard(req);
    const { expectedVersion, definition } = req.body;
    res.json(await service.save(companyId, workflowId, boardUserId(req), expectedVersion, definition));
  });

  return router;
}
