import { and, desc, eq, inArray, notInArray, sql } from "drizzle-orm";
import {
  approvals,
  factoryProjectDocuments,
  factoryProjectSpecs,
  factoryReleases,
  issues,
  projects,
  type Db,
} from "@paperclipai/db";
import {
  computeFactoryReleaseReadiness,
  formatFactoryReleaseChecklist,
  type CreateFactoryReleaseInput,
  type FactoryReleaseReadiness,
  type FactoryReleaseStatus,
} from "@paperclipai/shared";
import { conflict, notFound, unprocessable } from "../errors.js";
import { logActivity, publishActivity, type ActivityPublication } from "./activity-log.js";
import { writeApprovalChange } from "./approval-work-notifications.js";
import { factoryDecisionService } from "./factory-decisions.js";
import { factoryDesignService } from "./factory-design.js";
import { factorySecurityService } from "./factory-security.js";
import { factoryTestingService } from "./factory-testing.js";

/**
 * AI Software Factory — release readiness and sign-off.
 *
 * Readiness is computed from the other Factory modules each time it is read;
 * submitting a release freezes it on the release row and asks the board to
 * sign the release off. Required checks must pass, or the requester records an
 * override reason that the approver sees.
 */

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

export interface FactoryReleaseActor {
  userId: string | null;
}

const CLOSED_TASK_STATUSES = ["done", "cancelled"];

