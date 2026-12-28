import { and, asc, desc, eq, inArray } from "drizzle-orm";
import {
  agents,
  approvals,
  documents,
  factorySecurityEvents,
  factorySecurityFindings,
  factorySecurityRegisters,
  issueDocuments,
  issues,
  projects,
  type Db,
} from "@paperclipai/db";
import {
  FACTORY_SECURITY_FINDINGS_DOCUMENT_KEY,
  MAX_FACTORY_SECURITY_FINDINGS_PER_PROJECT,
  canChangeFactorySecurityStatus,
  factorySecurityFindingKey,
  factorySecurityFingerprint,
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
import { factoryKnownRequirementKeys } from "./factory-decisions.js";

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

export function factorySecurityService(db: Db) {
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

  async function read(companyId: string, projectId: string) {
    const project = await requireProject(companyId, projectId);
    await reconcileRiskReviews(companyId, projectId);
    const importReport = await importTaskFindings(companyId, projectId);
    const findings = await db.select().from(factorySecurityFindings)
      .where(and(eq(factorySecurityFindings.companyId, companyId), eq(factorySecurityFindings.projectId, projectId)))
      .orderBy(asc(factorySecurityFindings.number));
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
      findings: findings.map((finding) => ({ ...finding, events: events.filter((event) => event.findingId === finding.id) })),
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

