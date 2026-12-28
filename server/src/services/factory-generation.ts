import { and, asc, desc, eq, inArray } from "drizzle-orm";
import {
  agents,
  approvals,
  factoryDecisions,
  factoryDecisionLogs,
  factoryGenerationJobs,
  factoryDesignBriefs,
  factorySecurityFindings,
  factoryProjectDocuments,
  factoryProjectIntakes,
  factoryProjectSpecs,
  factoryRequirements,
  factoryTestCases,
  factoryTestPlans,
  issues,
  projectAccessMembers,
  projects,
  type Db,
} from "@paperclipai/db";
import {
  FACTORY_DOCUMENT_DEFINITIONS,
  FACTORY_DOCUMENT_KINDS,
  FACTORY_GENERATION_DOCUMENT_KEYS,
  FACTORY_INTAKE_QUESTIONNAIRE,
  MAX_FACTORY_DESIGN_BRIEF_LENGTH,
  factoryRequirementKey,
  parseFactoryDecisionDraft,
  parseFactorySecurityReport,
  summarizeFactorySecurity,
  parseFactoryIntakeSpecDraft,
  parseFactoryTestPlanDraft,
  type FactoryDocumentKind,
  type FactoryDocumentStatus,
  type FactoryGenerationKind,
  type FactoryGenerationStatus,
  type FactoryRequirementBaselineEntry,
  type StartFactoryDecisionsGenerationInput,
  type StartFactoryDesignBriefGenerationInput,
  type StartFactorySecurityReviewInput,
  type StartFactoryIntakeSpecGenerationInput,
  type StartFactorySdlcGenerationInput,
  type StartFactoryTestPlanGenerationInput,
  type UpdateFactoryDocumentInput,
} from "@paperclipai/shared";
import { conflict, notFound, unprocessable } from "../errors.js";
import { logActivity, publishActivity, type ActivityPublication } from "./activity-log.js";
import { writeApprovalChange } from "./approval-work-notifications.js";
import { documentService } from "./documents.js";
import { queueIssueAssignmentWakeup, type IssueAssignmentWakeupDeps } from "./issue-assignment-wakeup.js";
import { issueService } from "./issues.js";
import { decisionsTaskDescription, designBriefTaskDescription, formatIntakeAnswers, formatRequirements, securityReviewTaskDescription, intakeSpecTaskDescription, sdlcDocsTaskDescription, testPlanTaskDescription } from "./factory-generation-prompts.js";
import { factorySupersedableDecisionKeys, replaceFactoryDraftDecisions } from "./factory-decisions.js";
import { importFactoryDesignBriefDraft } from "./factory-design.js";
import { replaceFactoryTestCases } from "./factory-testing.js";

/**
 * AI Software Factory — agent-drafted intake, specification and SDLC documents.
 *
 * A generation is a Paperclip task assigned to the chosen agent. The agent
 * writes its result to an issue document on that task and marks it done; the
 * next read of the project imports the document as a draft (under a row lock,
 * so exactly once). Drafts are never approved by agents: the specification,
 * SRD and SLD each go through a board approval, and only approved text is
 * handed to the delivery workflow.
 */

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type JobRow = typeof factoryGenerationJobs.$inferSelect;
type DocumentRow = typeof factoryProjectDocuments.$inferSelect;

export interface FactoryGenerationActor {
  userId: string | null;
}

export interface FactoryGenerationDeps {
  wakeup?: IssueAssignmentWakeupDeps["wakeup"];
}

const UNAVAILABLE_AGENT_STATUSES = new Set(["terminated", "pending_approval"]);
const EDITABLE_DOCUMENT_STATUSES: ReadonlySet<FactoryDocumentStatus> = new Set(["draft", "approved", "changes_requested"]);

function actorFields(actor: FactoryGenerationActor) {
  return { actorType: "user" as const, actorId: actor.userId ?? "board", responsibleUserIdOverride: actor.userId };
}

function documentKindLabel(kind: FactoryDocumentKind) {
  return kind.toUpperCase();
}

