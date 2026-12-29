import { and, asc, desc, eq, inArray } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import {
  agents,
  approvals,
  documents,
  factoryGenerationJobs,
  factoryWorkflowExecutions,
  factorySecurityEvents,
  factorySecurityFindings,
  factorySecurityRegisters,
  issueDocuments,
  issues,
  projects,
  type Db,
} from "@paperclipai/db";
import {
  FACTORY_SECURITY_CHECK_ROLES,
  FACTORY_SECURITY_FINDINGS_DOCUMENT_KEY,
  MAX_FACTORY_SECURITY_FINDINGS_PER_PROJECT,
  canChangeFactorySecurityStatus,
  factorySecurityFindingKey,
  factorySecurityFingerprint,
  factorySecurityFixRoles,
  isFactorySecurityFixable,
  isFactorySecurityResolved,
  parseFactorySecurityReport,
  summarizeFactorySecurity,
  type AddFactorySecurityEvidenceInput,
  type ChangeFactorySecurityStatusInput,
  type CreateFactorySecurityFindingInput,
  type FactorySecurityNewFindingReport,
  type FactorySecurityStatus,
  type FactorySecuritySummary,
  type RequestFactorySecurityRiskAcceptanceInput,
  type UpdateFactorySecurityFindingInput,
} from "@paperclipai/shared";
import { conflict, notFound, unprocessable } from "../errors.js";
import { logActivity, publishActivity, type ActivityPublication } from "./activity-log.js";
import { writeApprovalChange } from "./approval-work-notifications.js";
import { readFactoryWorkflowDeliveryIssueId } from "./factory-workflow-engine.js";
import { factoryKnownRequirementKeys } from "./factory-decisions.js";
import { securityCheckTaskDescription, securityFixTaskDescription, securityRoutingTaskDescription } from "./factory-generation-prompts.js";
import { queueIssueAssignmentWakeup, type IssueAssignmentWakeupDeps } from "./issue-assignment-wakeup.js";
import { issueService } from "./issues.js";

/**
 * AI Software Factory — security findings and their evidence trail.
 *
 * Every report, status change and piece of evidence is an append-only event.
 * Agents report findings in a `security-findings` document on any task of the
 * project; each document revision is imported once (keyed by issue, revision
 * and entry) under the project's register lock. A finding reported again is
 * evidence on the existing one, and reopens it when it had been fixed.
 * People verify fixes and dismiss false positives; accepting a risk needs a
 * board approval, applied on the next read.
 */

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type FindingRow = typeof factorySecurityFindings.$inferSelect;

export interface FactorySecurityActor {
  userId: string | null;
}

export interface FactorySecurityDeps {
  wakeup?: IssueAssignmentWakeupDeps["wakeup"];
}

const UNPICKABLE_AGENT_STATUSES = new Set(["terminated", "pending_approval", "paused"]);
/** Task states in which a fix or re-check is still under way. */
const CLOSED_TASK_STATUSES = new Set(["done", "cancelled"]);
const BLOCKING_SEVERITIES = new Set(["critical", "high"]);

const MAX_REPORT_DOCUMENTS_PER_IMPORT = 100;

function actorFields(actor: FactorySecurityActor) {
  return { actorType: "user" as const, actorId: actor.userId ?? "board", responsibleUserIdOverride: actor.userId };
}

/** Locks the project's register row, creating it on first use. Serializes key allocation and imports. */
async function registerRow(tx: Tx, companyId: string, projectId: string) {
  await tx.insert(factorySecurityRegisters).values({ companyId, projectId }).onConflictDoNothing();
  const [register] = await tx.select().from(factorySecurityRegisters)
    .where(and(eq(factorySecurityRegisters.companyId, companyId), eq(factorySecurityRegisters.projectId, projectId)))
    .for("update");
  if (!register) throw new Error("Factory security register row missing after upsert");
  return register;
}

async function insertFinding(
  tx: Tx,
  companyId: string,
  projectId: string,
  input: CreateFactorySecurityFindingInput & { fingerprint: string },
  source: { issueId?: string | null; agentId?: string | null; userId?: string | null },
) {
  const register = await registerRow(tx, companyId, projectId);
  if (register.nextFindingNumber > MAX_FACTORY_SECURITY_FINDINGS_PER_PROJECT) {
    throw unprocessable(`A project can have at most ${MAX_FACTORY_SECURITY_FINDINGS_PER_PROJECT} security findings`);
  }
  const number = register.nextFindingNumber;
  await tx.update(factorySecurityRegisters).set({ nextFindingNumber: number + 1, updatedAt: new Date() })
    .where(eq(factorySecurityRegisters.id, register.id));
  const [row] = await tx.insert(factorySecurityFindings).values({
    companyId,
    projectId,
    number,
    key: factorySecurityFindingKey(number),
    ...input,
    sourceIssueId: source.issueId ?? null,
    reportedByAgentId: source.agentId ?? null,
    reportedByUserId: source.userId ?? null,
  }).returning();
  return row!;
}

