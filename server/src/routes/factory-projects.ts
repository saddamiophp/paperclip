import { Router, type Request } from "express";
import { z } from "zod";
import type { Db } from "@paperclipai/db";
import {
  FACTORY_DOCUMENT_KINDS,
  answerFactoryIdeaSchema,
  reviseFactoryIdeaSrdSchema,
  startFactoryIdeaSchema,
  addFactoryDesignArtifactVersionSchema,
  addFactorySecurityEvidenceSchema,
  createFactoryDesignArtifactSchema,
  createFactoryReleaseSchema,
  startFactoryDesignBriefGenerationSchema,
  updateFactoryDesignArtifactSchema,
  updateFactoryDesignBriefSchema,
  changeFactorySecurityStatusSchema,
  createFactoryDecisionSchema,
  createFactorySecurityFindingSchema,
  requestFactorySecurityRiskAcceptanceSchema,
  startFactorySecurityReviewSchema,
  updateFactorySecurityFindingSchema,
  createFactoryRequirementSchema,
  createFactoryTestCaseSchema,
  recordFactoryTestResultSchema,
  startFactoryTestPlanGenerationSchema,
  startFactoryDecisionsGenerationSchema,
  updateFactoryDecisionSchema,
  updateFactoryTestCaseSchema,
  saveFactoryIntakeSchema,
  startFactoryIntakeSpecGenerationSchema,
  startFactorySdlcGenerationSchema,
  updateFactoryDocumentSchema,
  updateFactoryRequirementSchema,
} from "@paperclipai/shared";
import { validate } from "../middleware/validate.js";
import { notFound } from "../errors.js";
import { assertBoard, assertCompanyAccess } from "./authz.js";
import { accessService } from "../services/index.js";
import { factoryProjectService, type FactoryActor } from "../services/factory-projects.js";
import { factoryGenerationService } from "../services/factory-generation.js";
import { heartbeatService } from "../services/heartbeat.js";
import { factoryTestingService } from "../services/factory-testing.js";
import { factoryDecisionService } from "../services/factory-decisions.js";
import { factorySecurityService } from "../services/factory-security.js";
import { factoryDesignService } from "../services/factory-design.js";
import { factoryReleaseService } from "../services/factory-releases.js";

const uuid = z.string().uuid();
const documentKind = z.enum(FACTORY_DOCUMENT_KINDS);

function boardActor(req: Request): FactoryActor {
  return { userId: req.actor.type === "board" ? req.actor.userId ?? null : null };
}

