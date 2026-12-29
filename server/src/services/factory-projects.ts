import { and, asc, count, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import {
  approvals,
  issueApprovals,
  factoryGenerationJobs,
  factoryProjectDocuments,
  factoryProjectIntakes,
  factoryProjectSpecs,
  factoryRequirements,
  factoryTestPlans,
  factoryDecisionLogs,
  factorySecurityFindings,
  factoryDesignBriefs,
  factoryReleases,
  factoryWorkflowExecutions,
  factoryWorkflows,
  projects,
  type Db,
} from "@paperclipai/db";
import {
  FACTORY_INTAKE_QUESTIONNAIRE,
  MAX_FACTORY_REQUIREMENTS_PER_PROJECT,
  factoryIntakeProgress,
  factoryRequirementKey,
  pruneFactoryIntakeAnswers,
  validateFactoryIntakeAnswers,
  type CreateFactoryRequirementInput,
  type FactoryIntakeAnswers,
  type FactoryRequirementBaselineEntry,
  type FactorySpecStatus,
  type UpdateFactoryRequirementInput,
} from "@paperclipai/shared";
import { conflict, notFound, unprocessable } from "../errors.js";
import { logActivity, publishActivity, type ActivityPublication } from "./activity-log.js";
import { writeApprovalChange } from "./approval-work-notifications.js";
import { factoryGenerationService } from "./factory-generation.js";
import { factoryTestingService } from "./factory-testing.js";
import { factoryDecisionService } from "./factory-decisions.js";
import { factorySecurityService } from "./factory-security.js";
import { factoryDesignService } from "./factory-design.js";
import { factoryReleaseService } from "./factory-releases.js";

/**
 * AI Software Factory — project intake and specification.
 *
 * The specification is approval-gated: submitting it creates a board approval
 * and locks its requirements. The approval's decision is applied when the
 * spec (or the Command Center) is next read, under a row lock, so the outcome
 * is recorded exactly once without a background poller.
 */

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

export interface FactoryActor {
  userId: string | null;
}

const LIVE_EXECUTION_STATUSES = ["queued", "running", "waiting_approval"] as const;
const EDITABLE_SPEC_STATUSES: ReadonlySet<FactorySpecStatus> = new Set(["draft", "approved", "changes_requested"]);

function actorFields(actor: FactoryActor) {
  return { actorType: "user" as const, actorId: actor.userId ?? "board", responsibleUserIdOverride: actor.userId };
}

function baselineEntry(row: typeof factoryRequirements.$inferSelect): FactoryRequirementBaselineEntry {
  return {
    key: row.key,
    title: row.title,
    description: row.description,
    kind: row.kind,
    priority: row.priority,
    acceptanceCriteria: row.acceptanceCriteria,
  };
}

/**
 * Makes the project's current requirements its next approved baseline. The
 * caller holds the decided approval that authorizes it: a spec approval, or an
 * SRD approval on the idea path.
 */
export async function applyFactoryRequirementBaseline(
  tx: Tx,
  spec: { id: string; baselineVersion: number },
  companyId: string,
  projectId: string,
  fields: { now: Date; reviewNote: string | null },
) {
  const rows = await tx.select().from(factoryRequirements)
    .where(and(eq(factoryRequirements.companyId, companyId), eq(factoryRequirements.projectId, projectId)))
    .orderBy(asc(factoryRequirements.number));
  await tx.update(factoryRequirements).set({ status: "approved", updatedAt: fields.now })
    .where(and(eq(factoryRequirements.companyId, companyId), eq(factoryRequirements.projectId, projectId)));
  const baselineVersion = spec.baselineVersion + 1;
  await tx.update(factoryProjectSpecs).set({
    status: "approved",
    baselineVersion,
    approvedBaseline: rows.map(baselineEntry),
    approvedAt: fields.now,
    reviewNote: fields.reviewNote,
    updatedAt: fields.now,
  }).where(eq(factoryProjectSpecs.id, spec.id));
  return { baselineVersion, requirementCount: rows.length };
}

/** For a drafted delivery workflow: whether it is still in review, running or delivered. */
function deliveryRunSummary(
  job: { kind: string; workflowId: string | null } | undefined,
  runs: Array<{ workflowId: string; status: string; outcome: string | null }>,
): { deliveryWorkflow: boolean; deliveryRun: "none" | "running" | "completed" | "stopped" | null } {
  if (job?.kind !== "delivery_workflow") return { deliveryWorkflow: false, deliveryRun: null };
  const run = runs.find((row) => row.workflowId === job.workflowId);
  if (!run) return { deliveryWorkflow: true, deliveryRun: "none" };
  if (run.status === "completed" && run.outcome === "completed") return { deliveryWorkflow: true, deliveryRun: "completed" };
  if (run.status === "completed" || run.status === "failed" || run.status === "cancelled") return { deliveryWorkflow: true, deliveryRun: "stopped" };
  return { deliveryWorkflow: true, deliveryRun: "running" };
}

export function factoryProjectService(db: Db) {
  async function requireProject(runner: Db | Tx, companyId: string, projectId: string) {
    const [project] = await runner.select({ id: projects.id, name: projects.name, archivedAt: projects.archivedAt })
      .from(projects)
      .where(and(eq(projects.companyId, companyId), eq(projects.id, projectId)));
    if (!project) throw notFound("Project not found");
    return project;
  }

  /** Returns the project's spec row, creating it on first use; with `lock`, holds it FOR UPDATE. */
  async function specRow(tx: Tx, companyId: string, projectId: string, lock = false) {
    await tx.insert(factoryProjectSpecs).values({ companyId, projectId }).onConflictDoNothing();
    const query = tx.select().from(factoryProjectSpecs)
      .where(and(eq(factoryProjectSpecs.companyId, companyId), eq(factoryProjectSpecs.projectId, projectId)));
    const [spec] = lock ? await query.for("update") : await query;
    if (!spec) throw new Error("Factory spec row missing after upsert");
    return spec;
  }

  /** Applies a decided spec approval. Returns true when the spec changed. */
  async function reconcileSpec(companyId: string, projectId: string): Promise<boolean> {
    const publications: ActivityPublication[] = [];
    const changed = await db.transaction(async (tx) => {
      const [spec] = await tx.select().from(factoryProjectSpecs)
        .where(and(eq(factoryProjectSpecs.companyId, companyId), eq(factoryProjectSpecs.projectId, projectId)))
        .for("update");
      if (!spec || spec.status !== "in_review" || !spec.approvalId) return false;
      const [approval] = await tx.select({ status: approvals.status, decisionNote: approvals.decisionNote, decidedByUserId: approvals.decidedByUserId })
        .from(approvals)
        .where(and(eq(approvals.companyId, companyId), eq(approvals.id, spec.approvalId)));
      if (!approval || approval.status === "pending") return false;
      const now = new Date();
      const system = { actorType: "system" as const, actorId: "factory-spec", responsibleUserIdOverride: approval.decidedByUserId };
      if (approval.status === "approved") {
        const { baselineVersion, requirementCount } = await applyFactoryRequirementBaseline(tx, spec, companyId, projectId, { now, reviewNote: approval.decisionNote });
        await logActivity(tx as unknown as Db, {
          companyId, ...system, action: "factory_spec.approved", entityType: "project", entityId: projectId,
          details: { approvalId: spec.approvalId, baselineVersion, requirementCount },
        }, publications);
      } else {
        const status: FactorySpecStatus = approval.status === "cancelled" ? "draft" : "changes_requested";
        await tx.update(factoryProjectSpecs).set({ status, reviewNote: approval.decisionNote, updatedAt: now })
          .where(eq(factoryProjectSpecs.id, spec.id));
        await logActivity(tx as unknown as Db, {
          companyId, ...system, action: status === "draft" ? "factory_spec.review_cancelled" : "factory_spec.changes_requested",
          entityType: "project", entityId: projectId,
          details: { approvalId: spec.approvalId, approvalStatus: approval.status },
        }, publications);
      }
      return true;
    });
    for (const publication of publications) publishActivity(publication);
    return changed;
  }

  async function readSpec(companyId: string, projectId: string) {
    await requireProject(db, companyId, projectId);
    await reconcileSpec(companyId, projectId);
    const spec = await db.transaction((tx) => specRow(tx, companyId, projectId));
    const requirements = await db.select().from(factoryRequirements)
      .where(and(eq(factoryRequirements.companyId, companyId), eq(factoryRequirements.projectId, projectId)))
      .orderBy(asc(factoryRequirements.number));
    const [approval] = spec.approvalId
      ? await db.select({ id: approvals.id, status: approvals.status, decidedAt: approvals.decidedAt })
        .from(approvals).where(and(eq(approvals.companyId, companyId), eq(approvals.id, spec.approvalId)))
      : [];
    return { ...spec, approval: approval ?? null, requirements };
  }

  /** Locks the spec and checks the requirements can change; editing an approved spec reopens it as a draft. */
  async function beginRequirementEdit(tx: Tx, companyId: string, projectId: string) {
    const spec = await specRow(tx, companyId, projectId, true);
    if (!EDITABLE_SPEC_STATUSES.has(spec.status as FactorySpecStatus)) {
      throw conflict("The specification is in review. Wait for the decision, or cancel the approval, before editing.");
    }
    if (spec.status === "approved") {
      await tx.update(factoryProjectSpecs).set({ status: "draft", updatedAt: new Date() }).where(eq(factoryProjectSpecs.id, spec.id));
    }
    return spec;
  }

  return {
    questionnaire() {
      return FACTORY_INTAKE_QUESTIONNAIRE;
    },

    async readIntake(companyId: string, projectId: string) {
      const project = await requireProject(db, companyId, projectId);
      const [intake] = await db.select().from(factoryProjectIntakes)
        .where(and(eq(factoryProjectIntakes.companyId, companyId), eq(factoryProjectIntakes.projectId, projectId)));
      const answers = intake?.answers ?? {};
      return {
        project,
        questionnaire: FACTORY_INTAKE_QUESTIONNAIRE,
        status: intake?.status ?? "draft",
        answers,
        brief: intake?.brief ?? null,
        progress: factoryIntakeProgress(answers),
        submittedAt: intake?.submittedAt ?? null,
        updatedAt: intake?.updatedAt ?? null,
      };
    },

    /** Saves answers as a draft. Answers to hidden questions are dropped; a submitted intake reopens as a draft. */
    async saveIntake(companyId: string, projectId: string, actor: FactoryActor, input: FactoryIntakeAnswers) {
      await requireProject(db, companyId, projectId);
      const issues = validateFactoryIntakeAnswers(input);
      if (issues.length > 0) throw unprocessable("Some answers are invalid", { issues });
      const answers = pruneFactoryIntakeAnswers(input);
      const publications: ActivityPublication[] = [];
      await db.transaction(async (tx) => {
        const now = new Date();
        await tx.insert(factoryProjectIntakes).values({
          companyId, projectId, questionnaireVersion: FACTORY_INTAKE_QUESTIONNAIRE.version, answers, status: "draft", updatedByUserId: actor.userId,
        }).onConflictDoUpdate({
          target: [factoryProjectIntakes.companyId, factoryProjectIntakes.projectId],
          set: { answers, status: "draft", questionnaireVersion: FACTORY_INTAKE_QUESTIONNAIRE.version, updatedByUserId: actor.userId, updatedAt: now },
        });
        await logActivity(tx as unknown as Db, {
          companyId, ...actorFields(actor), action: "factory_intake.saved", entityType: "project", entityId: projectId,
          details: { answeredCount: Object.keys(answers).length },
        }, publications);
      });
      for (const publication of publications) publishActivity(publication);
      return this.readIntake(companyId, projectId);
    },

    async submitIntake(companyId: string, projectId: string, actor: FactoryActor) {
      await requireProject(db, companyId, projectId);
      const publications: ActivityPublication[] = [];
      await db.transaction(async (tx) => {
        const [intake] = await tx.select().from(factoryProjectIntakes)
          .where(and(eq(factoryProjectIntakes.companyId, companyId), eq(factoryProjectIntakes.projectId, projectId)))
          .for("update");
        const answers = intake?.answers ?? {};
        const issues = validateFactoryIntakeAnswers(answers, { requireComplete: true });
        if (!intake || issues.length > 0) throw unprocessable("Answer every required question before submitting", { issues });
        const now = new Date();
        await tx.update(factoryProjectIntakes)
          .set({ status: "submitted", submittedAt: now, submittedByUserId: actor.userId, updatedAt: now })
          .where(eq(factoryProjectIntakes.id, intake.id));
        await logActivity(tx as unknown as Db, {
          companyId, ...actorFields(actor), action: "factory_intake.submitted", entityType: "project", entityId: projectId,
          details: { questionnaireVersion: intake.questionnaireVersion },
        }, publications);
      });
      for (const publication of publications) publishActivity(publication);
      return this.readIntake(companyId, projectId);
    },

    readSpec,
    reconcileSpec,

    async createRequirement(companyId: string, projectId: string, actor: FactoryActor, input: CreateFactoryRequirementInput) {
      await requireProject(db, companyId, projectId);
      const publications: ActivityPublication[] = [];
      const created = await db.transaction(async (tx) => {
        const spec = await beginRequirementEdit(tx, companyId, projectId);
        const [{ total } = { total: 0 }] = await tx.select({ total: count() }).from(factoryRequirements)
          .where(and(eq(factoryRequirements.companyId, companyId), eq(factoryRequirements.projectId, projectId)));
        if (total >= MAX_FACTORY_REQUIREMENTS_PER_PROJECT) throw unprocessable(`A project can have at most ${MAX_FACTORY_REQUIREMENTS_PER_PROJECT} requirements`);
        const number = spec.nextRequirementNumber;
        await tx.update(factoryProjectSpecs).set({ nextRequirementNumber: number + 1, updatedAt: new Date() })
          .where(eq(factoryProjectSpecs.id, spec.id));
        const [row] = await tx.insert(factoryRequirements).values({
          companyId, projectId, number, key: factoryRequirementKey(number), ...input,
          createdByUserId: actor.userId, updatedByUserId: actor.userId,
        }).returning();
        await logActivity(tx as unknown as Db, {
          companyId, ...actorFields(actor), action: "factory_requirement.created", entityType: "project", entityId: projectId,
          details: { requirementId: row!.id, key: row!.key },
        }, publications);
        return row!;
      });
      for (const publication of publications) publishActivity(publication);
      return created;
    },

    async updateRequirement(companyId: string, projectId: string, requirementId: string, actor: FactoryActor, input: UpdateFactoryRequirementInput) {
      await requireProject(db, companyId, projectId);
      const publications: ActivityPublication[] = [];
      const updated = await db.transaction(async (tx) => {
        await beginRequirementEdit(tx, companyId, projectId);
        const [row] = await tx.update(factoryRequirements)
          .set({ ...input, status: "draft", updatedByUserId: actor.userId, updatedAt: new Date() })
          .where(and(eq(factoryRequirements.companyId, companyId), eq(factoryRequirements.projectId, projectId), eq(factoryRequirements.id, requirementId)))
          .returning();
        if (!row) throw notFound("Requirement not found");
        await logActivity(tx as unknown as Db, {
          companyId, ...actorFields(actor), action: "factory_requirement.updated", entityType: "project", entityId: projectId,
          details: { requirementId: row.id, key: row.key, fields: Object.keys(input) },
        }, publications);
        return row;
      });
      for (const publication of publications) publishActivity(publication);
      return updated;
    },

    async deleteRequirement(companyId: string, projectId: string, requirementId: string, actor: FactoryActor) {
      await requireProject(db, companyId, projectId);
      const publications: ActivityPublication[] = [];
      await db.transaction(async (tx) => {
        await beginRequirementEdit(tx, companyId, projectId);
        const [row] = await tx.delete(factoryRequirements)
          .where(and(eq(factoryRequirements.companyId, companyId), eq(factoryRequirements.projectId, projectId), eq(factoryRequirements.id, requirementId)))
          .returning({ id: factoryRequirements.id, key: factoryRequirements.key });
        if (!row) throw notFound("Requirement not found");
        await logActivity(tx as unknown as Db, {
          companyId, ...actorFields(actor), action: "factory_requirement.deleted", entityType: "project", entityId: projectId,
          details: { requirementId: row.id, key: row.key },
        }, publications);
      });
      for (const publication of publications) publishActivity(publication);
    },

    /** Submits the specification for board approval and locks its requirements until the decision. */
    async submitSpec(companyId: string, projectId: string, actor: FactoryActor) {
      const project = await requireProject(db, companyId, projectId);
      const publications: ActivityPublication[] = [];
      await writeApprovalChange(db, companyId, async (write) => {
        const tx = write as unknown as Tx;
        const spec = await specRow(tx, companyId, projectId, true);
        if (spec.status === "in_review") throw conflict("The specification is already in review");
        const [intake] = await tx.select({ status: factoryProjectIntakes.status, answers: factoryProjectIntakes.answers }).from(factoryProjectIntakes)
          .where(and(eq(factoryProjectIntakes.companyId, companyId), eq(factoryProjectIntakes.projectId, projectId)));
        if (intake?.status !== "submitted") {
          throw unprocessable("Submit the intake first: the board approves the intake and the specification together.", { code: "intake_not_submitted" });
        }
        const rows = await tx.select().from(factoryRequirements)
          .where(and(eq(factoryRequirements.companyId, companyId), eq(factoryRequirements.projectId, projectId)))
          .orderBy(asc(factoryRequirements.number));
        if (rows.length === 0) throw unprocessable("Add at least one requirement before submitting");
        const missingCriteria = rows.filter((row) => row.priority !== "wont" && row.acceptanceCriteria.length === 0).map((row) => row.key);
        if (missingCriteria.length > 0) {
          throw unprocessable("Every requirement needs at least one acceptance criterion", { requirements: missingCriteria });
        }
        const [approval] = await tx.insert(approvals).values({
          companyId,
          type: "request_board_approval",
          requestedByUserId: actor.userId,
          status: "pending",
          payload: {
            title: `Approve the specification for ${project.name}`,
            summary: [
              `Intake: ${factoryIntakeProgress(intake.answers).answered} required questions answered.`,
              "",
              ...rows.map((row) => `${row.key} [${row.priority}] ${row.title}`),
            ].join("\n"),
            recommendedAction: "Approve the intake and these requirements as the project's baseline; reject to send them back for changes.",
            nextActionOnApproval: `Requirements become baseline version ${spec.baselineVersion + 1}.`,
            factorySpec: { projectId, baselineVersion: spec.baselineVersion + 1, requirementKeys: rows.map((row) => row.key) },
          },
        }).returning();
        await tx.update(factoryProjectSpecs)
          .set({ status: "in_review", approvalId: approval!.id, reviewNote: null, updatedAt: new Date() })
          .where(eq(factoryProjectSpecs.id, spec.id));
        await logActivity(tx as unknown as Db, {
          companyId, ...actorFields(actor), action: "factory_spec.submitted", entityType: "project", entityId: projectId,
          details: { approvalId: approval!.id, requirementCount: rows.length },
        }, publications);
        await logActivity(tx as unknown as Db, {
          companyId, ...actorFields(actor), action: "approval.created", entityType: "approval", entityId: approval!.id,
          details: { type: approval!.type, projectId },
        }, publications);
      });
      for (const publication of publications) publishActivity(publication);
      return readSpec(companyId, projectId);
    },

    /**
     * Command Center overview: Factory state of every active project plus
     * workflow runs and approvals waiting on people. The caller filters
     * projects to those the actor may read.
     */
    async commandCenter(companyId: string) {
      const inReview = await db.select({ projectId: factoryProjectSpecs.projectId }).from(factoryProjectSpecs)
        .where(and(eq(factoryProjectSpecs.companyId, companyId), eq(factoryProjectSpecs.status, "in_review")));
      for (const { projectId } of inReview) await reconcileSpec(companyId, projectId);
      // Import finished drafts and apply decided document reviews before summarizing.
      const generation = factoryGenerationService(db);
      const pendingWork = await db.selectDistinct({ projectId: factoryGenerationJobs.projectId }).from(factoryGenerationJobs)
        .where(and(eq(factoryGenerationJobs.companyId, companyId), eq(factoryGenerationJobs.status, "running")));
      for (const { projectId } of pendingWork) await generation.reconcileJobs(companyId, projectId);
      const documentsInReview = await db.selectDistinct({ projectId: factoryProjectDocuments.projectId }).from(factoryProjectDocuments)
        .where(and(eq(factoryProjectDocuments.companyId, companyId), eq(factoryProjectDocuments.status, "in_review")));
      for (const { projectId } of documentsInReview) await generation.reconcileDocuments(companyId, projectId);
      const testing = factoryTestingService(db);
      const plansInReview = await db.selectDistinct({ projectId: factoryTestPlans.projectId }).from(factoryTestPlans)
        .where(and(eq(factoryTestPlans.companyId, companyId), eq(factoryTestPlans.status, "in_review")));
      for (const { projectId } of plansInReview) await testing.reconcilePlan(companyId, projectId);
      const decisionLogs = factoryDecisionService(db);
      const logsInReview = await db.selectDistinct({ projectId: factoryDecisionLogs.projectId }).from(factoryDecisionLogs)
        .where(and(eq(factoryDecisionLogs.companyId, companyId), eq(factoryDecisionLogs.status, "in_review")));
      for (const { projectId } of logsInReview) await decisionLogs.reconcileLog(companyId, projectId);
      const security = factorySecurityService(db);
      const risksInReview = await db.selectDistinct({ projectId: factorySecurityFindings.projectId }).from(factorySecurityFindings)
        .where(and(eq(factorySecurityFindings.companyId, companyId), eq(factorySecurityFindings.status, "risk_review")));
      for (const { projectId } of risksInReview) await security.reconcileRiskReviews(companyId, projectId);
      const designs = factoryDesignService(db);
      const designsInReview = await db.selectDistinct({ projectId: factoryDesignBriefs.projectId }).from(factoryDesignBriefs)
        .where(and(eq(factoryDesignBriefs.companyId, companyId), eq(factoryDesignBriefs.status, "in_review")));
      for (const { projectId } of designsInReview) await designs.reconcilePackage(companyId, projectId);
      const releases = factoryReleaseService(db);
      const releasesInReview = await db.selectDistinct({ projectId: factoryReleases.projectId }).from(factoryReleases)
        .where(and(eq(factoryReleases.companyId, companyId), eq(factoryReleases.status, "in_review")));
      for (const { projectId } of releasesInReview) await releases.reconcile(companyId, projectId);

      const projectRows = await db.select({ id: projects.id, companyId: projects.companyId, name: projects.name, status: projects.status, color: projects.color, updatedAt: projects.updatedAt })
        .from(projects)
        .where(and(eq(projects.companyId, companyId), isNull(projects.archivedAt)))
        .orderBy(desc(projects.updatedAt));
      const intakes = await db.select().from(factoryProjectIntakes).where(eq(factoryProjectIntakes.companyId, companyId));
      const specs = await db.select().from(factoryProjectSpecs).where(eq(factoryProjectSpecs.companyId, companyId));
      const requirementCounts = await db.select({
        projectId: factoryRequirements.projectId,
        status: factoryRequirements.status,
        total: count(),
      }).from(factoryRequirements).where(eq(factoryRequirements.companyId, companyId))
        .groupBy(factoryRequirements.projectId, factoryRequirements.status);

      const documents = await db.select({
        projectId: factoryProjectDocuments.projectId, kind: factoryProjectDocuments.kind,
        status: factoryProjectDocuments.status, approvedVersion: factoryProjectDocuments.approvedVersion,
      }).from(factoryProjectDocuments).where(eq(factoryProjectDocuments.companyId, companyId));
      const runningJobs = await db.select({ projectId: factoryGenerationJobs.projectId, kind: factoryGenerationJobs.kind })
        .from(factoryGenerationJobs)
        .where(and(eq(factoryGenerationJobs.companyId, companyId), eq(factoryGenerationJobs.status, "running")));
      // The latest handover or delivery workflow draft per project: the idea path's delivery state.
      const handovers = await db.selectDistinctOn([factoryGenerationJobs.projectId], {
        projectId: factoryGenerationJobs.projectId, status: factoryGenerationJobs.status, kind: factoryGenerationJobs.kind,
        workflowId: sql<string | null>`${factoryGenerationJobs.result}->>'workflowId'`,
      }).from(factoryGenerationJobs)
        .where(and(eq(factoryGenerationJobs.companyId, companyId), inArray(factoryGenerationJobs.kind, ["handover", "delivery_workflow"])))
        .orderBy(factoryGenerationJobs.projectId, desc(factoryGenerationJobs.createdAt));
      // The latest run of each drafted delivery workflow: a drafted workflow is delivered only when its run completes.
      const deliveryWorkflowIds = handovers.map((row) => row.workflowId).filter((id): id is string => Boolean(id));
      const deliveryRuns = deliveryWorkflowIds.length > 0
        ? await db.selectDistinctOn([factoryWorkflowExecutions.workflowId], {
          workflowId: factoryWorkflowExecutions.workflowId, status: factoryWorkflowExecutions.status, outcome: factoryWorkflowExecutions.outcome,
        }).from(factoryWorkflowExecutions)
          .where(and(eq(factoryWorkflowExecutions.companyId, companyId), inArray(factoryWorkflowExecutions.workflowId, deliveryWorkflowIds)))
          .orderBy(factoryWorkflowExecutions.workflowId, desc(factoryWorkflowExecutions.createdAt))
        : [];
      // Production releases the Workflow Automation Manager is waiting on.
      const releaseRequests = await db.select({ projectId: sql<string>`${approvals.payload}->'factoryProductionRelease'->>'projectId'` }).from(approvals)
        .where(and(eq(approvals.companyId, companyId), eq(approvals.status, "pending"), sql`${approvals.payload} ? 'factoryProductionRelease'`));
      // Lessons learned waiting for the board, and hires the manager asked for from its delivery task.
      const learningRequests = await db.select({ projectId: sql<string>`${approvals.payload}->'factoryLearning'->>'projectId'` }).from(approvals)
        .where(and(eq(approvals.companyId, companyId), eq(approvals.status, "pending"), sql`${approvals.payload} ? 'factoryLearning'`));
      const hireRequests = await db.select({
        id: approvals.id,
        projectId: factoryGenerationJobs.projectId,
        name: sql<string | null>`${approvals.payload}->>'name'`,
        createdAt: approvals.createdAt,
      }).from(approvals)
        .innerJoin(issueApprovals, eq(issueApprovals.approvalId, approvals.id))
        .innerJoin(factoryGenerationJobs, and(eq(factoryGenerationJobs.issueId, issueApprovals.issueId), eq(factoryGenerationJobs.kind, "handover")))
        .where(and(eq(approvals.companyId, companyId), eq(approvals.status, "pending"), eq(approvals.type, "hire_agent")));
      const testSummaries = await testing.summaries(companyId, projectRows.map((project) => project.id));
      const decisionSummaries = await decisionLogs.summaries(companyId, projectRows.map((project) => project.id));
      const securitySummaries = await security.summaries(companyId, projectRows.map((project) => project.id));
      const designSummaries = await designs.summaries(companyId, projectRows.map((project) => project.id));
      const releaseSummaries = await releases.summaries(companyId, projectRows.map((project) => project.id));
      const intakeByProject = new Map(intakes.map((row) => [row.projectId, row]));
      const specByProject = new Map(specs.map((row) => [row.projectId, row]));
      const projectSummaries = projectRows.map((project) => {
        const intake = intakeByProject.get(project.id);
        const spec = specByProject.get(project.id);
        const counts = requirementCounts.filter((row) => row.projectId === project.id);
        return {
          ...project,
          intake: { status: intake?.status ?? "not_started", progress: factoryIntakeProgress(intake?.answers ?? {}) },
          idea: {
            described: Boolean(intake?.brief),
            questionCount: intake?.questions ? intake.questions.length : null,
            handover: handovers.find((row) => row.projectId === project.id)?.status ?? null,
            ...deliveryRunSummary(handovers.find((row) => row.projectId === project.id), deliveryRuns),
            releasePending: releaseRequests.some((row) => row.projectId === project.id),
            learningPending: learningRequests.some((row) => row.projectId === project.id),
            hiresPending: new Set(hireRequests.filter((row) => row.projectId === project.id).map((row) => row.id)).size,
          },
          spec: {
            status: spec?.status ?? "draft",
            baselineVersion: spec?.baselineVersion ?? 0,
            approvalId: spec?.approvalId ?? null,
            requirementCount: counts.reduce((sum, row) => sum + Number(row.total), 0),
            approvedCount: Number(counts.find((row) => row.status === "approved")?.total ?? 0),
          },
          documents: Object.fromEntries((["srd", "sld"] as const).map((kind) => {
            const row = documents.find((item) => item.projectId === project.id && item.kind === kind);
            return [kind, { status: row?.status ?? "draft", approvedVersion: row?.approvedVersion ?? 0, hasDraft: Boolean(row) }];
          })),
          generating: runningJobs.filter((job) => job.projectId === project.id).map((job) => job.kind),
          tests: testSummaries.get(project.id) ?? null,
          decisions: decisionSummaries.get(project.id) ?? null,
          security: securitySummaries.get(project.id) ?? null,
          design: designSummaries.get(project.id) ?? null,
          release: releaseSummaries.get(project.id) ?? null,
        };
      });

      const liveRuns = await db.select({
        id: factoryWorkflowExecutions.id,
        workflowId: factoryWorkflowExecutions.workflowId,
        workflowName: factoryWorkflows.name,
        projectId: factoryWorkflows.projectId,
        status: factoryWorkflowExecutions.status,
        startedAt: factoryWorkflowExecutions.createdAt,
      }).from(factoryWorkflowExecutions)
        .innerJoin(factoryWorkflows, eq(factoryWorkflows.id, factoryWorkflowExecutions.workflowId))
        .where(and(eq(factoryWorkflowExecutions.companyId, companyId), inArray(factoryWorkflowExecutions.status, [...LIVE_EXECUTION_STATUSES])))
        .orderBy(desc(factoryWorkflowExecutions.createdAt))
        .limit(20);
      const pendingApprovals = await db.select({
        id: approvals.id,
        title: sql<string | null>`${approvals.payload}->>'title'`,
        kind: sql<string>`case when ${approvals.payload} ? 'factorySpec' then 'specification' when ${approvals.payload} ? 'factoryDocument' then 'document' when ${approvals.payload} ? 'factoryTestPlan' then 'test_plan' when ${approvals.payload} ? 'factoryDecisions' then 'decisions' when ${approvals.payload} ? 'factorySecurityRisk' then 'security_risk' when ${approvals.payload} ? 'factoryDesign' then 'design' when ${approvals.payload} ? 'factoryRelease' then 'release' when ${approvals.payload} ? 'factoryProductionRelease' then 'production_release' when ${approvals.payload} ? 'factoryLearning' then 'lessons' else 'workflow' end`,
        createdAt: approvals.createdAt,
      }).from(approvals)
        .where(and(
          eq(approvals.companyId, companyId),
          eq(approvals.status, "pending"),
          sql`(${approvals.payload} ? 'factorySpec' or ${approvals.payload} ? 'factoryDocument' or ${approvals.payload} ? 'factoryTestPlan' or ${approvals.payload} ? 'factoryDecisions' or ${approvals.payload} ? 'factorySecurityRisk' or ${approvals.payload} ? 'factoryDesign' or ${approvals.payload} ? 'factoryRelease' or ${approvals.payload} ? 'factoryProductionRelease' or ${approvals.payload} ? 'factoryLearning' or ${approvals.payload} ? 'factoryWorkflow')`,
        ))
        .orderBy(desc(approvals.createdAt))
        .limit(20);

      const hireApprovals = [...new Map(hireRequests.map((row) => [row.id, row])).values()].map((row) => ({
        id: row.id, title: row.name ? `Hire ${row.name}` : "Hire an agent", kind: "hire", createdAt: row.createdAt,
      }));
      const allPending = [...pendingApprovals, ...hireApprovals]
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
        .slice(0, 20);

      return { projects: projectSummaries, liveRuns, pendingApprovals: allPending };
    },
  };
}