function statusFields(to: FactorySecurityStatus, now: Date) {
  return { status: to, resolvedAt: isFactorySecurityResolved(to) ? now : null, updatedAt: now };
}

export function factorySecurityService(db: Db, deps: FactorySecurityDeps = {}) {
  const issuesSvc = issueService(db);

  async function requireProject(companyId: string, projectId: string) {
    const [project] = await db.select({ id: projects.id, name: projects.name }).from(projects)
      .where(and(eq(projects.companyId, companyId), eq(projects.id, projectId)));
    if (!project) throw notFound("Project not found");
    return project;
  }

  async function findingFor(tx: Tx | Db, companyId: string, projectId: string, findingId: string, lock = false) {
    const query = tx.select().from(factorySecurityFindings).where(and(
      eq(factorySecurityFindings.companyId, companyId), eq(factorySecurityFindings.projectId, projectId), eq(factorySecurityFindings.id, findingId),
    ));
    const [row] = lock ? await query.for("update") : await query;
    if (!row) throw notFound("Security finding not found");
    return row;
  }

  async function mutate<T>(work: (tx: Tx, publications: ActivityPublication[]) => Promise<T>) {
    const publications: ActivityPublication[] = [];
    const result = await db.transaction((tx) => work(tx, publications));
    for (const publication of publications) publishActivity(publication);
    return result;
  }

  /** Applies decided risk acceptance approvals. */
  async function reconcileRiskReviews(companyId: string, projectId: string) {
    const pending = await db.select({ id: factorySecurityFindings.id }).from(factorySecurityFindings).where(and(
      eq(factorySecurityFindings.companyId, companyId), eq(factorySecurityFindings.projectId, projectId), eq(factorySecurityFindings.status, "risk_review"),
    ));
    for (const { id } of pending) {
      await mutate(async (tx, publications) => {
        const finding = await findingFor(tx, companyId, projectId, id, true);
        if (finding.status !== "risk_review" || !finding.approvalId) return;
        const [approval] = await tx.select({ status: approvals.status, decisionNote: approvals.decisionNote, decidedByUserId: approvals.decidedByUserId })
          .from(approvals).where(and(eq(approvals.companyId, companyId), eq(approvals.id, finding.approvalId)));
        if (!approval || approval.status === "pending") return;
        const now = new Date();
        const to: FactorySecurityStatus = approval.status === "approved" ? "accepted_risk" : (finding.statusBeforeReview ?? "open");
        await tx.update(factorySecurityFindings).set({ ...statusFields(to, now), statusBeforeReview: null }).where(eq(factorySecurityFindings.id, finding.id));
        const note = approval.status === "approved"
          ? `Risk accepted by the board.${approval.decisionNote ? ` ${approval.decisionNote}` : ""}`
          : `Risk acceptance ${approval.status === "cancelled" ? "cancelled" : "rejected"}.${approval.decisionNote ? ` ${approval.decisionNote}` : ""}`;
        await tx.insert(factorySecurityEvents).values({
          companyId, projectId, findingId: finding.id, type: "status_changed", fromStatus: "risk_review", toStatus: to, note,
          actorUserId: approval.decidedByUserId,
        });
        await logActivity(tx as unknown as Db, {
          companyId, actorType: "system", actorId: "factory-security", responsibleUserIdOverride: approval.decidedByUserId,
          action: approval.status === "approved" ? "factory_security.risk_accepted" : "factory_security.risk_rejected",
          entityType: "project", entityId: projectId, details: { findingId: finding.id, key: finding.key, approvalId: finding.approvalId },
        }, publications);
      });
    }
  }

  /** Imports new revisions of `security-findings` documents on the project's tasks. */
  async function importTaskFindings(companyId: string, projectId: string) {
    const docs = await db.select({
      issueId: issues.id,
      revisionId: documents.latestRevisionId,
      body: documents.latestBody,
      agentId: documents.updatedByAgentId,
      createdByAgentId: documents.createdByAgentId,
    }).from(issueDocuments)
      .innerJoin(issues, and(eq(issues.id, issueDocuments.issueId), eq(issues.companyId, companyId)))
      .innerJoin(documents, and(eq(documents.id, issueDocuments.documentId), eq(documents.companyId, companyId)))
      .where(and(
        eq(issueDocuments.companyId, companyId),
        eq(issues.projectId, projectId),
        eq(issueDocuments.key, FACTORY_SECURITY_FINDINGS_DOCUMENT_KEY),
      ))
      .orderBy(asc(documents.updatedAt))
      .limit(MAX_REPORT_DOCUMENTS_PER_IMPORT);
    const warnings: string[] = [];
    if (docs.length === 0) return { imported: 0, warnings };
    const known = (await factoryKnownRequirementKeys(db, companyId, projectId)).keys;
    let imported = 0;
    for (const doc of docs) {
      const prefix = `${doc.issueId}:${doc.revisionId ?? "initial"}:`;
      const agentId = doc.agentId ?? doc.createdByAgentId ?? null;
      const docWarnings: string[] = [];
      await mutate(async (tx, publications) => {
        await registerRow(tx, companyId, projectId);
        const done = new Set((await tx.select({ sourceKey: factorySecurityEvents.sourceKey }).from(factorySecurityEvents).where(and(
          eq(factorySecurityEvents.companyId, companyId),
          eq(factorySecurityEvents.sourceIssueId, doc.issueId),
        ))).map((row) => row.sourceKey));
        const existing = await tx.select().from(factorySecurityFindings)
          .where(and(eq(factorySecurityFindings.companyId, companyId), eq(factorySecurityFindings.projectId, projectId)));
        const byKey = new Map(existing.map((row) => [row.key, row]));
        const byFingerprint = new Map(existing.map((row) => [row.fingerprint, row]));
        let parsed;
        try {
          parsed = parseFactorySecurityReport(doc.body, new Set(byKey.keys()), known);
        } catch (error) {
          docWarnings.push(`Task ${doc.issueId}: ${error instanceof Error ? error.message : "unreadable security report"}`);
          return;
        }
        // A revision already imported in full adds no warnings either.
        if (parsed.reports.length > 0 && parsed.reports.every((_, index) => done.has(`${prefix}${index}`))) return;
        docWarnings.push(...parsed.warnings);
        const now = new Date();
        let count = 0;
        for (const [index, report] of parsed.reports.entries()) {
          const sourceKey = `${prefix}${index}`;
          if (done.has(sourceKey)) continue;
          const event = { companyId, projectId, sourceIssueId: doc.issueId, sourceKey, actorAgentId: agentId };
          if (report.kind === "new") {
            const match = byFingerprint.get(report.fingerprint);
            if (!match) {
              const { kind: _kind, evidence, ...input } = report satisfies FactorySecurityNewFindingReport;
              const row = await insertFinding(tx, companyId, projectId, input, { issueId: doc.issueId, agentId });
              byKey.set(row.key, row);
              byFingerprint.set(row.fingerprint, row);
              await tx.insert(factorySecurityEvents).values({ ...event, findingId: row.id, type: "reported", toStatus: "open", note: evidence });
            } else if (match.status === "fixed" || match.status === "verified") {
              // Reported again after a fix: a regression.
              await tx.update(factorySecurityFindings).set(statusFields("open", now)).where(eq(factorySecurityFindings.id, match.id));
              await tx.insert(factorySecurityEvents).values({
                ...event, findingId: match.id, type: "status_changed", fromStatus: match.status, toStatus: "open",
                note: `Reported again after the fix; reopened.${report.evidence ? ` ${report.evidence}` : ""}`,
              });
              match.status = "open";
            } else {
              await tx.insert(factorySecurityEvents).values({ ...event, findingId: match.id, type: "reported_again", note: report.evidence });
            }
          } else {
            const finding = byKey.get(report.findingKey)!;
            if (report.status && canChangeFactorySecurityStatus(finding.status, report.status, "agent")) {
              await tx.update(factorySecurityFindings).set(statusFields(report.status, now)).where(eq(factorySecurityFindings.id, finding.id));
              await tx.insert(factorySecurityEvents).values({
                ...event, findingId: finding.id, type: "status_changed", fromStatus: finding.status, toStatus: report.status, note: report.evidence,
              });
              finding.status = report.status;
            } else {
              if (report.status && report.status !== finding.status) {
                docWarnings.push(`Kept ${finding.key} as ${finding.status.replace(/_/g, " ")}: an agent cannot move it to ${report.status.replace(/_/g, " ")}.`);
              }
              await tx.insert(factorySecurityEvents).values({ ...event, findingId: finding.id, type: "evidence", note: report.evidence || `Reported ${report.status ?? "an update"}.` });
            }
          }
          count += 1;
        }
        if (count > 0) {
          imported += count;
          await logActivity(tx as unknown as Db, {
            companyId, actorType: "system", actorId: "factory-security", action: "factory_security.report_imported",
            entityType: "issue", entityId: doc.issueId, details: { projectId, entries: count },
          }, publications);
        }
      });
      warnings.push(...docWarnings);
    }
    return { imported, warnings };
  }

  /** The first usable agent, by createdAt, whose role comes earliest in `roles`; `avoid` is used only when nobody else fits. */
  async function agentByRoles(companyId: string, roles: readonly string[], avoid?: string | null) {
    const rows = (await db.select({ id: agents.id, name: agents.name, role: agents.role, status: agents.status }).from(agents)
      .where(eq(agents.companyId, companyId)).orderBy(asc(agents.createdAt)))
      .filter((row) => !UNPICKABLE_AGENT_STATUSES.has(row.status));
    for (const pool of [rows.filter((row) => row.id !== avoid), rows]) {
      for (const role of roles) {
        const match = pool.find((row) => row.role === role);
        if (match) return match;
      }
    }
    return null;
  }

  /** The project's latest delivery task (the manager's handover), so fixes show up as its subtasks. */
  /**
   * The project's delivery: a legacy handover (the manager runs delivery and
   * plans fixes into it while it runs), or a delivery workflow, whose run
   * files its tasks under one "Deliver" issue.
   */
  async function latestHandover(tx: Tx | Db, companyId: string, projectId: string) {
    const [job] = await tx.select({ kind: factoryGenerationJobs.kind, issueId: factoryGenerationJobs.issueId, status: factoryGenerationJobs.status, agentId: factoryGenerationJobs.agentId, result: factoryGenerationJobs.result })
      .from(factoryGenerationJobs).where(and(
        eq(factoryGenerationJobs.companyId, companyId), eq(factoryGenerationJobs.projectId, projectId),
        inArray(factoryGenerationJobs.kind, ["handover", "delivery_workflow"]),
      )).orderBy(desc(factoryGenerationJobs.createdAt)).limit(1);
    if (!job) return null;
    if (job.kind === "handover") return { issueId: job.issueId, status: job.status, agentId: job.agentId };
    const workflowId = (job.result as { workflowId?: unknown } | null)?.workflowId;
    if (typeof workflowId !== "string") return null;
    const [run] = await tx.select({ triggerPayload: factoryWorkflowExecutions.triggerPayload }).from(factoryWorkflowExecutions)
      .where(and(eq(factoryWorkflowExecutions.companyId, companyId), eq(factoryWorkflowExecutions.workflowId, workflowId)))
      .orderBy(desc(factoryWorkflowExecutions.createdAt)).limit(1);
    // No manager routing: the workflow engine, not the manager, runs these tasks.
    return { issueId: run ? readFactoryWorkflowDeliveryIssueId(run.triggerPayload) : null, status: "workflow", agentId: null };
  }

  async function deliveryIssueId(tx: Tx | Db, companyId: string, projectId: string) {
    return (await latestHandover(tx, companyId, projectId))?.issueId ?? null;
  }

  function wake(issue: { id: string; assigneeAgentId: string | null; status: string }, actor: FactorySecurityActor) {
    if (!deps.wakeup) return;
    void queueIssueAssignmentWakeup({
      heartbeat: { wakeup: deps.wakeup },
      issue,
      reason: "issue_assigned",
      mutation: "create",
      contextSource: "factory_security.task",
      requestedByActorType: "user",
      requestedByActorId: actor.userId ?? "board",
    });
  }

  async function taskStatus(tx: Tx | Db, issueId: string | null) {
    if (!issueId) return null;
    const [row] = await tx.select({ status: issues.status, identifier: issues.identifier, createdAt: issues.createdAt }).from(issues).where(eq(issues.id, issueId));
    return row ?? null;
  }

  function findingForTask(finding: FindingRow) {
    return {
      key: finding.key, title: finding.title, severity: finding.severity, category: finding.category, location: finding.location,
      description: finding.description, recommendation: finding.recommendation, requirementKeys: finding.requirementKeys,
    };
  }

  /**
   * Sends one finding to an agent to fix: a task under the delivery task,
   * assigned by role. Returns null when the finding is not fixable or a fix
   * is already under way.
   */
  async function dispatchFix(companyId: string, projectId: string, findingId: string, actor: FactorySecurityActor, options: { strict: boolean }) {
    const project = await requireProject(companyId, projectId);
    const preview = await findingFor(db, companyId, projectId, findingId);
    // While the manager is delivering, it owns the plan: it folds the fix into the
    // build task for code not written yet, or assigns a fix for code that exists.
    const handover = await latestHandover(db, companyId, projectId);
    const [manager] = handover?.status === "running" && handover.agentId
      ? (await db.select({ id: agents.id, name: agents.name, status: agents.status }).from(agents).where(eq(agents.id, handover.agentId)))
        .filter((row) => !UNPICKABLE_AGENT_STATUSES.has(row.status))
      : [];
    const routed = Boolean(manager);
    const agent = manager ?? await agentByRoles(companyId, factorySecurityFixRoles(preview.category));
    if (!agent) {
      throw unprocessable("Add an engineer or DevOps agent to fix security findings.", { code: "no_fix_agent" });
    }
    const [deliveryIssue] = handover?.issueId
      ? await db.select({ identifier: issues.identifier }).from(issues).where(eq(issues.id, handover.issueId))
      : [];
    const publications: ActivityPublication[] = [];
    const created = await db.transaction(async (tx) => {
      const finding = await findingFor(tx, companyId, projectId, findingId, true);
      if (!isFactorySecurityFixable(finding.status)) {
        if (options.strict) throw conflict(`${finding.key} is ${finding.status.replace(/_/g, " ")}; only open findings can be sent for a fix.`);
        return null;
      }
      // In progress after a fix task finished: a build task owns the fix now; reopen it to send again.
      if (finding.status === "in_progress" && finding.fixIssueId) {
        if (options.strict) throw conflict(`${finding.key} is already being fixed in delivery. Reopen it to send it again.`);
        return null;
      }
      const current = await taskStatus(tx, finding.fixIssueId);
      if (current && !CLOSED_TASK_STATUSES.has(current.status)) {
        if (options.strict) throw conflict(`${finding.key} already has a fix task (${current.identifier ?? "open"}).`);
        return null;
      }
      const issue = await issuesSvc.create(companyId, {
        title: (routed ? `Plan the fix for ${finding.key}: ${finding.title}` : `Fix ${finding.key}: ${finding.title}`).slice(0, 250),
        description: routed
          ? securityRoutingTaskDescription({ projectName: project.name, finding: findingForTask(finding), deliveryIssue: deliveryIssue?.identifier ?? null })
          : securityFixTaskDescription({ projectName: project.name, finding: findingForTask(finding) }),
        status: "todo",
        priority: BLOCKING_SEVERITIES.has(finding.severity) ? "high" : "medium",
        projectId,
        parentId: await deliveryIssueId(tx, companyId, projectId),
        assigneeAgentId: agent.id,
        createdByUserId: actor.userId,
      }, tx);
      await tx.update(factorySecurityFindings).set({ fixIssueId: issue.id, checkIssueId: null, updatedAt: new Date() })
        .where(eq(factorySecurityFindings.id, finding.id));
      await tx.insert(factorySecurityEvents).values({
        companyId, projectId, findingId: finding.id, type: "evidence", actorUserId: actor.userId,
        note: routed
          ? `Sent to ${agent.name} to plan the fix into delivery (${issue.identifier ?? "a new task"}).`
          : `Sent to ${agent.name} to fix in ${issue.identifier ?? "a new task"}.`,
      });
      await logActivity(tx as unknown as Db, {
        companyId, ...actorFields(actor), action: "factory_security.fix_requested", entityType: "project", entityId: projectId,
        details: { findingId: finding.id, key: finding.key, issueId: issue.id, agentId: agent.id, routedToManager: routed },
      }, publications);
      return issue;
    });
    for (const publication of publications) publishActivity(publication);
    if (created) wake({ id: created.id, assigneeAgentId: created.assigneeAgentId ?? null, status: created.status }, actor);
    return created;
  }

  /**
   * A fixed finding whose fix came from a fix task gets a re-check task, once
   * per fix, assigned to a security-minded agent other than the fixer.
   */
  async function ensureChecks(companyId: string, projectId: string) {
    const due = await db.select({ id: factorySecurityFindings.id }).from(factorySecurityFindings).where(and(
      eq(factorySecurityFindings.companyId, companyId), eq(factorySecurityFindings.projectId, projectId), eq(factorySecurityFindings.status, "fixed"),
    ));
    if (due.length === 0) return;
    const project = await requireProject(companyId, projectId);
    for (const { id } of due) {
      const publications: ActivityPublication[] = [];
      const created = await db.transaction(async (tx) => {
        const finding = await findingFor(tx, companyId, projectId, id, true);
        if (finding.status !== "fixed" || !finding.fixIssueId) return null;
        // One re-check per fix: a check created after the finding was last marked fixed counts.
        const check = await taskStatus(tx, finding.checkIssueId);
        if (check && check.createdAt >= finding.updatedAt) return null;
        // The task that reported the fix: the fix task, or the build task the manager folded it into.
        const [fixedEvent] = await tx.select({ sourceIssueId: factorySecurityEvents.sourceIssueId, actorAgentId: factorySecurityEvents.actorAgentId })
          .from(factorySecurityEvents)
          .where(and(eq(factorySecurityEvents.findingId, finding.id), eq(factorySecurityEvents.type, "status_changed"), eq(factorySecurityEvents.toStatus, "fixed")))
          .orderBy(desc(factorySecurityEvents.createdAt)).limit(1);
        const fixIssueId = fixedEvent?.sourceIssueId ?? finding.fixIssueId;
        const fix = await tx.select({ assigneeAgentId: issues.assigneeAgentId, identifier: issues.identifier }).from(issues).where(eq(issues.id, fixIssueId));
        const agent = await agentByRoles(companyId, FACTORY_SECURITY_CHECK_ROLES, fixedEvent?.actorAgentId ?? fix[0]?.assigneeAgentId);
        if (!agent) return null;
        const issue = await issuesSvc.create(companyId, {
          title: `Re-check ${finding.key}: ${finding.title}`.slice(0, 250),
          description: securityCheckTaskDescription({ projectName: project.name, finding: findingForTask(finding), fixIssue: fix[0]?.identifier ?? null }),
          status: "todo",
          priority: BLOCKING_SEVERITIES.has(finding.severity) ? "high" : "medium",
          projectId,
          parentId: await deliveryIssueId(tx, companyId, projectId),
          assigneeAgentId: agent.id,
          createdByUserId: null,
        }, tx);
        // Keep updatedAt: it marks when the finding was fixed.
        await tx.update(factorySecurityFindings).set({ checkIssueId: issue.id }).where(eq(factorySecurityFindings.id, finding.id));
        await tx.insert(factorySecurityEvents).values({
          companyId, projectId, findingId: finding.id, type: "evidence",
          note: `Sent to ${agent.name} to re-check the fix in ${issue.identifier ?? "a new task"}.`,
        });
        await logActivity(tx as unknown as Db, {
          companyId, actorType: "system", actorId: "factory-security", action: "factory_security.check_requested", entityType: "project", entityId: projectId,
          details: { findingId: finding.id, key: finding.key, issueId: issue.id, agentId: agent.id },
        }, publications);
        return issue;
      });
      for (const publication of publications) publishActivity(publication);
      if (created) wake({ id: created.id, assigneeAgentId: created.assigneeAgentId ?? null, status: created.status }, { userId: null });
    }
  }

  async function read(companyId: string, projectId: string) {
    const project = await requireProject(companyId, projectId);
    await reconcileRiskReviews(companyId, projectId);
    const importReport = await importTaskFindings(companyId, projectId);
    await ensureChecks(companyId, projectId);
    const fixIssues = alias(issues, "fix_issues");
    const checkIssues = alias(issues, "check_issues");
    const fixAgents = alias(agents, "fix_agents");
    const checkAgents = alias(agents, "check_agents");
    const rows = await db.select({
      finding: factorySecurityFindings,
      fixTask: { id: fixIssues.id, identifier: fixIssues.identifier, title: fixIssues.title, status: fixIssues.status, agentName: fixAgents.name },
      checkTask: { id: checkIssues.id, identifier: checkIssues.identifier, title: checkIssues.title, status: checkIssues.status, agentName: checkAgents.name },
    }).from(factorySecurityFindings)
      .leftJoin(fixIssues, eq(fixIssues.id, factorySecurityFindings.fixIssueId))
      .leftJoin(fixAgents, eq(fixAgents.id, fixIssues.assigneeAgentId))
      .leftJoin(checkIssues, eq(checkIssues.id, factorySecurityFindings.checkIssueId))
      .leftJoin(checkAgents, eq(checkAgents.id, checkIssues.assigneeAgentId))
      .where(and(eq(factorySecurityFindings.companyId, companyId), eq(factorySecurityFindings.projectId, projectId)))
      .orderBy(asc(factorySecurityFindings.number));
    const findings = rows.map((row) => row.finding);
    const tasks = new Map(rows.map((row) => [row.finding.id, {
      fixTask: row.fixTask?.id ? row.fixTask : null,
      checkTask: row.checkTask?.id ? row.checkTask : null,
    }]));
    const events = await db.select({
      id: factorySecurityEvents.id,
      findingId: factorySecurityEvents.findingId,
      type: factorySecurityEvents.type,
      fromStatus: factorySecurityEvents.fromStatus,
      toStatus: factorySecurityEvents.toStatus,
      note: factorySecurityEvents.note,
      url: factorySecurityEvents.url,
      sourceIssueId: factorySecurityEvents.sourceIssueId,
      sourceIssueIdentifier: issues.identifier,
      actorAgentId: factorySecurityEvents.actorAgentId,
      actorAgentName: agents.name,
      actorUserId: factorySecurityEvents.actorUserId,
      createdAt: factorySecurityEvents.createdAt,
    }).from(factorySecurityEvents)
      .leftJoin(issues, eq(issues.id, factorySecurityEvents.sourceIssueId))
      .leftJoin(agents, eq(agents.id, factorySecurityEvents.actorAgentId))
      .where(and(eq(factorySecurityEvents.companyId, companyId), eq(factorySecurityEvents.projectId, projectId)))
      .orderBy(asc(factorySecurityEvents.createdAt));
    const { keys } = await factoryKnownRequirementKeys(db, companyId, projectId);
    return {
      project,
      findings: findings.map((finding) => ({ ...finding, ...tasks.get(finding.id)!, events: events.filter((event) => event.findingId === finding.id) })),
      summary: summarizeFactorySecurity(findings),
      requirementKeys: [...keys].sort(),
      importWarnings: importReport.warnings.slice(0, 20),
    };
  }

  async function assertKnownRequirements(companyId: string, projectId: string, keys: string[] | undefined) {
    if (!keys || keys.length === 0) return;
    const known = (await factoryKnownRequirementKeys(db, companyId, projectId)).keys;
    const unknown = keys.filter((key) => !known.has(key));
    if (unknown.length > 0) throw unprocessable(`Unknown requirement keys: ${unknown.join(", ")}.`, { requirementKeys: unknown });
  }

  return {
    read,
    reconcileRiskReviews,
    importTaskFindings,

    async createFinding(companyId: string, projectId: string, actor: FactorySecurityActor, input: CreateFactorySecurityFindingInput) {
      await requireProject(companyId, projectId);
      await assertKnownRequirements(companyId, projectId, input.requirementKeys);
      const fingerprint = factorySecurityFingerprint(input);
      return mutate(async (tx, publications) => {
        await registerRow(tx, companyId, projectId);
        const [duplicate] = await tx.select({ key: factorySecurityFindings.key }).from(factorySecurityFindings).where(and(
          eq(factorySecurityFindings.companyId, companyId), eq(factorySecurityFindings.projectId, projectId), eq(factorySecurityFindings.fingerprint, fingerprint),
        ));
        if (duplicate) throw conflict(`This finding is already recorded as ${duplicate.key}. Add evidence to it instead.`, { key: duplicate.key });
        const row = await insertFinding(tx, companyId, projectId, { ...input, fingerprint }, { userId: actor.userId });
        await tx.insert(factorySecurityEvents).values({ companyId, projectId, findingId: row.id, type: "reported", toStatus: "open", actorUserId: actor.userId });
        await logActivity(tx as unknown as Db, {
          companyId, ...actorFields(actor), action: "factory_security.finding_reported", entityType: "project", entityId: projectId,
          details: { findingId: row.id, key: row.key, severity: row.severity },
        }, publications);
        return row;
      });
    },

    async updateFinding(companyId: string, projectId: string, findingId: string, actor: FactorySecurityActor, input: UpdateFactorySecurityFindingInput) {
      await requireProject(companyId, projectId);
      await assertKnownRequirements(companyId, projectId, input.requirementKeys);
      return mutate(async (tx, publications) => {
        const finding = await findingFor(tx, companyId, projectId, findingId, true);
        if (finding.status === "risk_review") throw conflict("The risk acceptance for this finding is in review.");
        const changes = Object.entries(input).filter(([field, value]) => JSON.stringify(value) !== JSON.stringify(finding[field as keyof FindingRow]));
        if (changes.length === 0) return finding;
        const [row] = await tx.update(factorySecurityFindings).set({ ...input, updatedAt: new Date() }).where(eq(factorySecurityFindings.id, finding.id)).returning();
        const severityNote = input.severity && input.severity !== finding.severity ? ` Severity ${finding.severity} → ${input.severity}.` : "";
        await tx.insert(factorySecurityEvents).values({
          companyId, projectId, findingId: finding.id, type: "updated", actorUserId: actor.userId,
          note: `Updated ${changes.map(([field]) => field).join(", ")}.${severityNote}`,
        });
        await logActivity(tx as unknown as Db, {
          companyId, ...actorFields(actor), action: "factory_security.finding_updated", entityType: "project", entityId: projectId,
          details: { findingId: finding.id, key: finding.key, fields: changes.map(([field]) => field) },
        }, publications);
        return row!;
      });
    },

    async changeStatus(companyId: string, projectId: string, findingId: string, actor: FactorySecurityActor, input: ChangeFactorySecurityStatusInput) {
      await requireProject(companyId, projectId);
      await mutate(async (tx, publications) => {
        const finding = await findingFor(tx, companyId, projectId, findingId, true);
        if (!canChangeFactorySecurityStatus(finding.status, input.status, "user")) {
          throw conflict(input.status === "verified"
            ? "Only a fixed finding can be verified."
            : `A finding that is ${finding.status.replace(/_/g, " ")} cannot be moved to ${input.status.replace(/_/g, " ")}.`);
        }
        await tx.update(factorySecurityFindings).set(statusFields(input.status, new Date())).where(eq(factorySecurityFindings.id, finding.id));
        await tx.insert(factorySecurityEvents).values({
          companyId, projectId, findingId: finding.id, type: "status_changed", fromStatus: finding.status, toStatus: input.status,
          note: input.note, url: input.url ?? null, actorUserId: actor.userId,
        });
        await logActivity(tx as unknown as Db, {
          companyId, ...actorFields(actor), action: "factory_security.status_changed", entityType: "project", entityId: projectId,
          details: { findingId: finding.id, key: finding.key, from: finding.status, to: input.status },
        }, publications);
      });
      return read(companyId, projectId);
    },

    async addEvidence(companyId: string, projectId: string, findingId: string, actor: FactorySecurityActor, input: AddFactorySecurityEvidenceInput) {
      await requireProject(companyId, projectId);
      await mutate(async (tx, publications) => {
        const finding = await findingFor(tx, companyId, projectId, findingId);
        await tx.insert(factorySecurityEvents).values({
          companyId, projectId, findingId: finding.id, type: "evidence", note: input.note, url: input.url ?? null, actorUserId: actor.userId,
        });
        await logActivity(tx as unknown as Db, {
          companyId, ...actorFields(actor), action: "factory_security.evidence_added", entityType: "project", entityId: projectId,
          details: { findingId: finding.id, key: finding.key },
        }, publications);
      });
      return read(companyId, projectId);
    },

    /** Asks the board to accept the risk of an unresolved finding. */
    async requestRiskAcceptance(companyId: string, projectId: string, findingId: string, actor: FactorySecurityActor, input: RequestFactorySecurityRiskAcceptanceInput) {
      const project = await requireProject(companyId, projectId);
      const publications: ActivityPublication[] = [];
      await writeApprovalChange(db, companyId, async (write) => {
        const tx = write as unknown as Tx;
        const finding = await findingFor(tx, companyId, projectId, findingId, true);
        if (finding.status === "risk_review") throw conflict("A risk acceptance for this finding is already in review.");
        if (isFactorySecurityResolved(finding.status)) throw conflict("This finding is already resolved.");
        const [approval] = await tx.insert(approvals).values({
          companyId,
          type: "request_board_approval",
          requestedByUserId: actor.userId,
          status: "pending",
          payload: {
            title: `Accept security risk ${finding.key} (${finding.severity}) in ${project.name}`,
            summary: [
              `${finding.key} [${finding.severity}, ${finding.category.replace(/_/g, " ")}] ${finding.title}`,
              ...(finding.location ? [`Location: ${finding.location}`] : []),
              ...(finding.description ? ["", finding.description] : []),
              "",
              `Rationale: ${input.rationale}`,
            ].join("\n"),
            recommendedAction: "Approve only if the residual risk is understood and acceptable; reject to keep the finding open for a fix.",
            nextActionOnApproval: `${finding.key} is closed as an accepted risk and no longer blocks a release.`,
            factorySecurityRisk: { projectId, findingId: finding.id, key: finding.key, severity: finding.severity },
          },
        }).returning();
        await tx.update(factorySecurityFindings).set({
          status: "risk_review", statusBeforeReview: finding.status, approvalId: approval!.id, riskRationale: input.rationale, updatedAt: new Date(),
        }).where(eq(factorySecurityFindings.id, finding.id));
        await tx.insert(factorySecurityEvents).values({
          companyId, projectId, findingId: finding.id, type: "status_changed", fromStatus: finding.status, toStatus: "risk_review",
          note: `Risk acceptance requested: ${input.rationale}`, actorUserId: actor.userId,
        });
        await logActivity(tx as unknown as Db, {
          companyId, ...actorFields(actor), action: "factory_security.risk_acceptance_requested", entityType: "project", entityId: projectId,
          details: { findingId: finding.id, key: finding.key, approvalId: approval!.id },
        }, publications);
        await logActivity(tx as unknown as Db, {
          companyId, ...actorFields(actor), action: "approval.created", entityType: "approval", entityId: approval!.id,
          details: { type: approval!.type, projectId, factorySecurityRisk: true },
        }, publications);
      });
      for (const publication of publications) publishActivity(publication);
      return read(companyId, projectId);
    },

    /** Sends one finding to an agent to fix. */
    async requestFix(companyId: string, projectId: string, findingId: string, actor: FactorySecurityActor) {
      await dispatchFix(companyId, projectId, findingId, actor, { strict: true });
      return read(companyId, projectId);
    },

    /** Sends every open critical and high finding without a fix under way to agents. */
    async requestBlockingFixes(companyId: string, projectId: string, actor: FactorySecurityActor) {
      await requireProject(companyId, projectId);
      const blocking = await db.select({ id: factorySecurityFindings.id }).from(factorySecurityFindings).where(and(
        eq(factorySecurityFindings.companyId, companyId), eq(factorySecurityFindings.projectId, projectId),
        inArray(factorySecurityFindings.severity, ["critical", "high"]), inArray(factorySecurityFindings.status, ["open", "in_progress"]),
      )).orderBy(asc(factorySecurityFindings.number));
      let sent = 0;
      for (const { id } of blocking) {
        if (await dispatchFix(companyId, projectId, id, actor, { strict: false })) sent += 1;
      }
      return { ...(await read(companyId, projectId)), sent };
    },

    /** Per-project security summary for the Command Center. */
    async summaries(companyId: string, projectIds: string[]) {
      const result = new Map<string, FactorySecuritySummary>();
      if (projectIds.length === 0) return result;
      const rows = await db.select({ projectId: factorySecurityFindings.projectId, severity: factorySecurityFindings.severity, status: factorySecurityFindings.status })
        .from(factorySecurityFindings)
        .where(and(eq(factorySecurityFindings.companyId, companyId), inArray(factorySecurityFindings.projectId, projectIds)))
        .orderBy(desc(factorySecurityFindings.number));
      for (const projectId of projectIds) {
        const projectRows = rows.filter((row) => row.projectId === projectId);
        if (projectRows.length > 0) result.set(projectId, summarizeFactorySecurity(projectRows));
      }
      return result;
    },
  };
}