export function factoryProjectRoutes(db: Db) {
  const router = Router();
  const service = factoryProjectService(db);
  const access = accessService(db);
  const testing = factoryTestingService(db);
  const decisions = factoryDecisionService(db);
  const security = factorySecurityService(db, { wakeup: (agentId, opts) => heartbeatService(db).wakeup(agentId, opts) });
  const design = factoryDesignService(db);
  const releases = factoryReleaseService(db);
  const generation = factoryGenerationService(db, { wakeup: (agentId, opts) => heartbeatService(db).wakeup(agentId, opts) });

  /** Company access plus project read permission; private projects look absent to others. */
  async function readableProject(req: Request) {
    const companyId = uuid.parse(req.params.companyId);
    const projectId = uuid.parse(req.params.projectId);
    assertCompanyAccess(req, companyId);
    const decision = await access.decide({
      actor: req.actor,
      action: "project:read",
      resource: { type: "project", companyId, projectId },
    });
    if (!decision.allowed) throw notFound("Project not found");
    return { companyId, projectId };
  }

  async function writableProject(req: Request) {
    const scope = await readableProject(req);
    assertBoard(req);
    return scope;
  }

  router.get("/companies/:companyId/factory/command-center", async (req, res) => {
    const companyId = uuid.parse(req.params.companyId);
    assertCompanyAccess(req, companyId);
    const overview = await service.commandCenter(companyId);
    const decisions = await access.decideReads(req.actor, overview.projects.map((project) => ({
      type: "project" as const, companyId, projectId: project.id,
    })));
    res.json({ ...overview, projects: overview.projects.filter((_, index) => decisions[index]?.allowed) });
  });

  router.get("/companies/:companyId/projects/:projectId/factory/intake", async (req, res) => {
    const { companyId, projectId } = await readableProject(req);
    await generation.reconcileJobs(companyId, projectId);
    res.json(await service.readIntake(companyId, projectId));
  });

  router.put("/companies/:companyId/projects/:projectId/factory/intake", validate(saveFactoryIntakeSchema), async (req, res) => {
    const { companyId, projectId } = await writableProject(req);
    res.json(await service.saveIntake(companyId, projectId, boardActor(req), req.body.answers));
  });

  router.post("/companies/:companyId/projects/:projectId/factory/intake/submit", async (req, res) => {
    const { companyId, projectId } = await writableProject(req);
    res.json(await service.submitIntake(companyId, projectId, boardActor(req)));
  });

  router.get("/companies/:companyId/projects/:projectId/factory/spec", async (req, res) => {
    const { companyId, projectId } = await readableProject(req);
    await generation.reconcileJobs(companyId, projectId);
    res.json(await service.readSpec(companyId, projectId));
  });

  router.post("/companies/:companyId/projects/:projectId/factory/spec/requirements", validate(createFactoryRequirementSchema), async (req, res) => {
    const { companyId, projectId } = await writableProject(req);
    res.status(201).json(await service.createRequirement(companyId, projectId, boardActor(req), req.body));
  });

  router.patch("/companies/:companyId/projects/:projectId/factory/spec/requirements/:requirementId", validate(updateFactoryRequirementSchema), async (req, res) => {
    const { companyId, projectId } = await writableProject(req);
    const requirementId = uuid.parse(req.params.requirementId);
    res.json(await service.updateRequirement(companyId, projectId, requirementId, boardActor(req), req.body));
  });

  router.delete("/companies/:companyId/projects/:projectId/factory/spec/requirements/:requirementId", async (req, res) => {
    const { companyId, projectId } = await writableProject(req);
    const requirementId = uuid.parse(req.params.requirementId);
    await service.deleteRequirement(companyId, projectId, requirementId, boardActor(req));
    res.status(204).end();
  });

  router.post("/companies/:companyId/projects/:projectId/factory/spec/submit", async (req, res) => {
    const { companyId, projectId } = await writableProject(req);
    res.json(await service.submitSpec(companyId, projectId, boardActor(req)));
  });

  // AI drafting ----------------------------------------------------------

  // Idea to delivery ------------------------------------------------------

  router.get("/companies/:companyId/projects/:projectId/factory/idea", async (req, res) => {
    const { companyId, projectId } = await readableProject(req);
    res.json(await generation.ideaState(companyId, projectId));
  });

  router.post("/companies/:companyId/projects/:projectId/factory/idea", validate(startFactoryIdeaSchema), async (req, res) => {
    const { companyId, projectId } = await writableProject(req);
    res.status(202).json(await generation.startIdea(companyId, projectId, boardActor(req), req.body));
  });

  router.post("/companies/:companyId/projects/:projectId/factory/idea/answers", validate(answerFactoryIdeaSchema), async (req, res) => {
    const { companyId, projectId } = await writableProject(req);
    res.status(202).json(await generation.answerIdea(companyId, projectId, boardActor(req), req.body));
  });

  router.post("/companies/:companyId/projects/:projectId/factory/idea/srd/revise", validate(reviseFactoryIdeaSrdSchema), async (req, res) => {
    const { companyId, projectId } = await writableProject(req);
    res.status(202).json(await generation.reviseIdeaSrd(companyId, projectId, boardActor(req), req.body));
  });

  router.post("/companies/:companyId/projects/:projectId/factory/idea/handover", async (req, res) => {
    const { companyId, projectId } = await writableProject(req);
    res.status(202).json(await generation.restartHandover(companyId, projectId));
  });

  router.post("/companies/:companyId/projects/:projectId/factory/idea/workspace-ready", async (req, res) => {
    const { companyId, projectId } = await writableProject(req);
    res.json(await generation.workspaceReady(companyId, projectId, boardActor(req)));
  });

  router.get("/companies/:companyId/projects/:projectId/factory/idea/srd/versions", async (req, res) => {
    const { companyId, projectId } = await readableProject(req);
    res.json(await generation.srdVersions(companyId, projectId));
  });

  router.post("/companies/:companyId/projects/:projectId/factory/idea/retrospective", async (req, res) => {
    const { companyId, projectId } = await writableProject(req);
    res.status(202).json(await generation.restartRetrospective(companyId, projectId));
  });

  router.get("/companies/:companyId/projects/:projectId/factory/generation", async (req, res) => {
    const { companyId, projectId } = await readableProject(req);
    res.json(await generation.latestJobs(companyId, projectId));
  });

  router.post("/companies/:companyId/projects/:projectId/factory/generation/intake-spec", validate(startFactoryIntakeSpecGenerationSchema), async (req, res) => {
    const { companyId, projectId } = await writableProject(req);
    res.status(202).json(await generation.startIntakeSpec(companyId, projectId, boardActor(req), req.body));
  });

  router.post("/companies/:companyId/projects/:projectId/factory/generation/sdlc-docs", validate(startFactorySdlcGenerationSchema), async (req, res) => {
    const { companyId, projectId } = await writableProject(req);
    res.status(202).json(await generation.startSdlcDocs(companyId, projectId, boardActor(req), req.body));
  });

  // SRD and SLD ----------------------------------------------------------

  router.get("/companies/:companyId/projects/:projectId/factory/documents", async (req, res) => {
    const { companyId, projectId } = await readableProject(req);
    await generation.reconcileJobs(companyId, projectId);
    res.json(await generation.readDocuments(companyId, projectId));
  });

  router.put("/companies/:companyId/projects/:projectId/factory/documents/:kind", validate(updateFactoryDocumentSchema), async (req, res) => {
    const { companyId, projectId } = await writableProject(req);
    const kind = documentKind.parse(req.params.kind);
    res.json(await generation.updateDocument(companyId, projectId, kind, boardActor(req), req.body));
  });

  router.post("/companies/:companyId/projects/:projectId/factory/documents/:kind/submit", async (req, res) => {
    const { companyId, projectId } = await writableProject(req);
    const kind = documentKind.parse(req.params.kind);
    res.json(await generation.submitDocument(companyId, projectId, kind, boardActor(req)));
  });

  router.post("/companies/:companyId/projects/:projectId/factory/generation/test-plan", validate(startFactoryTestPlanGenerationSchema), async (req, res) => {
    const { companyId, projectId } = await writableProject(req);
    res.status(202).json(await generation.startTestPlan(companyId, projectId, boardActor(req), req.body));
  });

  // Test plan and traceability ------------------------------------------

  router.get("/companies/:companyId/projects/:projectId/factory/tests", async (req, res) => {
    const { companyId, projectId } = await readableProject(req);
    await generation.reconcileJobs(companyId, projectId);
    res.json(await testing.read(companyId, projectId));
  });

  router.post("/companies/:companyId/projects/:projectId/factory/tests/cases", validate(createFactoryTestCaseSchema), async (req, res) => {
    const { companyId, projectId } = await writableProject(req);
    res.status(201).json(await testing.createCase(companyId, projectId, boardActor(req), req.body));
  });

  router.patch("/companies/:companyId/projects/:projectId/factory/tests/cases/:testCaseId", validate(updateFactoryTestCaseSchema), async (req, res) => {
    const { companyId, projectId } = await writableProject(req);
    res.json(await testing.updateCase(companyId, projectId, uuid.parse(req.params.testCaseId), boardActor(req), req.body));
  });

  router.delete("/companies/:companyId/projects/:projectId/factory/tests/cases/:testCaseId", async (req, res) => {
    const { companyId, projectId } = await writableProject(req);
    await testing.deleteCase(companyId, projectId, uuid.parse(req.params.testCaseId), boardActor(req));
    res.status(204).end();
  });

  router.post("/companies/:companyId/projects/:projectId/factory/tests/cases/:testCaseId/results", validate(recordFactoryTestResultSchema), async (req, res) => {
    const { companyId, projectId } = await writableProject(req);
    res.status(201).json(await testing.recordResult(companyId, projectId, uuid.parse(req.params.testCaseId), boardActor(req), req.body));
  });

  router.post("/companies/:companyId/projects/:projectId/factory/tests/submit", async (req, res) => {
    const { companyId, projectId } = await writableProject(req);
    res.json(await testing.submitPlan(companyId, projectId, boardActor(req)));
  });

  // Architecture decisions ----------------------------------------------

  router.post("/companies/:companyId/projects/:projectId/factory/generation/decisions", validate(startFactoryDecisionsGenerationSchema), async (req, res) => {
    const { companyId, projectId } = await writableProject(req);
    res.status(202).json(await generation.startDecisions(companyId, projectId, boardActor(req), req.body));
  });

  router.get("/companies/:companyId/projects/:projectId/factory/decisions", async (req, res) => {
    const { companyId, projectId } = await readableProject(req);
    await generation.reconcileJobs(companyId, projectId);
    res.json(await decisions.read(companyId, projectId));
  });

  router.post("/companies/:companyId/projects/:projectId/factory/decisions", validate(createFactoryDecisionSchema), async (req, res) => {
    const { companyId, projectId } = await writableProject(req);
    res.status(201).json(await decisions.createDecision(companyId, projectId, boardActor(req), req.body));
  });

  router.patch("/companies/:companyId/projects/:projectId/factory/decisions/:decisionId", validate(updateFactoryDecisionSchema), async (req, res) => {
    const { companyId, projectId } = await writableProject(req);
    res.json(await decisions.updateDecision(companyId, projectId, uuid.parse(req.params.decisionId), boardActor(req), req.body));
  });

  router.delete("/companies/:companyId/projects/:projectId/factory/decisions/:decisionId", async (req, res) => {
    const { companyId, projectId } = await writableProject(req);
    await decisions.deleteDecision(companyId, projectId, uuid.parse(req.params.decisionId), boardActor(req));
    res.status(204).end();
  });

  router.post("/companies/:companyId/projects/:projectId/factory/decisions/submit", async (req, res) => {
    const { companyId, projectId } = await writableProject(req);
    res.json(await decisions.submitLog(companyId, projectId, boardActor(req)));
  });

  // Security findings and evidence ---------------------------------------

  router.post("/companies/:companyId/projects/:projectId/factory/generation/security-review", validate(startFactorySecurityReviewSchema), async (req, res) => {
    const { companyId, projectId } = await writableProject(req);
    res.status(202).json(await generation.startSecurityReview(companyId, projectId, boardActor(req), req.body));
  });

  router.get("/companies/:companyId/projects/:projectId/factory/security", async (req, res) => {
    const { companyId, projectId } = await readableProject(req);
    await generation.reconcileJobs(companyId, projectId);
    res.json(await security.read(companyId, projectId));
  });

  router.post("/companies/:companyId/projects/:projectId/factory/security/findings", validate(createFactorySecurityFindingSchema), async (req, res) => {
    const { companyId, projectId } = await writableProject(req);
    res.status(201).json(await security.createFinding(companyId, projectId, boardActor(req), req.body));
  });

  router.patch("/companies/:companyId/projects/:projectId/factory/security/findings/:findingId", validate(updateFactorySecurityFindingSchema), async (req, res) => {
    const { companyId, projectId } = await writableProject(req);
    res.json(await security.updateFinding(companyId, projectId, uuid.parse(req.params.findingId), boardActor(req), req.body));
  });

  router.post("/companies/:companyId/projects/:projectId/factory/security/findings/:findingId/status", validate(changeFactorySecurityStatusSchema), async (req, res) => {
    const { companyId, projectId } = await writableProject(req);
    res.json(await security.changeStatus(companyId, projectId, uuid.parse(req.params.findingId), boardActor(req), req.body));
  });

  router.post("/companies/:companyId/projects/:projectId/factory/security/findings/:findingId/evidence", validate(addFactorySecurityEvidenceSchema), async (req, res) => {
    const { companyId, projectId } = await writableProject(req);
    res.status(201).json(await security.addEvidence(companyId, projectId, uuid.parse(req.params.findingId), boardActor(req), req.body));
  });

  router.post("/companies/:companyId/projects/:projectId/factory/security/findings/:findingId/fix", async (req, res) => {
    const { companyId, projectId } = await writableProject(req);
    res.status(202).json(await security.requestFix(companyId, projectId, uuid.parse(req.params.findingId), boardActor(req)));
  });

  router.post("/companies/:companyId/projects/:projectId/factory/security/fix-blocking", async (req, res) => {
    const { companyId, projectId } = await writableProject(req);
    res.status(202).json(await security.requestBlockingFixes(companyId, projectId, boardActor(req)));
  });

  router.post("/companies/:companyId/projects/:projectId/factory/security/findings/:findingId/accept-risk", validate(requestFactorySecurityRiskAcceptanceSchema), async (req, res) => {
    const { companyId, projectId } = await writableProject(req);
    res.json(await security.requestRiskAcceptance(companyId, projectId, uuid.parse(req.params.findingId), boardActor(req), req.body));
  });

  // Design brief and artifacts -------------------------------------------

  router.post("/companies/:companyId/projects/:projectId/factory/generation/design-brief", validate(startFactoryDesignBriefGenerationSchema), async (req, res) => {
    const { companyId, projectId } = await writableProject(req);
    res.status(202).json(await generation.startDesignBrief(companyId, projectId, boardActor(req), req.body));
  });

  router.get("/companies/:companyId/projects/:projectId/factory/design", async (req, res) => {
    const { companyId, projectId } = await readableProject(req);
    await generation.reconcileJobs(companyId, projectId);
    res.json(await design.read(companyId, projectId));
  });

  router.put("/companies/:companyId/projects/:projectId/factory/design/brief", validate(updateFactoryDesignBriefSchema), async (req, res) => {
    const { companyId, projectId } = await writableProject(req);
    res.json(await design.updateBrief(companyId, projectId, boardActor(req), req.body));
  });

  router.post("/companies/:companyId/projects/:projectId/factory/design/artifacts", validate(createFactoryDesignArtifactSchema), async (req, res) => {
    const { companyId, projectId } = await writableProject(req);
    res.status(201).json(await design.createArtifact(companyId, projectId, boardActor(req), req.body));
  });

  router.patch("/companies/:companyId/projects/:projectId/factory/design/artifacts/:artifactId", validate(updateFactoryDesignArtifactSchema), async (req, res) => {
    const { companyId, projectId } = await writableProject(req);
    res.json(await design.updateArtifact(companyId, projectId, uuid.parse(req.params.artifactId), boardActor(req), req.body));
  });

  router.delete("/companies/:companyId/projects/:projectId/factory/design/artifacts/:artifactId", async (req, res) => {
    const { companyId, projectId } = await writableProject(req);
    res.json(await design.deleteArtifact(companyId, projectId, uuid.parse(req.params.artifactId), boardActor(req)));
  });

  router.post("/companies/:companyId/projects/:projectId/factory/design/artifacts/:artifactId/versions", validate(addFactoryDesignArtifactVersionSchema), async (req, res) => {
    const { companyId, projectId } = await writableProject(req);
    res.status(201).json(await design.addVersion(companyId, projectId, uuid.parse(req.params.artifactId), boardActor(req), req.body));
  });

  router.post("/companies/:companyId/projects/:projectId/factory/design/submit", async (req, res) => {
    const { companyId, projectId } = await writableProject(req);
    res.json(await design.submitPackage(companyId, projectId, boardActor(req)));
  });

  // Release readiness and sign-off -----------------------------------------

  router.get("/companies/:companyId/projects/:projectId/factory/release", async (req, res) => {
    const { companyId, projectId } = await readableProject(req);
    res.json(await releases.read(companyId, projectId));
  });

  router.post("/companies/:companyId/projects/:projectId/factory/releases", validate(createFactoryReleaseSchema), async (req, res) => {
    const { companyId, projectId } = await writableProject(req);
    res.status(201).json(await releases.submit(companyId, projectId, boardActor(req), req.body));
  });

  /** Readiness of the approved pack the project's workflow hands to agents (no document text). */
  router.get("/companies/:companyId/projects/:projectId/factory/handoff", async (req, res) => {
    const { companyId, projectId } = await readableProject(req);
    const { pack: _pack, ...status } = await generation.handoff(companyId, projectId);
    res.json(status);
  });

  return router;
}
