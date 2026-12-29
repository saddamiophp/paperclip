import { and, asc, count, desc, eq, inArray, or, sql } from "drizzle-orm";
import {
  agents,
  approvals,
  companySkills,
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
  factoryWorkflowExecutions,
  factoryWorkflows,
  issueApprovals,
  issues,
  projectAccessMembers,
  projectWorkspaces,
  projects,
  type Db,
} from "@paperclipai/db";
import {
  FACTORY_DOCUMENT_DEFINITIONS,
  FACTORY_DOCUMENT_KINDS,
  FACTORY_IDEA_DRAFTER_ROLES,
  FACTORY_IDEA_MANAGER_ROLES,
  FACTORY_LEARNING_APPROVAL_MARKER,
  FACTORY_RECORD_AGENT_ROLES,
  FACTORY_RETROSPECTIVE_DOCUMENT_KEY,
  FACTORY_DELIVERY_WORKFLOW_DOCUMENT_KEY,
  parseFactoryDeliveryWorkflow,
  parseFactoryIdeaQuestions,
  parseFactoryRetrospective,
  parseFactoryIdeaSrd,
  pruneFactoryIdeaAnswers,
  type AnswerFactoryIdeaInput,
  type FactoryIdeaQuestion,
  type FactoryIdeaStage,
  type FactorySrdVersion,
  type ReviseFactoryIdeaSrdInput,
  type StartFactoryIdeaInput,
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
import { logger } from "../middleware/logger.js";
import { prepareFactoryDeliveryWorkflow, readFactoryDeliveryWorkflow, saveFactoryDeliveryWorkflow } from "./factory-delivery-workflow.js";
import { factoryWorkflowExecutionService } from "./factory-workflow-executions.js";
import { readFactoryWorkflowDeliveryIssueId } from "./factory-workflow-engine.js";
import { factoryWorkflowProjectHandoff } from "./factory-workflow-handoff.js";
import { wakeFactoryWorkflowWork } from "./factory-workflow-worker.js";
import { decisionsTaskDescription, deliveryWorkflowTaskDescription, describeWorkspace, designBriefTaskDescription, formatIntakeAnswers, formatRequirements, ideaQuestionsTaskDescription, ideaSrdTaskDescription, retrospectiveTaskDescription, securityReviewTaskDescription, intakeSpecTaskDescription, sdlcDocsTaskDescription, testPlanTaskDescription } from "./factory-generation-prompts.js";
import { applyFactoryRequirementBaseline } from "./factory-projects.js";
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
/** Agents picked automatically must also be awake: a paused agent never starts the task. */
const UNPICKABLE_AGENT_STATUSES = new Set([...UNAVAILABLE_AGENT_STATUSES, "paused"]);
const IDEA_KINDS = ["idea_questions", "idea_srd", "handover", "delivery_workflow"] as const;
/** Delivery starts with a handover (the manager runs delivery itself, kept for older projects) or a drafted delivery workflow. */
const DELIVERY_KINDS = ["handover", "delivery_workflow"] as const;
const EDITABLE_DOCUMENT_STATUSES: ReadonlySet<FactoryDocumentStatus> = new Set(["draft", "approved", "changes_requested"]);

function actorFields(actor: FactoryGenerationActor) {
  return { actorType: "user" as const, actorId: actor.userId ?? "board", responsibleUserIdOverride: actor.userId };
}

function documentKindLabel(kind: FactoryDocumentKind) {
  return kind.toUpperCase();
}

/** The first requirement number an SRD draft uses: 1 until a baseline exists, then the next unused number. */
export function ideaFirstRequirementNumber(spec: { nextRequirementNumber: number; baselineVersion: number } | undefined) {
  if (!spec || spec.baselineVersion === 0) return 1;
  return spec.nextRequirementNumber;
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

  /** The first usable agent, by createdAt, whose role comes earliest in `roles`. */
  async function findAgentByRoles(companyId: string, roles: readonly string[]) {
    const rows = await db.select({ id: agents.id, name: agents.name, status: agents.status, role: agents.role, title: agents.title })
      .from(agents)
      .where(eq(agents.companyId, companyId))
      .orderBy(asc(agents.createdAt));
    const usable = rows.filter((row) => !UNPICKABLE_AGENT_STATUSES.has(row.status));
    for (const role of roles) {
      const match = usable.find((row) => row.role === role);
      if (match) return match;
    }
    return null;
  }

  /** The chosen agent, or the role-picked one; null when the company has none. */
  async function pickAgent(companyId: string, project: { id: string; visibility: string }, roles: readonly string[], preferredId?: string) {
    if (preferredId) return requireDraftingAgent(companyId, project, preferredId);
    const match = await findAgentByRoles(companyId, roles);
    return match ? requireDraftingAgent(companyId, project, match.id) : null;
  }

  /** The chosen agent for a delivery record, or the role-picked one. */
  async function requireRecordAgent(companyId: string, project: { id: string; visibility: string }, kind: keyof typeof FACTORY_RECORD_AGENT_ROLES, agentId?: string) {
    const agent = await pickAgent(companyId, project, FACTORY_RECORD_AGENT_ROLES[kind], agentId);
    if (!agent) {
      const roles = FACTORY_RECORD_AGENT_ROLES[kind].filter((role) => role !== "general").join(", ");
      throw unprocessable(`Add an agent with one of these roles: ${roles}.`, { code: "no_record_agent" });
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

  async function importIdeaQuestions(tx: Tx, job: JobRow, publications: ActivityPublication[]) {
    const key = FACTORY_GENERATION_DOCUMENT_KEYS.idea_questions;
    const document = await documentsSvc.getIssueDocumentByKey(job.issueId!, key);
    if (!document?.body?.trim()) {
      return finishJob(tx, job, "failed", { error: `The agent finished without writing the "${key}" document.` }, publications);
    }
    let parsed;
    try {
      parsed = parseFactoryIdeaQuestions(document.body);
    } catch (error) {
      return finishJob(tx, job, "failed", { error: error instanceof Error ? error.message : "The questions could not be read." }, publications);
    }
    // Fresh questions get fresh answers: ids restart at q1 on every draft.
    await tx.update(factoryProjectIntakes).set({ questions: parsed.questions, questionAnswers: {}, updatedAt: new Date() })
      .where(and(eq(factoryProjectIntakes.companyId, job.companyId), eq(factoryProjectIntakes.projectId, job.projectId)));
    return finishJob(tx, job, "imported", { warnings: parsed.warnings, result: { questionCount: parsed.questions.length } }, publications);
  }

  /** The SRD becomes the reviewable draft and its JSON block the draft requirements. */
  async function importIdeaSrd(tx: Tx, job: JobRow, publications: ActivityPublication[]) {
    const key = FACTORY_GENERATION_DOCUMENT_KEYS.srd;
    const document = await documentsSvc.getIssueDocumentByKey(job.issueId!, key);
    if (!document?.body?.trim()) {
      return finishJob(tx, job, "failed", { error: `The agent finished without writing the "${key}" document.` }, publications);
    }
    const draft = parseFactoryIdeaSrd(document.body);
    const row = await documentRow(tx, job.companyId, job.projectId, "srd", true);
    if (row.status === "in_review") {
      return finishJob(tx, job, "failed", { error: "The SRD went into review while the draft was being written, so the draft was not imported.", warnings: draft.warnings }, publications);
    }
    await tx.insert(factoryProjectSpecs).values({ companyId: job.companyId, projectId: job.projectId }).onConflictDoNothing();
    const [spec] = await tx.select().from(factoryProjectSpecs)
      .where(and(eq(factoryProjectSpecs.companyId, job.companyId), eq(factoryProjectSpecs.projectId, job.projectId)))
      .for("update");
    if (spec!.status === "in_review") {
      return finishJob(tx, job, "failed", { error: "The specification is in review, so the SRD's requirements were not imported. Decide that approval first.", warnings: draft.warnings }, publications);
    }
    const now = new Date();
    await tx.update(factoryProjectDocuments).set({
      body: draft.body.slice(0, 200_000),
      status: "draft",
      version: row.version + 1,
      generatedByJobId: job.id,
      reviewNote: null,
      updatedAt: now,
    }).where(eq(factoryProjectDocuments.id, row.id));
    if (draft.requirements.length > 0) {
      // A new set replaces the drafts. Until a baseline is approved, every SRD draft
      // numbers from REQ-001, so the SRD text and the approved keys match; after
      // that, keys keep counting up and are never reused.
      await tx.delete(factoryRequirements)
        .where(and(eq(factoryRequirements.companyId, job.companyId), eq(factoryRequirements.projectId, job.projectId)));
      let number = ideaFirstRequirementNumber(spec!);
      await tx.insert(factoryRequirements).values(draft.requirements.map((requirement) => {
        const entry = { companyId: job.companyId, projectId: job.projectId, number, key: factoryRequirementKey(number), ...requirement };
        number += 1;
        return entry;
      }));
      await tx.update(factoryProjectSpecs).set({ nextRequirementNumber: number, status: "draft", updatedAt: now })
        .where(eq(factoryProjectSpecs.id, spec!.id));
    }
    return finishJob(tx, job, "imported", {
      warnings: draft.warnings,
      result: { version: row.version + 1, requirementCount: draft.requirements.length },
    }, publications);
  }

  /** The retrospective stays on its task; the job keeps only a summary. */
  async function importRetrospective(tx: Tx, job: JobRow, publications: ActivityPublication[]) {
    const document = await documentsSvc.getIssueDocumentByKey(job.issueId!, FACTORY_RETROSPECTIVE_DOCUMENT_KEY);
    if (!document?.body?.trim()) {
      return finishJob(tx, job, "failed", { error: `The agent finished without writing the "${FACTORY_RETROSPECTIVE_DOCUMENT_KEY}" document.` }, publications);
    }
    const draft = parseFactoryRetrospective(document.body);
    return finishJob(tx, job, "imported", { warnings: draft.warnings, result: { proposalCount: draft.proposals.length } }, publications);
  }

  /**
   * The manager's delivery workflow becomes the project's "Delivery" workflow
   * in the designer, as a draft the board reviews before starting it.
   */
  async function importDeliveryWorkflow(tx: Tx, job: JobRow, publications: ActivityPublication[]) {
    const document = await documentsSvc.getIssueDocumentByKey(job.issueId!, FACTORY_DELIVERY_WORKFLOW_DOCUMENT_KEY);
    if (!document?.body?.trim()) {
      return finishJob(tx, job, "failed", { error: `The manager finished without writing the "${FACTORY_DELIVERY_WORKFLOW_DOCUMENT_KEY}" document.` }, publications);
    }
    const [project] = await tx.select({ name: projects.name }).from(projects).where(eq(projects.id, job.projectId));
    const parsed = parseFactoryDeliveryWorkflow(document.body, `Delivery: ${project?.name ?? "project"}`);
    if (!parsed.workflow) {
      return finishJob(tx, job, "failed", { error: `The delivery workflow cannot run: ${parsed.errors.slice(0, 5).join(" ")}`, warnings: parsed.errors }, publications);
    }
    // A redraft becomes a new version of the same workflow, so the designer keeps its history.
    const [previous] = await tx.select({ result: factoryGenerationJobs.result }).from(factoryGenerationJobs).where(and(
      eq(factoryGenerationJobs.companyId, job.companyId),
      eq(factoryGenerationJobs.projectId, job.projectId),
      eq(factoryGenerationJobs.kind, "delivery_workflow"),
      eq(factoryGenerationJobs.status, "imported"),
    )).orderBy(desc(factoryGenerationJobs.createdAt)).limit(1);
    const previousId = (previous?.result as { workflowId?: unknown } | null)?.workflowId;
    const saved = await saveFactoryDeliveryWorkflow(tx, {
      companyId: job.companyId,
      projectId: job.projectId,
      workflowId: typeof previousId === "string" ? previousId : null,
      workflow: parsed.workflow,
    });
    return finishJob(tx, job, "imported", {
      warnings: saved.missingRoles.length > 0 ? [`No agent for: ${saved.missingRoles.join(", ")}. Add these roles before starting delivery.`] : [],
      result: { workflowId: saved.workflowId, version: saved.version, steps: parsed.workflow.nodes.length },
    }, publications);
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
        else if (job.kind === "design_brief") await importDesignBrief(tx, job, publications);
        else if (job.kind === "idea_questions") await importIdeaQuestions(tx, job, publications);
        else if (job.kind === "idea_srd") await importIdeaSrd(tx, job, publications);
        else if (job.kind === "retrospective") await importRetrospective(tx, job, publications);
        else if (job.kind === "delivery_workflow") await importDeliveryWorkflow(tx, job, publications);
        // The delivery task is done: the manager reports in its delivery-report document.
        else await finishJob(tx, job, "imported", { result: { delivered: true } }, publications);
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
    return {
      intake_spec: latest("intake_spec"),
      sdlc_docs: latest("sdlc_docs"),
      test_plan: latest("test_plan"),
      decisions: latest("decisions"),
      security_review: latest("security_review"),
      design_brief: latest("design_brief"),
      idea_questions: latest("idea_questions"),
      idea_srd: latest("idea_srd"),
      handover: latest("handover"),
      retrospective: latest("retrospective"),
      delivery_workflow: latest("delivery_workflow"),
    };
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

  /**
   * On the idea path the SRD carries the requirements, so its approval also
   * makes them the project's approved baseline. Projects on the older path,
   * which approve the specification separately, are left alone.
   */
  async function approveIdeaBaseline(
    tx: Tx,
    companyId: string,
    projectId: string,
    approvalId: string,
    reviewNote: string | null,
    system: { actorType: "system"; actorId: string; responsibleUserIdOverride: string | null },
    publications: ActivityPublication[],
  ) {
    const [intake] = await tx.select({ questions: factoryProjectIntakes.questions }).from(factoryProjectIntakes)
      .where(and(eq(factoryProjectIntakes.companyId, companyId), eq(factoryProjectIntakes.projectId, projectId)));
    if (!intake?.questions) return;
    await tx.insert(factoryProjectSpecs).values({ companyId, projectId }).onConflictDoNothing();
    const [spec] = await tx.select().from(factoryProjectSpecs)
      .where(and(eq(factoryProjectSpecs.companyId, companyId), eq(factoryProjectSpecs.projectId, projectId)))
      .for("update");
    if (!spec || spec.status === "in_review") return;
    const { baselineVersion, requirementCount } = await applyFactoryRequirementBaseline(tx, spec, companyId, projectId, { now: new Date(), reviewNote });
    await logActivity(tx as unknown as Db, {
      companyId, ...system, action: "factory_spec.approved", entityType: "project", entityId: projectId,
      details: { approvalId, baselineVersion, requirementCount, via: "srd" },
    }, publications);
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
          if (row.kind === "srd") await approveIdeaBaseline(tx, companyId, projectId, row.approvalId, approval.decisionNote, system, publications);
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

  /** The approved SLD, or the approved SRD whose solution design section stands in for it. */
  async function approvedDesignSource(companyId: string, projectId: string) {
    const docs = await db.select({ kind: factoryProjectDocuments.kind, approvedBody: factoryProjectDocuments.approvedBody }).from(factoryProjectDocuments)
      .where(and(eq(factoryProjectDocuments.companyId, companyId), eq(factoryProjectDocuments.projectId, projectId)));
    return docs.find((doc) => doc.kind === "sld")?.approvedBody ?? docs.find((doc) => doc.kind === "srd")?.approvedBody ?? null;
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
    // The SRD is required. The SLD is optional: on the idea path the SRD holds the solution design.
    if (!doc("srd")?.approvedVersion) missing.push("Approve the SRD");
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

  // -------------------------------------------------------------------------
  // Idea-to-delivery path
  // -------------------------------------------------------------------------

  async function readIdeaRecords(companyId: string, projectId: string) {
    const [intake] = await db.select().from(factoryProjectIntakes)
      .where(and(eq(factoryProjectIntakes.companyId, companyId), eq(factoryProjectIntakes.projectId, projectId)));
    const [srd] = await db.select().from(factoryProjectDocuments).where(and(
      eq(factoryProjectDocuments.companyId, companyId), eq(factoryProjectDocuments.projectId, projectId), eq(factoryProjectDocuments.kind, "srd"),
    ));
    return { intake: intake ?? null, srd: srd ?? null };
  }

  async function requireNoRunningIdeaJob(companyId: string, projectId: string) {
    const [running] = await db.select({ kind: factoryGenerationJobs.kind }).from(factoryGenerationJobs).where(and(
      eq(factoryGenerationJobs.companyId, companyId),
      eq(factoryGenerationJobs.projectId, projectId),
      eq(factoryGenerationJobs.status, "running"),
      inArray(factoryGenerationJobs.kind, [...IDEA_KINDS]),
    ));
    if (running) throw conflict("An agent is already working on this project. Wait for it, or cancel its task.");
  }

  function requireNotHandedOver(srd: DocumentRow | null) {
    if (srd?.status === "in_review") throw conflict("The SRD is waiting for approval. Approve it or reject it first.");
    if (srd?.status === "approved" && srd.approvedVersion > 0) throw conflict("The SRD is approved and delivery has started.");
  }

  async function requireIdeaDrafter(companyId: string, project: { id: string; visibility: string }, agentId?: string) {
    const agent = await pickAgent(companyId, project, FACTORY_IDEA_DRAFTER_ROLES, agentId);
    if (!agent) {
      throw unprocessable("Add an agent with the CTO or PM role to draft the questions and the SRD.", { code: "no_drafting_agent" });
    }
    return agent;
  }

  function questionsWithAnswers(questions: FactoryIdeaQuestion[], answers: Record<string, string>) {
    return questions.map((question) => ({ question: question.question, answer: answers[question.id] ?? null, assumption: question.assumption }));
  }

  async function nextRequirementKey(companyId: string, projectId: string) {
    const [spec] = await db.select({ nextRequirementNumber: factoryProjectSpecs.nextRequirementNumber, baselineVersion: factoryProjectSpecs.baselineVersion })
      .from(factoryProjectSpecs)
      .where(and(eq(factoryProjectSpecs.companyId, companyId), eq(factoryProjectSpecs.projectId, projectId)));
    return factoryRequirementKey(ideaFirstRequirementNumber(spec));
  }

  async function dispatchIdeaSrd(
    companyId: string,
    project: { id: string; name: string; visibility: string },
    actor: FactoryGenerationActor,
    input: { agentId?: string; feedback: string | null; current: string | null; idea: string; questions: FactoryIdeaQuestion[]; answers: Record<string, string> },
  ) {
    const agent = await requireIdeaDrafter(companyId, project, input.agentId);
    return dispatch({
      companyId, projectId: project.id, kind: "idea_srd", agentId: agent.id, actor,
      feedback: input.feedback,
      title: `Write the SRD: ${project.name}`,
      description: ideaSrdTaskDescription({
        projectName: project.name,
        idea: input.idea,
        questions: questionsWithAnswers(input.questions, input.answers),
        feedback: input.feedback,
        current: input.current,
        firstRequirementKey: await nextRequirementKey(companyId, project.id),
      }),
    });
  }

  /**
   * Tasks from earlier deliveries of this project: subtasks of legacy
   * handover tasks and of delivery runs' "Deliver" issues. A new delivery
   * plan builds on them instead of planning finished work again.
   */
  async function earlierDeliveryTasks(companyId: string, projectId: string) {
    const handovers = await db.select({ issueId: factoryGenerationJobs.issueId }).from(factoryGenerationJobs).where(and(
      eq(factoryGenerationJobs.companyId, companyId), eq(factoryGenerationJobs.projectId, projectId), eq(factoryGenerationJobs.kind, "handover"),
    ));
    const runs = await db.select({ triggerPayload: factoryWorkflowExecutions.triggerPayload }).from(factoryWorkflowExecutions)
      .innerJoin(factoryWorkflows, eq(factoryWorkflows.id, factoryWorkflowExecutions.workflowId))
      .where(and(eq(factoryWorkflowExecutions.companyId, companyId), eq(factoryWorkflows.projectId, projectId)));
    const parents = [
      ...handovers.map((row) => row.issueId),
      ...runs.map((row) => readFactoryWorkflowDeliveryIssueId(row.triggerPayload)),
    ].filter((id): id is string => Boolean(id));
    if (parents.length === 0) return [];
    return db.select({ identifier: issues.identifier, title: issues.title, status: issues.status }).from(issues)
      .where(and(eq(issues.companyId, companyId), inArray(issues.parentId, [...new Set(parents)])))
      .orderBy(asc(issues.createdAt))
      .limit(100);
  }

  /**
   * Hands an approved SRD to the Workflow Automation Manager, once per
   * approval: the manager drafts the delivery workflow the board reviews in
   * the designer. A handover started after the SRD's latest approval counts,
   * even a failed or cancelled one, which a person restarts explicitly.
   */
  async function ensureHandover(companyId: string, projectId: string, options: { force?: boolean; feedback?: string | null } = {}) {
    const project = await requireProject(companyId, projectId);
    if (project.archivedAt) return null;
    const { intake, srd } = await readIdeaRecords(companyId, projectId);
    if (!intake?.questions || !srd || srd.status !== "approved" || !srd.approvedBody || !srd.approvedAt) return null;
    const [latest] = await db.select().from(factoryGenerationJobs).where(and(
      eq(factoryGenerationJobs.companyId, companyId), eq(factoryGenerationJobs.projectId, projectId), inArray(factoryGenerationJobs.kind, [...DELIVERY_KINDS]),
    )).orderBy(desc(factoryGenerationJobs.createdAt)).limit(1);
    if (latest?.status === "running") return null;
    if (latest && latest.createdAt >= srd.approvedAt && !options.force) return null;
    // No workspace, nowhere to write code: delivery waits until the board adds one.
    const workspace = await projectWorkspace(companyId, projectId);
    if (!workspace) return null;
    const manager = await findAgentByRoles(companyId, FACTORY_IDEA_MANAGER_ROLES);
    if (!manager) return null;
    await requireDraftingAgent(companyId, project, manager.id);
    const [approval] = srd.approvalId
      ? await db.select({ decidedByUserId: approvals.decidedByUserId }).from(approvals).where(and(eq(approvals.companyId, companyId), eq(approvals.id, srd.approvalId)))
      : [];
    const team = (await db.select({ id: agents.id, name: agents.name, role: agents.role, title: agents.title, status: agents.status })
      .from(agents).where(eq(agents.companyId, companyId)).orderBy(asc(agents.createdAt)))
      .filter((agent) => agent.id !== manager.id && !UNAVAILABLE_AGENT_STATUSES.has(agent.status));
    const { spec } = await readSpecState(companyId, projectId);
    const existingWork = await earlierDeliveryTasks(companyId, projectId);
    try {
      return await dispatch({
        companyId, projectId, kind: "delivery_workflow", agentId: manager.id,
        actor: { userId: approval?.decidedByUserId ?? null },
        feedback: options.feedback ?? null,
        title: `Plan delivery: ${project.name}`,
        description: deliveryWorkflowTaskDescription({
          projectName: project.name,
          srdVersion: srd.approvedVersion,
          srd: srd.approvedBody,
          requirements: (spec?.approvedBaseline ?? []) as FactoryRequirementBaselineEntry[],
          team,
          workspace,
          feedback: options.feedback ?? null,
          existingWork,
        }),
      });
    } catch (error) {
      // Two readers raced to hand over; the other one won.
      const code = (error as { code?: string; cause?: { code?: string } }).code ?? (error as { cause?: { code?: string } }).cause?.code;
      if ((error instanceof Error && /already being generated/.test(error.message)) || code === "23505") return null;
      throw error;
    }
  }

  /**
   * Once the SRD is approved, the test plan and the security review start on
   * their own, once per approval, with role-picked agents. A record whose
   * agent role is missing is skipped; it can still be started from its tab.
   */
  async function ensureIdeaRecords(companyId: string, projectId: string) {
    const { intake, srd } = await readIdeaRecords(companyId, projectId);
    if (!intake?.questions || srd?.status !== "approved" || !srd.approvedAt) return;
    const [approval] = srd.approvalId
      ? await db.select({ decidedByUserId: approvals.decidedByUserId }).from(approvals).where(and(eq(approvals.companyId, companyId), eq(approvals.id, srd.approvalId)))
      : [];
    const actor = { userId: approval?.decidedByUserId ?? null };
    const starts = { test_plan: service.startTestPlan, security_review: service.startSecurityReview } as const;
    for (const kind of ["test_plan", "security_review"] as const) {
      const [latest] = await db.select({ createdAt: factoryGenerationJobs.createdAt }).from(factoryGenerationJobs).where(and(
        eq(factoryGenerationJobs.companyId, companyId), eq(factoryGenerationJobs.projectId, projectId), eq(factoryGenerationJobs.kind, kind),
      )).orderBy(desc(factoryGenerationJobs.createdAt)).limit(1);
      if (latest && latest.createdAt >= srd.approvedAt) continue;
      try {
        await starts[kind](companyId, projectId, actor, {});
      } catch (error) {
        // No agent with a fitting role, a review in progress, or a concurrent start: leave it to the tab.
        const status = (error as { status?: number }).status;
        const code = (error as { code?: string; cause?: { code?: string } }).code ?? (error as { cause?: { code?: string } }).cause?.code;
        if (status !== 409 && status !== 422 && code !== "23505") throw error;
      }
    }
  }

  /** The project's primary workspace (or its first), where agents write the code. */
  async function projectWorkspace(companyId: string, projectId: string) {
    const [row] = await db.select({
      id: projectWorkspaces.id, name: projectWorkspaces.name, sourceType: projectWorkspaces.sourceType,
      cwd: projectWorkspaces.cwd, repoUrl: projectWorkspaces.repoUrl,
    }).from(projectWorkspaces)
      .where(and(eq(projectWorkspaces.companyId, companyId), eq(projectWorkspaces.projectId, projectId)))
      .orderBy(desc(projectWorkspaces.isPrimary), asc(projectWorkspaces.createdAt))
      .limit(1);
    return row ?? null;
  }

  /**
   * The delivery for the SRD's current approval: the newest handover job
   * (legacy: the manager runs delivery itself) or delivery workflow job, the
   * workflow and its latest run, and when delivery finished.
   */
  async function currentDelivery(companyId: string, projectId: string, srdApprovedAt: Date | null) {
    const [job] = await db.select().from(factoryGenerationJobs).where(and(
      eq(factoryGenerationJobs.companyId, companyId), eq(factoryGenerationJobs.projectId, projectId),
      inArray(factoryGenerationJobs.kind, [...DELIVERY_KINDS]),
    )).orderBy(desc(factoryGenerationJobs.createdAt)).limit(1);
    if (!job || !srdApprovedAt || job.createdAt < srdApprovedAt) return null;
    if (job.kind === "handover") {
      return {
        job,
        workflow: null,
        deliveryIssueId: job.issueId,
        finished: job.status === "imported" && job.issueId && job.finishedAt ? { issueId: job.issueId, at: job.finishedAt } : null,
      };
    }
    const workflowId = (job.result as { workflowId?: unknown } | null)?.workflowId;
    const workflow = job.status === "imported" && typeof workflowId === "string"
      ? await readFactoryDeliveryWorkflow(db, companyId, workflowId, job.finishedAt ?? job.createdAt)
      : null;
    const run = workflow?.run ?? null;
    return {
      job,
      workflow,
      deliveryIssueId: run?.deliveryIssueId ?? null,
      finished: run?.status === "completed" && run.outcome === "completed" && run.finishedAt
        ? { issueId: run.deliveryIssueId, at: run.finishedAt }
        : null,
    };
  }

  /**
   * Once delivery is done, the manager writes a retrospective, once per
   * delivery. A failed or cancelled one is restarted by a person.
   */
  async function ensureRetrospective(companyId: string, projectId: string, options: { force?: boolean } = {}) {
    const project = await requireProject(companyId, projectId);
    if (project.archivedAt) return null;
    const { srd } = await readIdeaRecords(companyId, projectId);
    if (srd?.status !== "approved" || !srd.approvedAt) return null;
    const delivery = await currentDelivery(companyId, projectId, srd.approvedAt);
    if (!delivery?.finished) return null;
    const [retrospective] = await db.select().from(factoryGenerationJobs).where(and(
      eq(factoryGenerationJobs.companyId, companyId), eq(factoryGenerationJobs.projectId, projectId), eq(factoryGenerationJobs.kind, "retrospective"),
    )).orderBy(desc(factoryGenerationJobs.createdAt)).limit(1);
    if (retrospective?.status === "running") return null;
    if (retrospective && retrospective.createdAt >= delivery.finished.at && !options.force) return null;
    const manager = await findAgentByRoles(companyId, FACTORY_IDEA_MANAGER_ROLES);
    if (!manager) return null;
    await requireDraftingAgent(companyId, project, manager.id);
    const finishedIssueId = delivery.finished.issueId;
    const [deliveryIssue] = finishedIssueId
      ? await db.select({ identifier: issues.identifier }).from(issues).where(eq(issues.id, finishedIssueId))
      : [];
    const skills = await db.select({ id: companySkills.id, slug: companySkills.slug, name: companySkills.name, description: companySkills.description })
      .from(companySkills).where(eq(companySkills.companyId, companyId)).orderBy(asc(companySkills.name)).limit(100);
    try {
      return await dispatch({
        companyId, projectId, kind: "retrospective", agentId: manager.id,
        actor: { userId: null },
        feedback: null,
        title: `Lessons learned: ${project.name}`,
        description: retrospectiveTaskDescription({
          companyId, projectId, projectName: project.name, deliveryIssue: deliveryIssue?.identifier ?? finishedIssueId ?? delivery.workflow?.name ?? "the delivery workflow", skills,
        }),
      });
    } catch (error) {
      const code = (error as { code?: string; cause?: { code?: string } }).code ?? (error as { cause?: { code?: string } }).cause?.code;
      if ((error instanceof Error && /already being generated/.test(error.message)) || code === "23505") return null;
      throw error;
    }
  }

  /** Board approvals of a type linked to a task, newest first, or carrying a project marker in the payload. */
  async function linkedApprovals(companyId: string, issueId: string, type: string, marker?: { key: string; projectId: string }) {
    const linked = db.select({ approvalId: issueApprovals.approvalId }).from(issueApprovals)
      .where(and(eq(issueApprovals.companyId, companyId), eq(issueApprovals.issueId, issueId)));
    return db.select({
      id: approvals.id,
      status: approvals.status,
      payload: approvals.payload,
      decisionNote: approvals.decisionNote,
      createdAt: approvals.createdAt,
    }).from(approvals).where(and(
      eq(approvals.companyId, companyId),
      eq(approvals.type, type),
      marker
        ? or(inArray(approvals.id, linked), sql`${approvals.payload}->${marker.key}->>'projectId' = ${marker.projectId}`)
        : inArray(approvals.id, linked),
    )).orderBy(desc(approvals.createdAt));
  }

  function approvalView(row: Awaited<ReturnType<typeof linkedApprovals>>[number] | undefined) {
    if (!row) return null;
    const payload = (row.payload ?? {}) as Record<string, unknown>;
    const text = (key: string) => (typeof payload[key] === "string" ? (payload[key] as string) : null);
    return { id: row.id, status: row.status, title: text("title"), summary: text("summary"), decisionNote: row.decisionNote, createdAt: row.createdAt };
  }

  function ideaStage(input: {
    intake: typeof factoryProjectIntakes.$inferSelect | null;
    srd: DocumentRow | null;
    jobs: Awaited<ReturnType<typeof latestJobs>>;
    delivery: Awaited<ReturnType<typeof currentDelivery>>;
  }): FactoryIdeaStage {
    const { intake, srd, jobs, delivery } = input;
    if (jobs.idea_questions?.status === "running") return "questions_drafting";
    if (jobs.idea_srd?.status === "running") return "srd_drafting";
    if (srd?.status === "approved" && srd.approvedVersion > 0) {
      const job = delivery?.job;
      if (!job) return "handing_over";
      if (job.kind === "handover") {
        if (job.status === "running") return "building";
        return job.status === "imported" ? "delivered" : "handing_over";
      }
      if (job.status === "running") return "workflow_drafting";
      if (job.status !== "imported" || !delivery.workflow) return "handing_over";
      const run = delivery.workflow.run;
      if (!run || run.status === "failed" || run.status === "cancelled") return "workflow_review";
      if (run.status === "completed") return run.outcome === "completed" ? "delivered" : "workflow_review";
      return "building";
    }
    if (srd?.status === "in_review") return "srd_in_approval";
    if (srd?.body.trim() && intake?.questions) return "srd_review";
    if (intake?.brief && intake.questions) return "answering";
    return "idea";
  }

  /** A finished delivery run closes its "Deliver" issue, which only groups the run's tasks. */
  async function closeDeliveryIssue(companyId: string, issueId: string) {
    const [issue] = await db.select({ status: issues.status }).from(issues).where(and(eq(issues.companyId, companyId), eq(issues.id, issueId)));
    if (!issue || issue.status === "done" || issue.status === "cancelled") return;
    try {
      await issuesSvc.update(issueId, { status: "done", companyGuard: companyId });
    } catch (error) {
      logger.warn({ err: error, issueId }, "factory delivery: could not close the delivery issue");
    }
  }

  /** Everything the idea page shows, after importing finished drafts and starting a due handover. */
  async function ideaState(companyId: string, projectId: string) {
    const project = await requireProject(companyId, projectId);
    await reconcileJobs(companyId, projectId);
    await reconcileDocuments(companyId, projectId);
    await ensureHandover(companyId, projectId);
    await ensureIdeaRecords(companyId, projectId);
    await ensureRetrospective(companyId, projectId);
    const jobs = await latestJobs(companyId, projectId);
    const { intake, srd } = await readIdeaRecords(companyId, projectId);
    const { spec } = await readSpecState(companyId, projectId);
    const current = await currentDelivery(companyId, projectId, srd?.approvedAt ?? null);
    // The page shows one delivery job: the drafted workflow, or a legacy handover.
    const deliveryJob = current?.job.kind === "delivery_workflow" ? jobs.delivery_workflow : jobs.handover;
    const deliveryIssueId = current ? current.deliveryIssueId : jobs.handover?.issueId ?? null;
    if (current?.job.kind === "delivery_workflow" && current.finished && deliveryIssueId) {
      await closeDeliveryIssue(companyId, deliveryIssueId);
    }
    const requirements = await db.select({ key: factoryRequirements.key, title: factoryRequirements.title, priority: factoryRequirements.priority, kind: factoryRequirements.kind })
      .from(factoryRequirements)
      .where(and(eq(factoryRequirements.companyId, companyId), eq(factoryRequirements.projectId, projectId)))
      .orderBy(asc(factoryRequirements.number));
    const [drafter, manager, workspace] = await Promise.all([
      findAgentByRoles(companyId, FACTORY_IDEA_DRAFTER_ROLES),
      findAgentByRoles(companyId, FACTORY_IDEA_MANAGER_ROLES),
      projectWorkspace(companyId, projectId),
    ]);
    let delivery: { issueId: string; identifier: string | null; status: string | null; tasks: Record<string, number>; total: number } | null = null;
    if (deliveryIssueId) {
      const children = await db.select({ status: issues.status, count: count() }).from(issues)
        .where(and(eq(issues.companyId, companyId), eq(issues.parentId, deliveryIssueId)))
        .groupBy(issues.status);
      const tasks = Object.fromEntries(children.map((row) => [row.status, Number(row.count)]));
      const [parent] = await db.select({ identifier: issues.identifier, status: issues.status }).from(issues)
        .where(and(eq(issues.companyId, companyId), eq(issues.id, deliveryIssueId)));
      delivery = {
        issueId: deliveryIssueId,
        identifier: parent?.identifier ?? null,
        status: parent?.status ?? null,
        tasks,
        total: Object.values(tasks).reduce((sum, value) => sum + value, 0),
      };
    }
    // The manager asks for a production release, and for missing roles, as approvals linked to its delivery task.
    let releaseApproval: ReturnType<typeof approvalView> = null;
    let hireRequests: Array<{ id: string; status: string; name: string | null; role: string | null; decisionNote: string | null; createdAt: Date }> = [];
    if (deliveryIssueId) {
      const [release] = await linkedApprovals(companyId, deliveryIssueId, "request_board_approval", { key: "factoryProductionRelease", projectId });
      releaseApproval = approvalView(release);
      hireRequests = (await linkedApprovals(companyId, deliveryIssueId, "hire_agent")).map((row) => {
        const payload = (row.payload ?? {}) as Record<string, unknown>;
        return {
          id: row.id,
          status: row.status,
          name: typeof payload.name === "string" ? payload.name : null,
          role: typeof payload.role === "string" ? payload.role : null,
          decisionNote: row.decisionNote,
          createdAt: row.createdAt,
        };
      });
    }
    // Lessons learned: the retrospective is read live from its task, so the board sees the proposals while it decides.
    let learning: {
      body: string;
      proposals: ReturnType<typeof parseFactoryRetrospective>["proposals"];
      warnings: string[];
      approval: ReturnType<typeof approvalView>;
    } | null = null;
    if (jobs.retrospective?.issueId) {
      const document = await documentsSvc.getIssueDocumentByKey(jobs.retrospective.issueId, FACTORY_RETROSPECTIVE_DOCUMENT_KEY);
      const draft = parseFactoryRetrospective(document?.body ?? "");
      const [decision] = await linkedApprovals(companyId, jobs.retrospective.issueId, "request_board_approval", { key: FACTORY_LEARNING_APPROVAL_MARKER, projectId });
      learning = { body: draft.body, proposals: draft.proposals, warnings: draft.warnings, approval: approvalView(decision) };
    }
    let approval: { id: string; status: string } | null = null;
    if (srd?.approvalId) {
      const [row] = await db.select({ id: approvals.id, status: approvals.status }).from(approvals)
        .where(and(eq(approvals.companyId, companyId), eq(approvals.id, srd.approvalId)));
      approval = row ?? null;
    }
    return {
      project: { id: project.id, name: project.name },
      stage: ideaStage({ intake, srd, jobs, delivery: current }),
      idea: intake?.brief ?? null,
      questions: intake?.questions ?? null,
      answers: intake?.questionAnswers ?? {},
      srd: {
        body: srd?.body ?? "",
        status: (srd?.status ?? "draft") as FactoryDocumentStatus,
        version: srd?.version ?? 0,
        approvedVersion: srd?.approvedVersion ?? 0,
        approvedAt: srd?.approvedAt ?? null,
        reviewNote: srd?.reviewNote ?? null,
        approval,
      },
      requirements,
      baselineVersion: spec?.baselineVersion ?? 0,
      jobs: { questions: jobs.idea_questions, srd: jobs.idea_srd, handover: deliveryJob, retrospective: jobs.retrospective },
      deliveryWorkflow: current?.workflow ?? null,
      agents: {
        drafter: drafter ? { id: drafter.id, name: drafter.name, role: drafter.role } : null,
        manager: manager ? { id: manager.id, name: manager.name, role: manager.role } : null,
      },
      delivery,
      workspace,
      releaseApproval,
      hireRequests,
      learning,
    };
  }

  const service = {
    reconcileJobs,
    latestJobs,
    readDocuments,
    reconcileDocuments,
    handoff,
    ideaState,

    /** Saves the idea and asks the drafting agent for clarifying questions. Starting again clears the old ones. */
    async startIdea(companyId: string, projectId: string, actor: FactoryGenerationActor, input: StartFactoryIdeaInput) {
      const project = await requireProject(companyId, projectId);
      if (project.archivedAt) throw conflict("This project is archived.");
      await reconcileJobs(companyId, projectId);
      await reconcileDocuments(companyId, projectId);
      const { srd } = await readIdeaRecords(companyId, projectId);
      requireNotHandedOver(srd);
      await requireNoRunningIdeaJob(companyId, projectId);
      const agent = await requireIdeaDrafter(companyId, project, input.agentId);
      await dispatch({
        companyId, projectId, kind: "idea_questions", agentId: agent.id, actor,
        feedback: null,
        title: `Clarify the idea: ${project.name}`,
        description: ideaQuestionsTaskDescription({ projectName: project.name, idea: input.idea }),
        prepare: async (tx) => {
          const now = new Date();
          await tx.insert(factoryProjectIntakes).values({
            companyId, projectId, questionnaireVersion: FACTORY_INTAKE_QUESTIONNAIRE.version, brief: input.idea, questions: null, questionAnswers: {}, updatedByUserId: actor.userId,
          }).onConflictDoUpdate({
            target: [factoryProjectIntakes.companyId, factoryProjectIntakes.projectId],
            set: { brief: input.idea, questions: null, questionAnswers: {}, updatedByUserId: actor.userId, updatedAt: now },
          });
        },
      });
      return ideaState(companyId, projectId);
    },

    /** Saves the answers and asks the drafting agent for the SRD. */
    async answerIdea(companyId: string, projectId: string, actor: FactoryGenerationActor, input: AnswerFactoryIdeaInput) {
      const project = await requireProject(companyId, projectId);
      if (project.archivedAt) throw conflict("This project is archived.");
      await reconcileJobs(companyId, projectId);
      await reconcileDocuments(companyId, projectId);
      const { intake, srd } = await readIdeaRecords(companyId, projectId);
      if (!intake?.brief || !intake.questions) throw conflict("Describe the idea and wait for the questions first.");
      requireNotHandedOver(srd);
      await requireNoRunningIdeaJob(companyId, projectId);
      const answers = pruneFactoryIdeaAnswers(intake.questions, input.answers);
      await db.update(factoryProjectIntakes).set({ questionAnswers: answers, updatedByUserId: actor.userId, updatedAt: new Date() })
        .where(eq(factoryProjectIntakes.id, intake.id));
      await dispatchIdeaSrd(companyId, project, actor, {
        agentId: input.agentId, feedback: null, current: null, idea: intake.brief, questions: intake.questions, answers,
      });
      return ideaState(companyId, projectId);
    },

    /** Sends the SRD draft back to the drafting agent with the reviewer's changes. */
    async reviseIdeaSrd(companyId: string, projectId: string, actor: FactoryGenerationActor, input: ReviseFactoryIdeaSrdInput) {
      const project = await requireProject(companyId, projectId);
      if (project.archivedAt) throw conflict("This project is archived.");
      await reconcileJobs(companyId, projectId);
      await reconcileDocuments(companyId, projectId);
      const { intake, srd } = await readIdeaRecords(companyId, projectId);
      if (!intake?.brief || !intake.questions) throw conflict("Describe the idea and answer the questions first.");
      if (srd?.status === "in_review") throw conflict("The SRD is waiting for approval. Approve it or reject it first.");
      if (!srd?.body.trim()) throw conflict("There is no SRD draft to revise yet.");
      await requireNoRunningIdeaJob(companyId, projectId);
      const currentRequirements = await db.select().from(factoryRequirements)
        .where(and(eq(factoryRequirements.companyId, companyId), eq(factoryRequirements.projectId, projectId)))
        .orderBy(asc(factoryRequirements.number));
      await dispatchIdeaSrd(companyId, project, actor, {
        agentId: input.agentId,
        feedback: input.feedback,
        current: `${srd.body}\n\n### Current requirements\n${formatRequirements(currentRequirements)}`,
        idea: intake.brief,
        questions: intake.questions,
        answers: intake.questionAnswers,
      });
      return ideaState(companyId, projectId);
    },

    /**
     * Asks the manager for the delivery workflow again: after a failed or
     * cancelled draft, or to redraft it with the board's feedback.
     */
    async restartHandover(companyId: string, projectId: string, input: { feedback?: string | null } = {}) {
      await reconcileJobs(companyId, projectId);
      await reconcileDocuments(companyId, projectId);
      const { srd } = await readIdeaRecords(companyId, projectId);
      if (srd?.status !== "approved" || !srd.approvedVersion) throw conflict("Approve the SRD before handing it over.");
      if (!(await findAgentByRoles(companyId, FACTORY_IDEA_MANAGER_ROLES))) {
        throw unprocessable("Add an agent with the PM role to act as the Workflow Automation Manager.", { code: "no_manager_agent" });
      }
      if (!(await projectWorkspace(companyId, projectId))) {
        throw unprocessable("Set up the project workspace (a local folder or a repository) before handing over.", { code: "no_workspace" });
      }
      const { srd: approved } = await readIdeaRecords(companyId, projectId);
      const run = (await currentDelivery(companyId, projectId, approved?.approvedAt ?? null))?.workflow?.run;
      if (run && ["queued", "running", "waiting_approval"].includes(run.status)) {
        throw conflict("Delivery is running. Cancel the run in the designer before redrafting its workflow.");
      }
      const job = await ensureHandover(companyId, projectId, { force: true, feedback: input.feedback?.trim() || null });
      if (!job) throw conflict("A delivery task is already running for this project.");
      return ideaState(companyId, projectId);
    },

    /**
     * Runs the reviewed delivery workflow: steps without an agent get the
     * company's agent for their role, the run's tasks are filed under one
     * "Deliver" issue, and the engine takes it from there.
     */
    async startDelivery(companyId: string, projectId: string, actor: FactoryGenerationActor) {
      const project = await requireProject(companyId, projectId);
      if (project.archivedAt) throw conflict("This project is archived.");
      await reconcileJobs(companyId, projectId);
      const { srd } = await readIdeaRecords(companyId, projectId);
      if (srd?.status !== "approved" || !srd.approvedAt) throw conflict("Approve the SRD before starting delivery.");
      const current = await currentDelivery(companyId, projectId, srd.approvedAt);
      if (current?.job.kind !== "delivery_workflow" || current.job.status !== "imported" || !current.workflow) {
        throw conflict("The manager has not drafted a delivery workflow for this SRD yet.");
      }
      const run = current.workflow.run;
      if (run && ["queued", "running", "waiting_approval"].includes(run.status)) throw conflict("Delivery is already running.");
      const workflowId = current.workflow.workflowId;
      const prepared = await prepareFactoryDeliveryWorkflow(db, companyId, workflowId, actor.userId);
      if (!prepared) throw notFound("Factory workflow not found");
      if (prepared.missingRoles.length > 0) {
        throw unprocessable(
          `No agent can take these steps: ${prepared.missingRoles.join(", ").replaceAll("_", " ")}. Hire agents for these roles, or choose agents for the steps in the designer.`,
          { code: "missing_roles", roles: prepared.missingRoles },
        );
      }
      const handoffPayload = await factoryWorkflowProjectHandoff(db, { handoff })(companyId, workflowId, projectId, prepared.version);
      const executions = factoryWorkflowExecutionService(db);
      await executions.activate(companyId, workflowId);
      const parent = await issuesSvc.create(companyId, {
        title: `Deliver ${project.name}`,
        description: [
          `Delivery of **${project.name}** (SRD v${srd.approvedVersion}), run by the "${current.workflow.name}" workflow (v${prepared.version}).`,
          "Each workflow step is a subtask of this issue. Release approvals appear under Approvals.",
        ].join("\n"),
        status: "todo",
        priority: "high",
        projectId,
        createdByUserId: actor.userId,
      });
      const execution = await executions.startManual(companyId, workflowId, actor.userId, {
        handoff: handoffPayload,
        deliveryIssueId: parent.id,
        factoryDelivery: { projectId, srdVersion: srd.approvedVersion },
      });
      await logActivity(db, {
        companyId, ...actorFields(actor), action: "factory_idea.delivery_started", entityType: "project", entityId: projectId,
        details: { workflowId, version: prepared.version, executionId: execution.id, issueId: parent.id },
      });
      wakeFactoryWorkflowWork(db);
      return ideaState(companyId, projectId);
    },

    /**
     * Every SRD version the drafting agent wrote, newest first. Each version
     * is the agent's document on its own drafting task (kept with Paperclip's
     * document revisions), so the history needs no copy of its own.
     */
    async srdVersions(companyId: string, projectId: string): Promise<FactorySrdVersion[]> {
      await requireProject(companyId, projectId);
      await reconcileJobs(companyId, projectId);
      const { srd } = await readIdeaRecords(companyId, projectId);
      const rows = await db.select({ job: factoryGenerationJobs, agentName: agents.name }).from(factoryGenerationJobs)
        .leftJoin(agents, eq(agents.id, factoryGenerationJobs.agentId))
        .where(and(
          eq(factoryGenerationJobs.companyId, companyId),
          eq(factoryGenerationJobs.projectId, projectId),
          eq(factoryGenerationJobs.kind, "idea_srd"),
          eq(factoryGenerationJobs.status, "imported"),
        ))
        .orderBy(desc(factoryGenerationJobs.createdAt));
      const versions: FactorySrdVersion[] = [];
      for (const { job, agentName } of rows) {
        const version = Number((job.result as { version?: unknown } | null)?.version ?? 0);
        if (!job.issueId || !version) continue;
        const document = await documentsSvc.getIssueDocumentByKey(job.issueId, FACTORY_GENERATION_DOCUMENT_KEYS.srd);
        if (!document?.body) continue;
        const draft = parseFactoryIdeaSrd(document.body);
        versions.push({
          version,
          body: draft.body,
          requirements: draft.requirements,
          feedback: job.feedback,
          agentId: job.agentId,
          agentName: agentName ?? null,
          createdAt: job.finishedAt ?? job.createdAt,
          approved: Boolean(srd?.approvedAt) && srd?.approvedVersion === version,
          current: srd?.version === version,
        });
      }
      return versions;
    },

    /**
     * Called after the board adds a workspace. A delivery already under way is
     * told where the code lives, and its manager is woken; otherwise the
     * handover starts now.
     */
    async workspaceReady(companyId: string, projectId: string, actor: FactoryGenerationActor) {
      await requireProject(companyId, projectId);
      await reconcileJobs(companyId, projectId);
      const workspace = await projectWorkspace(companyId, projectId);
      if (!workspace) throw conflict("This project has no workspace yet.");
      const jobs = await latestJobs(companyId, projectId);
      const handover = jobs.handover;
      if (handover?.status === "running" && handover.issueId) {
        const body = [
          "**The project workspace is ready.**",
          describeWorkspace(workspace),
          "",
          "Continue delivery: make project setup the first task in this workspace, then unblock the build tasks. Tasks that were blocked because there was no code location can resume.",
        ].join("\n");
        const comment = await issuesSvc.addComment(handover.issueId, body, actor.userId ? { userId: actor.userId } : {}) as { id?: string } | undefined;
        await logActivity(db, {
          companyId, ...actorFields(actor), action: "factory_idea.workspace_ready", entityType: "project", entityId: projectId,
          details: { workspaceId: workspace.id, issueId: handover.issueId },
        });
        if (deps.wakeup && handover.agentId) {
          void queueIssueAssignmentWakeup({
            heartbeat: { wakeup: deps.wakeup },
            issue: { id: handover.issueId, assigneeAgentId: handover.agentId, status: handover.issueStatus ?? "in_progress" },
            reason: "issue_commented",
            mutation: "comment",
            contextSource: "factory_idea.workspace_ready",
            requestedByActorType: "user",
            requestedByActorId: actor.userId ?? "board",
            wakeCommentId: comment?.id ?? null,
          });
        }
      }
      return ideaState(companyId, projectId);
    },

    /** Asks the manager for the retrospective again, after a failed or cancelled one. */
    async restartRetrospective(companyId: string, projectId: string) {
      await reconcileJobs(companyId, projectId);
      const { srd } = await readIdeaRecords(companyId, projectId);
      if (!(await currentDelivery(companyId, projectId, srd?.approvedAt ?? null))?.finished) throw conflict("Lessons learned start once delivery is done.");
      if (!(await findAgentByRoles(companyId, FACTORY_IDEA_MANAGER_ROLES))) {
        throw unprocessable("Add an agent with the PM role to act as the Workflow Automation Manager.", { code: "no_manager_agent" });
      }
      const job = await ensureRetrospective(companyId, projectId, { force: true });
      if (!job) throw conflict("The retrospective is already running for this project.");
      return ideaState(companyId, projectId);
    },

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
      const agent = await requireRecordAgent(companyId, project, "test_plan", input.agentId);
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
        companyId, projectId, kind: "test_plan", agentId: agent.id, actor,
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
      const agent = await requireRecordAgent(companyId, project, "decisions", input.agentId);
      const { spec } = await readSpecState(companyId, projectId);
      if (!spec || spec.baselineVersion === 0 || !spec.approvedBaseline) {
        throw conflict("Approve the specification before generating decisions.");
      }
      const design = await approvedDesignSource(companyId, projectId);
      if (!design) throw conflict("Approve the SRD or the SLD before generating decisions: they are drawn from the solution design.");
      const [log] = await db.select({ status: factoryDecisionLogs.status }).from(factoryDecisionLogs)
        .where(and(eq(factoryDecisionLogs.companyId, companyId), eq(factoryDecisionLogs.projectId, projectId)));
      if (log?.status === "in_review") throw conflict("The decision log is in review. Wait for the decision before generating a new draft.");
      const rows = await db.select().from(factoryDecisions)
        .where(and(eq(factoryDecisions.companyId, companyId), eq(factoryDecisions.projectId, projectId)))
        .orderBy(asc(factoryDecisions.number));
      return dispatch({
        companyId, projectId, kind: "decisions", agentId: agent.id, actor,
        feedback: input.feedback ?? null,
        title: `Record architecture decisions: ${project.name}`,
        description: decisionsTaskDescription({
          projectName: project.name,
          baseline: spec.approvedBaseline,
          baselineVersion: spec.baselineVersion,
          sld: design,
          inForce: rows.filter((row) => row.status === "approved"),
          drafts: rows.filter((row) => row.status === "draft"),
          feedback: input.feedback,
        }),
      });
    },

    async startSecurityReview(companyId: string, projectId: string, actor: FactoryGenerationActor, input: StartFactorySecurityReviewInput) {
      const project = await requireProject(companyId, projectId);
      if (project.archivedAt) throw conflict("This project is archived.");
      const agent = await requireRecordAgent(companyId, project, "security_review", input.agentId);
      const { spec } = await readSpecState(companyId, projectId);
      if (!spec || spec.baselineVersion === 0 || !spec.approvedBaseline) {
        throw conflict("Approve the specification before running a security review.");
      }
      const docs = await db.select({ kind: factoryProjectDocuments.kind, approvedBody: factoryProjectDocuments.approvedBody }).from(factoryProjectDocuments)
        .where(and(eq(factoryProjectDocuments.companyId, companyId), eq(factoryProjectDocuments.projectId, projectId)));
      const sld = docs.find((doc) => doc.kind === "sld")?.approvedBody ?? docs.find((doc) => doc.kind === "srd")?.approvedBody;
      if (!sld) throw conflict("Approve the SRD or the SLD before running a security review: the review threat-models the solution design.");
      const inForce = await db.select().from(factoryDecisions).where(and(
        eq(factoryDecisions.companyId, companyId), eq(factoryDecisions.projectId, projectId), eq(factoryDecisions.status, "approved"),
      )).orderBy(asc(factoryDecisions.number));
      const findings = await db.select().from(factorySecurityFindings)
        .where(and(eq(factorySecurityFindings.companyId, companyId), eq(factorySecurityFindings.projectId, projectId)))
        .orderBy(asc(factorySecurityFindings.number));
      return dispatch({
        companyId, projectId, kind: "security_review", agentId: agent.id, actor,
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
      const agent = await requireRecordAgent(companyId, project, "design_brief", input.agentId);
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
        companyId, projectId, kind: "design_brief", agentId: agent.id, actor,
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
      // Import a finished draft first, so the newest text is what gets submitted.
      await reconcileJobs(companyId, projectId);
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
  return service;
}