export function factoryGenerationService(db: Db, deps: FactoryGenerationDeps = {}) {
  const issuesSvc = issueService(db);
  const documentsSvc = documentService(db);

  async function requireProject(companyId: string, projectId: string) {
    const [project] = await db.select({ id: projects.id, name: projects.name, visibility: projects.visibility, archivedAt: projects.archivedAt })
      .from(projects)
      .where(and(eq(projects.companyId, companyId), eq(projects.id, projectId)));
    if (!project) throw notFound("Project not found");
    return project;
  }

  /** The drafting agent must exist, be usable and be able to read the project's tasks. */
  async function requireDraftingAgent(companyId: string, project: { id: string; visibility: string }, agentId: string) {
    const [agent] = await db.select({ id: agents.id, name: agents.name, status: agents.status })
      .from(agents)
      .where(and(eq(agents.companyId, companyId), eq(agents.id, agentId)));
    if (!agent) throw unprocessable("Choose an agent from this company.");
    if (UNAVAILABLE_AGENT_STATUSES.has(agent.status)) throw unprocessable(`${agent.name} cannot take work right now (${agent.status.replace("_", " ")}).`);
    if (project.visibility === "private") {
      const [member] = await db.select({ id: projectAccessMembers.id }).from(projectAccessMembers).where(and(
        eq(projectAccessMembers.companyId, companyId),
        eq(projectAccessMembers.projectId, project.id),
        eq(projectAccessMembers.subjectType, "agent"),
        eq(projectAccessMembers.subjectId, agent.id),
      ));
      if (!member) {
        throw unprocessable(`This project is private and ${agent.name} is not one of its access members. Add the agent to the project's access list, or make the project open.`, { code: "agent_not_project_member" });
      }
    }
    return agent;
  }

  async function wake(issue: { id: string; assigneeAgentId: string | null; status: string }, actor: FactoryGenerationActor) {
    if (!deps.wakeup) return;
    void queueIssueAssignmentWakeup({
      heartbeat: { wakeup: deps.wakeup },
      issue,
      reason: "issue_assigned",
      mutation: "create",
      contextSource: "factory_generation.dispatch",
      requestedByActorType: "user",
      requestedByActorId: actor.userId ?? "board",
    });
  }

  /** Creates the drafting task and the job row in one transaction. */
  async function dispatch(input: {
    companyId: string;
    projectId: string;
    kind: FactoryGenerationKind;
    agentId: string;
    title: string;
    description: string;
    feedback: string | null;
    actor: FactoryGenerationActor;
    prepare?: (tx: Tx) => Promise<void>;
  }) {
    const publications: ActivityPublication[] = [];
    const { job, issue } = await db.transaction(async (tx) => {
      const [running] = await tx.select({ id: factoryGenerationJobs.id }).from(factoryGenerationJobs).where(and(
        eq(factoryGenerationJobs.companyId, input.companyId),
        eq(factoryGenerationJobs.projectId, input.projectId),
        eq(factoryGenerationJobs.kind, input.kind),
        eq(factoryGenerationJobs.status, "running"),
      ));
      if (running) throw conflict("A draft is already being generated for this project. Wait for it, or cancel its task.");
      await input.prepare?.(tx);
      const issue = await issuesSvc.create(input.companyId, {
        title: input.title,
        description: input.description,
        status: "todo",
        priority: "high",
        projectId: input.projectId,
        assigneeAgentId: input.agentId,
        createdByUserId: input.actor.userId,
      }, tx);
      const [job] = await tx.insert(factoryGenerationJobs).values({
        companyId: input.companyId,
        projectId: input.projectId,
        kind: input.kind,
        issueId: issue.id,
        agentId: input.agentId,
        feedback: input.feedback,
        createdByUserId: input.actor.userId,
      }).returning();
      await logActivity(tx as unknown as Db, {
        companyId: input.companyId, ...actorFields(input.actor), action: "factory_generation.started", entityType: "project", entityId: input.projectId,
        details: { jobId: job!.id, kind: input.kind, issueId: issue.id, agentId: input.agentId },
      }, publications);
      return { job: job!, issue };
    });
    for (const publication of publications) publishActivity(publication);
    await wake({ id: issue.id, assigneeAgentId: issue.assigneeAgentId ?? null, status: issue.status }, input.actor);
    return job;
  }

  // -------------------------------------------------------------------------
  // Import of finished drafts
  // -------------------------------------------------------------------------

  async function finishJob(tx: Tx, job: JobRow, status: FactoryGenerationStatus, fields: { error?: string | null; warnings?: string[]; result?: Record<string, unknown> }, publications: ActivityPublication[]) {
    await tx.update(factoryGenerationJobs).set({
      status,
      error: fields.error ?? null,
      warnings: fields.warnings ?? [],
      result: fields.result ?? null,
      finishedAt: new Date(),
    }).where(eq(factoryGenerationJobs.id, job.id));
    await logActivity(tx as unknown as Db, {
      companyId: job.companyId, actorType: "system", actorId: "factory-generation", action: `factory_generation.${status}`,
      entityType: "project", entityId: job.projectId,
      details: { jobId: job.id, kind: job.kind, issueId: job.issueId, ...(fields.error ? { error: fields.error } : {}), ...(fields.result ?? {}) },
    }, publications);
  }

  async function importIntakeSpec(tx: Tx, job: JobRow, publications: ActivityPublication[]) {
    const document = await documentsSvc.getIssueDocumentByKey(job.issueId!, FACTORY_GENERATION_DOCUMENT_KEYS.intake_spec);
    if (!document?.body?.trim()) {
      return finishJob(tx, job, "failed", { error: `The agent finished without writing the "${FACTORY_GENERATION_DOCUMENT_KEYS.intake_spec}" document.` }, publications);
    }
    let draft;
    try {
      draft = parseFactoryIntakeSpecDraft(document.body);
    } catch (error) {
      return finishJob(tx, job, "failed", { error: error instanceof Error ? error.message : "The draft could not be read." }, publications);
    }
    await tx.insert(factoryProjectSpecs).values({ companyId: job.companyId, projectId: job.projectId }).onConflictDoNothing();
    const [spec] = await tx.select().from(factoryProjectSpecs)
      .where(and(eq(factoryProjectSpecs.companyId, job.companyId), eq(factoryProjectSpecs.projectId, job.projectId)))
      .for("update");
    if (spec!.status === "in_review") {
      return finishJob(tx, job, "failed", { error: "The specification went into review while the draft was being written, so the draft was not imported. Generate again after the decision.", warnings: draft.warnings }, publications);
    }
    const now = new Date();
    const [intake] = await tx.select().from(factoryProjectIntakes)
      .where(and(eq(factoryProjectIntakes.companyId, job.companyId), eq(factoryProjectIntakes.projectId, job.projectId)))
      .for("update");
    // The agent's answers win; human answers it left out are kept.
    const answers = { ...(intake?.answers ?? {}), ...draft.answers };
    if (intake) {
      await tx.update(factoryProjectIntakes).set({ answers, status: "draft", updatedAt: now }).where(eq(factoryProjectIntakes.id, intake.id));
    } else {
      await tx.insert(factoryProjectIntakes).values({ companyId: job.companyId, projectId: job.projectId, questionnaireVersion: FACTORY_INTAKE_QUESTIONNAIRE.version, answers });
    }
    let requirementCount = 0;
    if (draft.requirements.length > 0) {
      // A new draft replaces the requirement set; keys keep counting up, so a
      // reviewer never sees a reused REQ key. The approved baseline is kept on the spec.
      await tx.delete(factoryRequirements)
        .where(and(eq(factoryRequirements.companyId, job.companyId), eq(factoryRequirements.projectId, job.projectId)));
      let number = spec!.nextRequirementNumber;
      await tx.insert(factoryRequirements).values(draft.requirements.map((requirement) => {
        const row = { companyId: job.companyId, projectId: job.projectId, number, key: factoryRequirementKey(number), ...requirement };
        number += 1;
        return row;
      }));
      requirementCount = draft.requirements.length;
      await tx.update(factoryProjectSpecs).set({ nextRequirementNumber: number, status: "draft", updatedAt: now })
        .where(eq(factoryProjectSpecs.id, spec!.id));
    }
    return finishJob(tx, job, "imported", {
      warnings: draft.warnings,
      result: { answerCount: Object.keys(draft.answers).length, requirementCount },
    }, publications);
  }

  async function importSdlcDocs(tx: Tx, job: JobRow, publications: ActivityPublication[]) {
    const imported: FactoryDocumentKind[] = [];
    const warnings: string[] = [];
    for (const kind of FACTORY_DOCUMENT_KINDS) {
      const document = await documentsSvc.getIssueDocumentByKey(job.issueId!, FACTORY_GENERATION_DOCUMENT_KEYS[kind]);
      const body = document?.body?.trim();
      if (!body) {
        warnings.push(`The agent did not write the ${documentKindLabel(kind)} ("${FACTORY_GENERATION_DOCUMENT_KEYS[kind]}" document).`);
        continue;
      }
      const row = await documentRow(tx, job.companyId, job.projectId, kind, true);
      if (row.status === "in_review") {
        warnings.push(`The ${documentKindLabel(kind)} is in review, so its new draft was not imported.`);
        continue;
      }
      await tx.update(factoryProjectDocuments).set({
        body: body.slice(0, 200_000),
        status: "draft",
        version: row.version + 1,
        generatedByJobId: job.id,
        reviewNote: null,
        updatedAt: new Date(),
      }).where(eq(factoryProjectDocuments.id, row.id));
      imported.push(kind);
    }
    if (imported.length === 0) return finishJob(tx, job, "failed", { error: warnings.join(" "), warnings }, publications);
    return finishJob(tx, job, "imported", { warnings, result: { documents: imported } }, publications);
  }

  async function importTestPlan(tx: Tx, job: JobRow, publications: ActivityPublication[]) {
    const document = await documentsSvc.getIssueDocumentByKey(job.issueId!, FACTORY_GENERATION_DOCUMENT_KEYS.test_plan);
    if (!document?.body?.trim()) {
      return finishJob(tx, job, "failed", { error: `The agent finished without writing the "${FACTORY_GENERATION_DOCUMENT_KEYS.test_plan}" document.` }, publications);
    }
    const [spec] = await tx.select({ approvedBaseline: factoryProjectSpecs.approvedBaseline }).from(factoryProjectSpecs)
      .where(and(eq(factoryProjectSpecs.companyId, job.companyId), eq(factoryProjectSpecs.projectId, job.projectId)));
    const known = new Set((spec?.approvedBaseline ?? []).map((entry) => entry.key));
    let draft;
    try {
      draft = parseFactoryTestPlanDraft(document.body, known);
    } catch (error) {
      return finishJob(tx, job, "failed", { error: error instanceof Error ? error.message : "The test plan could not be read." }, publications);
    }
    const [plan] = await tx.select({ status: factoryTestPlans.status }).from(factoryTestPlans)
      .where(and(eq(factoryTestPlans.companyId, job.companyId), eq(factoryTestPlans.projectId, job.projectId)));
    if (plan?.status === "in_review") {
      return finishJob(tx, job, "failed", { error: "The test plan went into review while the draft was being written, so the draft was not imported.", warnings: draft.warnings }, publications);
    }
    if (draft.testCases.length === 0) {
      return finishJob(tx, job, "failed", { error: "The draft has no usable test cases.", warnings: draft.warnings }, publications);
    }
    const testCaseCount = await replaceFactoryTestCases(tx, job.companyId, job.projectId, draft.testCases);
    return finishJob(tx, job, "imported", { warnings: draft.warnings, result: { testCaseCount } }, publications);
  }

  async function importDecisions(tx: Tx, job: JobRow, publications: ActivityPublication[]) {
    const key = FACTORY_GENERATION_DOCUMENT_KEYS.decisions;
    const document = await documentsSvc.getIssueDocumentByKey(job.issueId!, key);
    if (!document?.body?.trim()) {
      return finishJob(tx, job, "failed", { error: `The agent finished without writing the "${key}" document.` }, publications);
    }
    const [spec] = await tx.select({ approvedBaseline: factoryProjectSpecs.approvedBaseline }).from(factoryProjectSpecs)
      .where(and(eq(factoryProjectSpecs.companyId, job.companyId), eq(factoryProjectSpecs.projectId, job.projectId)));
    const known = new Set((spec?.approvedBaseline ?? []).map((entry) => entry.key));
    const [log] = await tx.select({ status: factoryDecisionLogs.status }).from(factoryDecisionLogs)
      .where(and(eq(factoryDecisionLogs.companyId, job.companyId), eq(factoryDecisionLogs.projectId, job.projectId)));
    if (log?.status === "in_review") {
      return finishJob(tx, job, "failed", { error: "The decision log went into review while the draft was being written, so the draft was not imported." }, publications);
    }
    // Drafts are replaced by the import, so only approved decisions limit what may be superseded.
    const approved = await tx.select().from(factoryDecisions).where(and(
      eq(factoryDecisions.companyId, job.companyId), eq(factoryDecisions.projectId, job.projectId), eq(factoryDecisions.status, "approved"),
    ));
    let draft;
    try {
      draft = parseFactoryDecisionDraft(document.body, known, factorySupersedableDecisionKeys(approved));
    } catch (error) {
      return finishJob(tx, job, "failed", { error: error instanceof Error ? error.message : "The decisions could not be read." }, publications);
    }
    if (draft.decisions.length === 0) {
      return finishJob(tx, job, "failed", { error: "The draft has no usable decisions.", warnings: draft.warnings }, publications);
    }
    const decisionCount = await replaceFactoryDraftDecisions(tx, job.companyId, job.projectId, draft.decisions);
    return finishJob(tx, job, "imported", { warnings: draft.warnings, result: { decisionCount } }, publications);
  }

  /**
   * A security review's findings are imported by the security register, which
   * reads every task's `security-findings` document; the job only records that
   * the review delivered a readable report.
   */
  async function importSecurityReview(tx: Tx, job: JobRow, publications: ActivityPublication[]) {
    const key = FACTORY_GENERATION_DOCUMENT_KEYS.security_review;
    const document = await documentsSvc.getIssueDocumentByKey(job.issueId!, key);
    if (!document?.body?.trim()) {
      return finishJob(tx, job, "failed", { error: `The agent finished without writing the "${key}" document.` }, publications);
    }
    const known = await tx.select({ key: factorySecurityFindings.key }).from(factorySecurityFindings)
      .where(and(eq(factorySecurityFindings.companyId, job.companyId), eq(factorySecurityFindings.projectId, job.projectId)));
    let report;
    try {
      // Requirement keys do not matter for counting entries.
      report = parseFactorySecurityReport(document.body, new Set(known.map((row) => row.key)), new Set());
    } catch (error) {
      return finishJob(tx, job, "failed", { error: error instanceof Error ? error.message : "The security report could not be read." }, publications);
    }
    const findingCount = report.reports.filter((entry) => entry.kind === "new").length;
    return finishJob(tx, job, "imported", { result: { findingCount } }, publications);
  }

  async function importDesignBrief(tx: Tx, job: JobRow, publications: ActivityPublication[]) {
    const key = FACTORY_GENERATION_DOCUMENT_KEYS.design_brief;
    const document = await documentsSvc.getIssueDocumentByKey(job.issueId!, key);
    const body = document?.body?.trim();
    if (!body) {
      return finishJob(tx, job, "failed", { error: `The agent finished without writing the "${key}" document.` }, publications);
    }
    const [brief] = await tx.select({ status: factoryDesignBriefs.status }).from(factoryDesignBriefs)
      .where(and(eq(factoryDesignBriefs.companyId, job.companyId), eq(factoryDesignBriefs.projectId, job.projectId)));
    if (brief?.status === "in_review") {
      return finishJob(tx, job, "failed", { error: "The design went into review while the brief was being written, so the draft was not imported." }, publications);
    }
    const version = await importFactoryDesignBriefDraft(tx, job.companyId, job.projectId, body.slice(0, MAX_FACTORY_DESIGN_BRIEF_LENGTH), job.id);
    return finishJob(tx, job, "imported", { result: { version } }, publications);
  }

  /** Imports or closes the project's running jobs whose task has finished. */
  async function reconcileJobs(companyId: string, projectId: string) {
    const running = await db.select({ id: factoryGenerationJobs.id }).from(factoryGenerationJobs).where(and(
      eq(factoryGenerationJobs.companyId, companyId),
      eq(factoryGenerationJobs.projectId, projectId),
      eq(factoryGenerationJobs.status, "running"),
    ));
    for (const { id } of running) {
      const publications: ActivityPublication[] = [];
      await db.transaction(async (tx) => {
        const [job] = await tx.select().from(factoryGenerationJobs).where(eq(factoryGenerationJobs.id, id)).for("update");
        if (!job || job.status !== "running") return;
        if (!job.issueId) return finishJob(tx, job, "cancelled", { error: "The drafting task was deleted." }, publications);
        const [issue] = await tx.select({ status: issues.status }).from(issues)
          .where(and(eq(issues.companyId, companyId), eq(issues.id, job.issueId)));
        if (!issue) return finishJob(tx, job, "cancelled", { error: "The drafting task was deleted." }, publications);
        if (issue.status === "cancelled") return finishJob(tx, job, "cancelled", { error: "The drafting task was cancelled." }, publications);
        if (issue.status !== "done") return;
        if (job.kind === "intake_spec") await importIntakeSpec(tx, job, publications);
        else if (job.kind === "sdlc_docs") await importSdlcDocs(tx, job, publications);
        else if (job.kind === "test_plan") await importTestPlan(tx, job, publications);
        else if (job.kind === "decisions") await importDecisions(tx, job, publications);
        else if (job.kind === "security_review") await importSecurityReview(tx, job, publications);
        else await importDesignBrief(tx, job, publications);
      });
      for (const publication of publications) publishActivity(publication);
    }
  }

  async function latestJobs(companyId: string, projectId: string) {
    await reconcileJobs(companyId, projectId);
    const rows = await db.select({
      job: factoryGenerationJobs,
      issueIdentifier: issues.identifier,
      issueStatus: issues.status,
      agentName: agents.name,
    }).from(factoryGenerationJobs)
      .leftJoin(issues, eq(issues.id, factoryGenerationJobs.issueId))
      .leftJoin(agents, eq(agents.id, factoryGenerationJobs.agentId))
      .where(and(eq(factoryGenerationJobs.companyId, companyId), eq(factoryGenerationJobs.projectId, projectId)))
      .orderBy(desc(factoryGenerationJobs.createdAt))
      .limit(20);
    const latest = (kind: FactoryGenerationKind) => {
      const row = rows.find((item) => item.job.kind === kind);
      return row ? { ...row.job, issueIdentifier: row.issueIdentifier, issueStatus: row.issueStatus, agentName: row.agentName } : null;
    };
    return { intake_spec: latest("intake_spec"), sdlc_docs: latest("sdlc_docs"), test_plan: latest("test_plan"), decisions: latest("decisions"), security_review: latest("security_review"), design_brief: latest("design_brief") };
  }

  // -------------------------------------------------------------------------
  // SRD and SLD documents
  // -------------------------------------------------------------------------

  async function documentRow(tx: Tx, companyId: string, projectId: string, kind: FactoryDocumentKind, lock = false): Promise<DocumentRow> {
    await tx.insert(factoryProjectDocuments).values({ companyId, projectId, kind }).onConflictDoNothing();
    const query = tx.select().from(factoryProjectDocuments).where(and(
      eq(factoryProjectDocuments.companyId, companyId),
      eq(factoryProjectDocuments.projectId, projectId),
      eq(factoryProjectDocuments.kind, kind),
    ));
    const [row] = lock ? await query.for("update") : await query;
    if (!row) throw new Error("Factory document row missing after upsert");
    return row;
  }

  /** Applies decided document approvals; same rules as the specification. */
  async function reconcileDocuments(companyId: string, projectId: string) {
    const publications: ActivityPublication[] = [];
    await db.transaction(async (tx) => {
      const rows = await tx.select().from(factoryProjectDocuments).where(and(
        eq(factoryProjectDocuments.companyId, companyId),
        eq(factoryProjectDocuments.projectId, projectId),
        eq(factoryProjectDocuments.status, "in_review"),
      )).for("update");
      for (const row of rows) {
        if (!row.approvalId) continue;
        const [approval] = await tx.select({ status: approvals.status, decisionNote: approvals.decisionNote, decidedByUserId: approvals.decidedByUserId })
          .from(approvals).where(and(eq(approvals.companyId, companyId), eq(approvals.id, row.approvalId)));
        if (!approval || approval.status === "pending") continue;
        const now = new Date();
        const system = { actorType: "system" as const, actorId: "factory-documents", responsibleUserIdOverride: approval.decidedByUserId };
        if (approval.status === "approved") {
          await tx.update(factoryProjectDocuments).set({
            status: "approved", approvedVersion: row.version, approvedBody: row.body, approvedAt: now, reviewNote: approval.decisionNote, updatedAt: now,
          }).where(eq(factoryProjectDocuments.id, row.id));
          await logActivity(tx as unknown as Db, {
            companyId, ...system, action: "factory_document.approved", entityType: "project", entityId: projectId,
            details: { kind: row.kind, version: row.version, approvalId: row.approvalId },
          }, publications);
        } else {
          const status: FactoryDocumentStatus = approval.status === "cancelled" ? "draft" : "changes_requested";
          await tx.update(factoryProjectDocuments).set({ status, reviewNote: approval.decisionNote, updatedAt: now })
            .where(eq(factoryProjectDocuments.id, row.id));
          await logActivity(tx as unknown as Db, {
            companyId, ...system, action: status === "draft" ? "factory_document.review_cancelled" : "factory_document.changes_requested",
            entityType: "project", entityId: projectId, details: { kind: row.kind, approvalId: row.approvalId, approvalStatus: approval.status },
          }, publications);
        }
      }
    });
    for (const publication of publications) publishActivity(publication);
  }

  async function readDocuments(companyId: string, projectId: string) {
    await requireProject(companyId, projectId);
    await reconcileDocuments(companyId, projectId);
    const rows = await db.select().from(factoryProjectDocuments)
      .where(and(eq(factoryProjectDocuments.companyId, companyId), eq(factoryProjectDocuments.projectId, projectId)));
    const approvalIds = rows.map((row) => row.approvalId).filter((id): id is string => Boolean(id));
    const approvalRows = approvalIds.length > 0
      ? await db.select({ id: approvals.id, status: approvals.status, decidedAt: approvals.decidedAt }).from(approvals)
        .where(and(eq(approvals.companyId, companyId), inArray(approvals.id, approvalIds)))
      : [];
    return FACTORY_DOCUMENT_KINDS.map((kind) => {
      const row = rows.find((item) => item.kind === kind);
      const approval = row?.approvalId ? approvalRows.find((item) => item.id === row.approvalId) ?? null : null;
      return {
        kind,
        title: FACTORY_DOCUMENT_DEFINITIONS[kind].title,
        summary: FACTORY_DOCUMENT_DEFINITIONS[kind].summary,
        body: row?.body ?? "",
        status: (row?.status ?? "draft") as FactoryDocumentStatus,
        version: row?.version ?? 0,
        approvalId: row?.approvalId ?? null,
        approval,
        reviewNote: row?.reviewNote ?? null,
        approvedVersion: row?.approvedVersion ?? 0,
        approvedAt: row?.approvedAt ?? null,
        updatedAt: row?.updatedAt ?? null,
      };
    });
  }

  async function readSpecState(companyId: string, projectId: string) {
    const [intake] = await db.select().from(factoryProjectIntakes)
      .where(and(eq(factoryProjectIntakes.companyId, companyId), eq(factoryProjectIntakes.projectId, projectId)));
    const [spec] = await db.select().from(factoryProjectSpecs)
      .where(and(eq(factoryProjectSpecs.companyId, companyId), eq(factoryProjectSpecs.projectId, projectId)));
    return { intake: intake ?? null, spec: spec ?? null };
  }

  /** Whether the approved document pack is complete, and the versions it holds. */
  async function handoff(companyId: string, projectId: string) {
    await reconcileDocuments(companyId, projectId);
    const { spec } = await readSpecState(companyId, projectId);
    const rows = await db.select().from(factoryProjectDocuments)
      .where(and(eq(factoryProjectDocuments.companyId, companyId), eq(factoryProjectDocuments.projectId, projectId)));
    const [testPlan] = await db.select({ baselineVersion: factoryTestPlans.baselineVersion }).from(factoryTestPlans)
      .where(and(eq(factoryTestPlans.companyId, companyId), eq(factoryTestPlans.projectId, projectId)));
    const [decisionLog] = await db.select({ baselineVersion: factoryDecisionLogs.baselineVersion }).from(factoryDecisionLogs)
      .where(and(eq(factoryDecisionLogs.companyId, companyId), eq(factoryDecisionLogs.projectId, projectId)));
    const [design] = await db.select({ approvedVersion: factoryDesignBriefs.approvedVersion }).from(factoryDesignBriefs)
      .where(and(eq(factoryDesignBriefs.companyId, companyId), eq(factoryDesignBriefs.projectId, projectId)));
    const findings = await db.select({ severity: factorySecurityFindings.severity, status: factorySecurityFindings.status }).from(factorySecurityFindings)
      .where(and(eq(factorySecurityFindings.companyId, companyId), eq(factorySecurityFindings.projectId, projectId)));
    const doc = (kind: FactoryDocumentKind) => rows.find((row) => row.kind === kind) ?? null;
    const missing: string[] = [];
    if (!spec || spec.baselineVersion === 0) missing.push("Approve the specification");
    for (const kind of FACTORY_DOCUMENT_KINDS) {
      if (!doc(kind)?.approvedVersion) missing.push(`Approve the ${documentKindLabel(kind)}`);
    }
    return {
      ready: missing.length === 0,
      missing,
      baselineVersion: spec?.baselineVersion ?? 0,
      srdVersion: doc("srd")?.approvedVersion ?? 0,
      sldVersion: doc("sld")?.approvedVersion ?? 0,
      // Optional: the run hands over the approved test plan when there is one.
      testPlanVersion: testPlan?.baselineVersion ?? 0,
      // Optional too: architecture decisions in force, when the log has been approved.
      decisionsVersion: decisionLog?.baselineVersion ?? 0,
      // Optional: the approved design brief and artifact versions.
      designVersion: design?.approvedVersion ?? 0,
      // Advisory: unresolved critical and high findings do not stop a run, but they block a release.
      securityBlocking: summarizeFactorySecurity(findings).blocking,
      // Approved text only: drafts edited after approval are never handed off.
      pack: {
        srd: doc("srd")?.approvedBody ?? null,
        sld: doc("sld")?.approvedBody ?? null,
        requirements: spec?.approvedBaseline ? formatRequirements(spec.approvedBaseline as FactoryRequirementBaselineEntry[]) : null,
      },
    };
  }

  return {
    reconcileJobs,
    latestJobs,
    readDocuments,
    reconcileDocuments,
    handoff,

    async startIntakeSpec(companyId: string, projectId: string, actor: FactoryGenerationActor, input: StartFactoryIntakeSpecGenerationInput) {
      const project = await requireProject(companyId, projectId);
      if (project.archivedAt) throw conflict("This project is archived.");
      await requireDraftingAgent(companyId, project, input.agentId);
      const { intake, spec } = await readSpecState(companyId, projectId);
      if (spec?.status === "in_review") throw conflict("The specification is in review. Wait for the decision before generating a new draft.");
      const currentRequirements = await db.select().from(factoryRequirements)
        .where(and(eq(factoryRequirements.companyId, companyId), eq(factoryRequirements.projectId, projectId)))
        .orderBy(asc(factoryRequirements.number));
      return dispatch({
        companyId, projectId, kind: "intake_spec", agentId: input.agentId, actor,
        feedback: input.feedback ?? null,
        title: `Draft intake and specification: ${project.name}`,
        description: intakeSpecTaskDescription({
          projectName: project.name,
          brief: input.brief,
          feedback: input.feedback,
          currentAnswers: intake?.answers ?? {},
          currentRequirements,
        }),
        prepare: async (tx) => {
          const now = new Date();
          await tx.insert(factoryProjectIntakes).values({
            companyId, projectId, questionnaireVersion: FACTORY_INTAKE_QUESTIONNAIRE.version, brief: input.brief, updatedByUserId: actor.userId,
          }).onConflictDoUpdate({
            target: [factoryProjectIntakes.companyId, factoryProjectIntakes.projectId],
            set: { brief: input.brief, updatedByUserId: actor.userId, updatedAt: now },
          });
        },
      });
    },

    async startSdlcDocs(companyId: string, projectId: string, actor: FactoryGenerationActor, input: StartFactorySdlcGenerationInput) {
      const project = await requireProject(companyId, projectId);
      if (project.archivedAt) throw conflict("This project is archived.");
      await requireDraftingAgent(companyId, project, input.agentId);
      const { intake, spec } = await readSpecState(companyId, projectId);
      if (!spec || spec.baselineVersion === 0 || !spec.approvedBaseline) {
        throw conflict("Approve the specification before generating the SRD and SLD.");
      }
      const documents = await readDocuments(companyId, projectId);
      if (documents.some((document) => document.status === "in_review")) {
        throw conflict("A document is in review. Wait for the decision before generating new drafts.");
      }
      return dispatch({
        companyId, projectId, kind: "sdlc_docs", agentId: input.agentId, actor,
        feedback: input.feedback ?? null,
        title: `Write SRD and SLD: ${project.name}`,
        description: sdlcDocsTaskDescription({
          projectName: project.name,
          brief: intake?.brief ?? null,
          answers: intake?.answers ?? {},
          baseline: spec.approvedBaseline,
          baselineVersion: spec.baselineVersion,
          feedback: input.feedback,
          current: Object.fromEntries(documents.map((document) => [document.kind, document.body])),
        }),
      });
    },

    async startTestPlan(companyId: string, projectId: string, actor: FactoryGenerationActor, input: StartFactoryTestPlanGenerationInput) {
      const project = await requireProject(companyId, projectId);
      if (project.archivedAt) throw conflict("This project is archived.");
      await requireDraftingAgent(companyId, project, input.agentId);
      const { spec } = await readSpecState(companyId, projectId);
      if (!spec || spec.baselineVersion === 0 || !spec.approvedBaseline) {
        throw conflict("Approve the specification before generating the test plan.");
      }
      const [plan] = await db.select({ status: factoryTestPlans.status }).from(factoryTestPlans)
        .where(and(eq(factoryTestPlans.companyId, companyId), eq(factoryTestPlans.projectId, projectId)));
      if (plan?.status === "in_review") throw conflict("The test plan is in review. Wait for the decision before generating a new draft.");
      const [srd] = await db.select({ approvedBody: factoryProjectDocuments.approvedBody }).from(factoryProjectDocuments).where(and(
        eq(factoryProjectDocuments.companyId, companyId), eq(factoryProjectDocuments.projectId, projectId), eq(factoryProjectDocuments.kind, "srd"),
      ));
      const current = await db.select().from(factoryTestCases)
        .where(and(eq(factoryTestCases.companyId, companyId), eq(factoryTestCases.projectId, projectId)))
        .orderBy(asc(factoryTestCases.number));
      return dispatch({
        companyId, projectId, kind: "test_plan", agentId: input.agentId, actor,
        feedback: input.feedback ?? null,
        title: `Write the test plan: ${project.name}`,
        description: testPlanTaskDescription({
          projectName: project.name,
          baseline: spec.approvedBaseline,
          baselineVersion: spec.baselineVersion,
          srd: srd?.approvedBody ?? null,
          current,
          feedback: input.feedback,
        }),
      });
    },

    async startDecisions(companyId: string, projectId: string, actor: FactoryGenerationActor, input: StartFactoryDecisionsGenerationInput) {
      const project = await requireProject(companyId, projectId);
      if (project.archivedAt) throw conflict("This project is archived.");
      await requireDraftingAgent(companyId, project, input.agentId);
      const { spec } = await readSpecState(companyId, projectId);
      if (!spec || spec.baselineVersion === 0 || !spec.approvedBaseline) {
        throw conflict("Approve the specification before generating decisions.");
      }
      const [sld] = await db.select({ approvedBody: factoryProjectDocuments.approvedBody }).from(factoryProjectDocuments).where(and(
        eq(factoryProjectDocuments.companyId, companyId), eq(factoryProjectDocuments.projectId, projectId), eq(factoryProjectDocuments.kind, "sld"),
      ));
      if (!sld?.approvedBody) throw conflict("Approve the SLD before generating decisions: they are drawn from its architecture.");
      const [log] = await db.select({ status: factoryDecisionLogs.status }).from(factoryDecisionLogs)
        .where(and(eq(factoryDecisionLogs.companyId, companyId), eq(factoryDecisionLogs.projectId, projectId)));
      if (log?.status === "in_review") throw conflict("The decision log is in review. Wait for the decision before generating a new draft.");
      const rows = await db.select().from(factoryDecisions)
        .where(and(eq(factoryDecisions.companyId, companyId), eq(factoryDecisions.projectId, projectId)))
        .orderBy(asc(factoryDecisions.number));
      return dispatch({
        companyId, projectId, kind: "decisions", agentId: input.agentId, actor,
        feedback: input.feedback ?? null,
        title: `Record architecture decisions: ${project.name}`,
        description: decisionsTaskDescription({
          projectName: project.name,
          baseline: spec.approvedBaseline,
          baselineVersion: spec.baselineVersion,
          sld: sld.approvedBody,
          inForce: rows.filter((row) => row.status === "approved"),
          drafts: rows.filter((row) => row.status === "draft"),
          feedback: input.feedback,
        }),
      });
    },

    async startSecurityReview(companyId: string, projectId: string, actor: FactoryGenerationActor, input: StartFactorySecurityReviewInput) {
      const project = await requireProject(companyId, projectId);
      if (project.archivedAt) throw conflict("This project is archived.");
      await requireDraftingAgent(companyId, project, input.agentId);
      const { spec } = await readSpecState(companyId, projectId);
      if (!spec || spec.baselineVersion === 0 || !spec.approvedBaseline) {
        throw conflict("Approve the specification before running a security review.");
      }
      const docs = await db.select({ kind: factoryProjectDocuments.kind, approvedBody: factoryProjectDocuments.approvedBody }).from(factoryProjectDocuments)
        .where(and(eq(factoryProjectDocuments.companyId, companyId), eq(factoryProjectDocuments.projectId, projectId)));
      const sld = docs.find((doc) => doc.kind === "sld")?.approvedBody;
      if (!sld) throw conflict("Approve the SLD before running a security review: the review threat-models its design.");
      const inForce = await db.select().from(factoryDecisions).where(and(
        eq(factoryDecisions.companyId, companyId), eq(factoryDecisions.projectId, projectId), eq(factoryDecisions.status, "approved"),
      )).orderBy(asc(factoryDecisions.number));
      const findings = await db.select().from(factorySecurityFindings)
        .where(and(eq(factorySecurityFindings.companyId, companyId), eq(factorySecurityFindings.projectId, projectId)))
        .orderBy(asc(factorySecurityFindings.number));
      return dispatch({
        companyId, projectId, kind: "security_review", agentId: input.agentId, actor,
        feedback: input.feedback ?? null,
        title: `Security review: ${project.name}`,
        description: securityReviewTaskDescription({
          projectName: project.name,
          baseline: spec.approvedBaseline,
          baselineVersion: spec.baselineVersion,
          srd: docs.find((doc) => doc.kind === "srd")?.approvedBody ?? null,
          sld,
          decisions: inForce,
          findings,
          feedback: input.feedback,
        }),
      });
    },

    async startDesignBrief(companyId: string, projectId: string, actor: FactoryGenerationActor, input: StartFactoryDesignBriefGenerationInput) {
      const project = await requireProject(companyId, projectId);
      if (project.archivedAt) throw conflict("This project is archived.");
      await requireDraftingAgent(companyId, project, input.agentId);
      const { spec } = await readSpecState(companyId, projectId);
      if (!spec || spec.baselineVersion === 0 || !spec.approvedBaseline) {
        throw conflict("Approve the specification before drafting the design brief.");
      }
      const [brief] = await db.select({ status: factoryDesignBriefs.status, body: factoryDesignBriefs.body }).from(factoryDesignBriefs)
        .where(and(eq(factoryDesignBriefs.companyId, companyId), eq(factoryDesignBriefs.projectId, projectId)));
      if (brief?.status === "in_review") throw conflict("The design is in review. Wait for the decision before drafting again.");
      const [intake] = await db.select({ answers: factoryProjectIntakes.answers }).from(factoryProjectIntakes)
        .where(and(eq(factoryProjectIntakes.companyId, companyId), eq(factoryProjectIntakes.projectId, projectId)));
      const [srd] = await db.select({ approvedBody: factoryProjectDocuments.approvedBody }).from(factoryProjectDocuments).where(and(
        eq(factoryProjectDocuments.companyId, companyId), eq(factoryProjectDocuments.projectId, projectId), eq(factoryProjectDocuments.kind, "srd"),
      ));
      return dispatch({
        companyId, projectId, kind: "design_brief", agentId: input.agentId, actor,
        feedback: input.feedback ?? null,
        title: `Write the design brief: ${project.name}`,
        description: designBriefTaskDescription({
          projectName: project.name,
          answers: formatIntakeAnswers(intake?.answers ?? {}),
          baseline: spec.approvedBaseline,
          baselineVersion: spec.baselineVersion,
          srd: srd?.approvedBody ?? null,
          current: brief?.body ?? null,
          feedback: input.feedback,
        }),
      });
    },

    async updateDocument(companyId: string, projectId: string, kind: FactoryDocumentKind, actor: FactoryGenerationActor, input: UpdateFactoryDocumentInput) {
      await requireProject(companyId, projectId);
      const publications: ActivityPublication[] = [];
      await db.transaction(async (tx) => {
        const row = await documentRow(tx, companyId, projectId, kind, true);
        if (!EDITABLE_DOCUMENT_STATUSES.has(row.status as FactoryDocumentStatus)) {
          throw conflict(`The ${documentKindLabel(kind)} is in review. Wait for the decision, or cancel the approval, before editing.`);
        }
        if (row.version !== input.expectedVersion) {
          throw conflict(`The ${documentKindLabel(kind)} changed since you opened it. Reload it before saving.`);
        }
        if (row.body === input.body) return;
        await tx.update(factoryProjectDocuments).set({
          body: input.body, status: "draft", version: row.version + 1, updatedByUserId: actor.userId, updatedAt: new Date(),
        }).where(eq(factoryProjectDocuments.id, row.id));
        await logActivity(tx as unknown as Db, {
          companyId, ...actorFields(actor), action: "factory_document.updated", entityType: "project", entityId: projectId,
          details: { kind, version: row.version + 1 },
        }, publications);
      });
      for (const publication of publications) publishActivity(publication);
      return readDocuments(companyId, projectId);
    },

    async submitDocument(companyId: string, projectId: string, kind: FactoryDocumentKind, actor: FactoryGenerationActor) {
      const project = await requireProject(companyId, projectId);
      const publications: ActivityPublication[] = [];
      await writeApprovalChange(db, companyId, async (write) => {
        const tx = write as unknown as Tx;
        const row = await documentRow(tx, companyId, projectId, kind, true);
        if (row.status === "in_review") throw conflict(`The ${documentKindLabel(kind)} is already in review.`);
        if (row.status === "approved" && row.approvedVersion === row.version) throw conflict(`This version of the ${documentKindLabel(kind)} is already approved.`);
        if (row.body.trim().length < 200) throw unprocessable(`Write or generate the ${documentKindLabel(kind)} before submitting it.`);
        const definition = FACTORY_DOCUMENT_DEFINITIONS[kind];
        const [approval] = await tx.insert(approvals).values({
          companyId,
          type: "request_board_approval",
          requestedByUserId: actor.userId,
          status: "pending",
          payload: {
            title: `Approve the ${definition.title} for ${project.name}`,
            summary: `${definition.summary}\n\nVersion ${row.version}, ${row.body.length.toLocaleString("en-US")} characters. Review it on the project's SDLC documents tab.`,
            recommendedAction: `Approve to hand version ${row.version} to the delivery agents; reject to send it back for changes.`,
            nextActionOnApproval: `The ${documentKindLabel(kind)} v${row.version} becomes part of the approved project pack.`,
            factoryDocument: { projectId, kind, version: row.version },
          },
        }).returning();
        await tx.update(factoryProjectDocuments).set({ status: "in_review", approvalId: approval!.id, reviewNote: null, updatedAt: new Date() })
          .where(eq(factoryProjectDocuments.id, row.id));
        await logActivity(tx as unknown as Db, {
          companyId, ...actorFields(actor), action: "factory_document.submitted", entityType: "project", entityId: projectId,
          details: { kind, version: row.version, approvalId: approval!.id },
        }, publications);
        await logActivity(tx as unknown as Db, {
          companyId, ...actorFields(actor), action: "approval.created", entityType: "approval", entityId: approval!.id,
          details: { type: approval!.type, projectId, factoryDocument: kind },
        }, publications);
      });
      for (const publication of publications) publishActivity(publication);
      return readDocuments(companyId, projectId);
    },
  };
}