export function factoryReleaseService(db: Db) {
  async function requireProject(companyId: string, projectId: string) {
    const [project] = await db.select({ id: projects.id, name: projects.name }).from(projects)
      .where(and(eq(projects.companyId, companyId), eq(projects.id, projectId)));
    if (!project) throw notFound("Project not found");
    return project;
  }

  /** Builds the live readiness report. Reading the module registers also imports any pending agent reports. */
  async function readiness(companyId: string, projectId: string): Promise<FactoryReleaseReadiness> {
    const [spec] = await db.select({ baselineVersion: factoryProjectSpecs.baselineVersion, status: factoryProjectSpecs.status }).from(factoryProjectSpecs)
      .where(and(eq(factoryProjectSpecs.companyId, companyId), eq(factoryProjectSpecs.projectId, projectId)));
    const docs = await db.select({ kind: factoryProjectDocuments.kind, status: factoryProjectDocuments.status, approvedVersion: factoryProjectDocuments.approvedVersion })
      .from(factoryProjectDocuments)
      .where(and(eq(factoryProjectDocuments.companyId, companyId), eq(factoryProjectDocuments.projectId, projectId)));
    const tests = await factoryTestingService(db).read(companyId, projectId);
    const security = await factorySecurityService(db).read(companyId, projectId);
    const decisions = await factoryDecisionService(db).read(companyId, projectId);
    const design = await factoryDesignService(db).read(companyId, projectId);
    const [open] = await db.select({ count: sql<number>`count(*)::int` }).from(issues).where(and(
      eq(issues.companyId, companyId), eq(issues.projectId, projectId), notInArray(issues.status, CLOSED_TASK_STATUSES),
    ));
    const reviewsInProgress = [
      ...(spec?.status === "in_review" ? ["specification"] : []),
      ...docs.filter((doc) => doc.status === "in_review").map((doc) => doc.kind.toUpperCase()),
      ...(tests.plan.status === "in_review" ? ["test plan"] : []),
      ...(decisions.log.status === "in_review" ? ["decisions"] : []),
      ...(design.brief.status === "in_review" ? ["design"] : []),
      ...(security.findings.some((finding) => finding.status === "risk_review") ? ["security risk acceptance"] : []),
    ];
    const approvedDoc = (kind: string) => docs.find((doc) => doc.kind === kind)?.approvedVersion ?? 0;
    return computeFactoryReleaseReadiness({
      specVersion: spec?.baselineVersion ?? 0,
      srdVersion: approvedDoc("srd"),
      sldVersion: approvedDoc("sld"),
      testPlanVersion: tests.plan.baselineVersion,
      testCaseCount: tests.testCases.length,
      trace: tests.traceability.rows.map((row) => ({ key: row.key, priority: row.priority, status: row.status })),
      security: security.summary,
      decisions: { baselineVersion: decisions.log.baselineVersion, drafts: decisions.summary.drafts },
      design: {
        started: design.brief.version > 0 || design.artifacts.length > 0,
        approvedVersion: design.brief.approvedVersion,
        pendingChanges: design.pendingChanges.brief || design.pendingChanges.artifacts.length > 0,
      },
      openTasks: open?.count ?? 0,
      reviewsInProgress,
    });
  }

  /** Applies a decided sign-off approval to the release in review. */
  async function reconcile(companyId: string, projectId: string) {
    const publications: ActivityPublication[] = [];
    await db.transaction(async (tx) => {
      const [release] = await tx.select().from(factoryReleases).where(and(
        eq(factoryReleases.companyId, companyId), eq(factoryReleases.projectId, projectId), eq(factoryReleases.status, "in_review"),
      )).for("update");
      if (!release?.approvalId) return;
      const [approval] = await tx.select({ status: approvals.status, decisionNote: approvals.decisionNote, decidedByUserId: approvals.decidedByUserId, decidedAt: approvals.decidedAt })
        .from(approvals).where(and(eq(approvals.companyId, companyId), eq(approvals.id, release.approvalId)));
      if (!approval || approval.status === "pending") return;
      const status: FactoryReleaseStatus = approval.status === "approved" ? "approved" : approval.status === "cancelled" ? "cancelled" : "rejected";
      const now = new Date();
      await tx.update(factoryReleases).set({
        status, decisionNote: approval.decisionNote, decidedByUserId: approval.decidedByUserId, decidedAt: approval.decidedAt ?? now, updatedAt: now,
      }).where(eq(factoryReleases.id, release.id));
      await logActivity(tx as unknown as Db, {
        companyId, actorType: "system", actorId: "factory-release", responsibleUserIdOverride: approval.decidedByUserId,
        action: `factory_release.${status}`, entityType: "project", entityId: projectId,
        details: { releaseId: release.id, version: release.version, approvalId: release.approvalId },
      }, publications);
    });
    for (const publication of publications) publishActivity(publication);
  }

  async function read(companyId: string, projectId: string) {
    const project = await requireProject(companyId, projectId);
    await reconcile(companyId, projectId);
    const releases = await db.select().from(factoryReleases)
      .where(and(eq(factoryReleases.companyId, companyId), eq(factoryReleases.projectId, projectId)))
      .orderBy(desc(factoryReleases.createdAt))
      .limit(50);
    return { project, readiness: await readiness(companyId, projectId), releases };
  }

  return {
    read,
    reconcile,

    /** Submits a release for board sign-off with the current readiness frozen on it. */
    async submit(companyId: string, projectId: string, actor: FactoryReleaseActor, input: CreateFactoryReleaseInput) {
      const project = await requireProject(companyId, projectId);
      await reconcile(companyId, projectId);
      const report = await readiness(companyId, projectId);
      const failedRequired = report.checks.filter((check) => check.level === "required" && !check.passed);
      if (failedRequired.length > 0 && !input.overrideReason) {
        throw unprocessable(
          `Not ready to release: ${failedRequired.map((check) => check.label).join("; ")}. Fix these, or give an override reason.`,
          { failedChecks: failedRequired.map((check) => check.key) },
        );
      }
      const publications: ActivityPublication[] = [];
      await writeApprovalChange(db, companyId, async (write) => {
        const tx = write as unknown as Tx;
        // Serialize submissions per project.
        await tx.select({ id: projects.id }).from(projects).where(and(eq(projects.companyId, companyId), eq(projects.id, projectId))).for("update");
        const live = await tx.select({ version: factoryReleases.version, status: factoryReleases.status }).from(factoryReleases).where(and(
          eq(factoryReleases.companyId, companyId), eq(factoryReleases.projectId, projectId), inArray(factoryReleases.status, ["in_review", "approved"]),
        ));
        if (live.some((row) => row.status === "in_review")) throw conflict("A release is already waiting for sign-off.");
        if (live.some((row) => row.version === input.version)) throw conflict(`Release ${input.version} is already signed off. Use a new version.`);
        const overridden = failedRequired.length > 0;
        const [approval] = await tx.insert(approvals).values({
          companyId,
          type: "request_board_approval",
          requestedByUserId: actor.userId,
          status: "pending",
          payload: {
            title: `Sign off release ${input.version} of ${project.name}`,
            summary: [
              overridden
                ? `NOT READY: ${failedRequired.length} required check${failedRequired.length === 1 ? "" : "s"} failing. Override reason: ${input.overrideReason}`
                : "All required readiness checks pass.",
              "",
              formatFactoryReleaseChecklist(report),
              ...(input.notes ? ["", "Release notes:", input.notes.slice(0, 4_000)] : []),
            ].join("\n"),
            recommendedAction: overridden
              ? "Required checks are failing. Approve only if you accept releasing with the gaps listed above."
              : "Review the readiness report and release notes, then approve to sign the release off.",
            nextActionOnApproval: `Release ${input.version} is signed off with this readiness report on record.`,
            factoryRelease: { projectId, version: input.version, ready: report.ready, failedChecks: failedRequired.map((check) => check.key) },
          },
        }).returning();
        const [release] = await tx.insert(factoryReleases).values({
          companyId, projectId, version: input.version, notes: input.notes, status: "in_review", approvalId: approval!.id,
          readiness: report, ready: report.ready, overrideReason: overridden ? input.overrideReason! : null, requestedByUserId: actor.userId,
        }).returning();
        await logActivity(tx as unknown as Db, {
          companyId, actorType: "user", actorId: actor.userId ?? "board", responsibleUserIdOverride: actor.userId,
          action: "factory_release.submitted", entityType: "project", entityId: projectId,
          details: { releaseId: release!.id, version: input.version, approvalId: approval!.id, ready: report.ready, overridden },
        }, publications);
        await logActivity(tx as unknown as Db, {
          companyId, actorType: "user", actorId: actor.userId ?? "board", responsibleUserIdOverride: actor.userId,
          action: "approval.created", entityType: "approval", entityId: approval!.id,
          details: { type: approval!.type, projectId, factoryRelease: true },
        }, publications);
      });
      for (const publication of publications) publishActivity(publication);
      return read(companyId, projectId);
    },

    /** Latest release per project for the Command Center. */
    async summaries(companyId: string, projectIds: string[]) {
      const result = new Map<string, { version: string; status: FactoryReleaseStatus; ready: boolean; decidedAt: Date | null }>();
      if (projectIds.length === 0) return result;
      const rows = await db.selectDistinctOn([factoryReleases.projectId], {
        projectId: factoryReleases.projectId, version: factoryReleases.version, status: factoryReleases.status, ready: factoryReleases.ready, decidedAt: factoryReleases.decidedAt,
      }).from(factoryReleases)
        .where(and(eq(factoryReleases.companyId, companyId), inArray(factoryReleases.projectId, projectIds)))
        .orderBy(factoryReleases.projectId, desc(factoryReleases.createdAt));
      for (const row of rows) {
        result.set(row.projectId, { version: row.version, status: row.status as FactoryReleaseStatus, ready: row.ready, decidedAt: row.decidedAt });
      }
      return result;
    },
  };
}
