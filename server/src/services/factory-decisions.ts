import { and, asc, count, eq, inArray } from "drizzle-orm";
import {
  approvals,
  factoryDecisionLogs,
  factoryDecisions,
  factoryProjectSpecs,
  factoryRequirements,
  projects,
  type Db,
} from "@paperclipai/db";
import {
  MAX_FACTORY_DECISIONS_PER_PROJECT,
  factoryDecisionKey,
  type CreateFactoryDecisionInput,
  type FactoryDecisionLogStatus,
  type FactoryRequirementBaselineEntry,
  type UpdateFactoryDecisionInput,
} from "@paperclipai/shared";
import { conflict, notFound, unprocessable } from "../errors.js";
import { logActivity, publishActivity, type ActivityPublication } from "./activity-log.js";
import { writeApprovalChange } from "./approval-work-notifications.js";

/**
 * AI Software Factory — architecture decision records.
 *
 * The decision log is approval-gated like the specification. Approved
 * decisions are immutable: to change one, a new draft decision supersedes it,
 * and approving the log marks the old one superseded. Only new (draft)
 * decisions are edited, deleted or replaced by an AI draft.
 */

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type DecisionRow = typeof factoryDecisions.$inferSelect;

export interface FactoryDecisionsActor {
  userId: string | null;
}

const EDITABLE_LOG_STATUSES: ReadonlySet<FactoryDecisionLogStatus> = new Set(["draft", "approved", "changes_requested"]);

function actorFields(actor: FactoryDecisionsActor) {
  return { actorType: "user" as const, actorId: actor.userId ?? "board", responsibleUserIdOverride: actor.userId };
}

/** Locks the project's decision log row, creating it on first use. */
export async function factoryDecisionLogRow(tx: Tx, companyId: string, projectId: string, lock = false) {
  await tx.insert(factoryDecisionLogs).values({ companyId, projectId }).onConflictDoNothing();
  const query = tx.select().from(factoryDecisionLogs)
    .where(and(eq(factoryDecisionLogs.companyId, companyId), eq(factoryDecisionLogs.projectId, projectId)));
  const [log] = lock ? await query.for("update") : await query;
  if (!log) throw new Error("Factory decision log row missing after upsert");
  return log;
}

async function projectDecisions(tx: Tx | Db, companyId: string, projectId: string): Promise<DecisionRow[]> {
  return tx.select().from(factoryDecisions)
    .where(and(eq(factoryDecisions.companyId, companyId), eq(factoryDecisions.projectId, projectId)))
    .orderBy(asc(factoryDecisions.number));
}

/** Approved decisions that no approved decision has replaced yet: the ones agents follow. */
export function decisionsInForce<T extends { status: string }>(rows: T[]): T[] {
  return rows.filter((row) => row.status === "approved");
}

/** Approved decisions a new draft may supersede: in force and not already claimed by another draft. */
function supersedableKeys(rows: DecisionRow[], exceptDecisionId?: string) {
  const claimed = new Set(rows.filter((row) => row.status === "draft" && row.id !== exceptDecisionId && row.supersedesKey).map((row) => row.supersedesKey!));
  return new Set(decisionsInForce(rows).map((row) => row.key).filter((key) => !claimed.has(key)));
}

/**
 * Replaces a project's draft decisions with an AI draft inside the caller's
 * transaction. Approved and superseded decisions are kept; keys keep counting up.
 */
export async function replaceFactoryDraftDecisions(tx: Tx, companyId: string, projectId: string, decisions: CreateFactoryDecisionInput[]) {
  const log = await factoryDecisionLogRow(tx, companyId, projectId, true);
  if (log.status === "in_review") throw conflict("The decision log is in review.");
  await tx.delete(factoryDecisions).where(and(
    eq(factoryDecisions.companyId, companyId), eq(factoryDecisions.projectId, projectId), eq(factoryDecisions.status, "draft"),
  ));
  let number = log.nextDecisionNumber;
  if (decisions.length > 0) {
    await tx.insert(factoryDecisions).values(decisions.map((decision) => {
      const row = { companyId, projectId, number, key: factoryDecisionKey(number), ...decision };
      number += 1;
      return row;
    }));
  }
  await tx.update(factoryDecisionLogs).set({ nextDecisionNumber: number, status: "draft", reviewNote: null, updatedAt: new Date() })
    .where(eq(factoryDecisionLogs.id, log.id));
  return decisions.length;
}

/** The requirement keys decisions may link to: the approved baseline, or the current draft before the first approval. */
export async function factoryKnownRequirementKeys(db: Db, companyId: string, projectId: string) {
  const [spec] = await db.select({ approvedBaseline: factoryProjectSpecs.approvedBaseline }).from(factoryProjectSpecs)
    .where(and(eq(factoryProjectSpecs.companyId, companyId), eq(factoryProjectSpecs.projectId, projectId)));
  if (spec?.approvedBaseline) {
    return { approved: true, keys: new Set((spec.approvedBaseline as FactoryRequirementBaselineEntry[]).map((entry) => entry.key)) };
  }
  const rows = await db.select({ key: factoryRequirements.key }).from(factoryRequirements)
    .where(and(eq(factoryRequirements.companyId, companyId), eq(factoryRequirements.projectId, projectId)));
  return { approved: false, keys: new Set(rows.map((row) => row.key)) };
}

export function factoryDecisionService(db: Db) {
  async function requireProject(companyId: string, projectId: string) {
    const [project] = await db.select({ id: projects.id, name: projects.name }).from(projects)
      .where(and(eq(projects.companyId, companyId), eq(projects.id, projectId)));
    if (!project) throw notFound("Project not found");
    return project;
  }

  /** Applies a decided log approval: drafts become approved and the decisions they replace become superseded. */
  async function reconcileLog(companyId: string, projectId: string) {
    const publications: ActivityPublication[] = [];
    await db.transaction(async (tx) => {
      const [log] = await tx.select().from(factoryDecisionLogs)
        .where(and(eq(factoryDecisionLogs.companyId, companyId), eq(factoryDecisionLogs.projectId, projectId)))
        .for("update");
      if (!log || log.status !== "in_review" || !log.approvalId) return;
      const [approval] = await tx.select({ status: approvals.status, decisionNote: approvals.decisionNote, decidedByUserId: approvals.decidedByUserId })
        .from(approvals).where(and(eq(approvals.companyId, companyId), eq(approvals.id, log.approvalId)));
      if (!approval || approval.status === "pending") return;
      const now = new Date();
      const system = { actorType: "system" as const, actorId: "factory-decisions", responsibleUserIdOverride: approval.decidedByUserId };
      if (approval.status === "approved") {
        const drafts = await tx.update(factoryDecisions).set({ status: "approved", approvedAt: now, updatedAt: now })
          .where(and(eq(factoryDecisions.companyId, companyId), eq(factoryDecisions.projectId, projectId), eq(factoryDecisions.status, "draft")))
          .returning({ key: factoryDecisions.key, supersedesKey: factoryDecisions.supersedesKey });
        for (const draft of drafts) {
          if (!draft.supersedesKey) continue;
          await tx.update(factoryDecisions).set({ status: "superseded", supersededByKey: draft.key, updatedAt: now }).where(and(
            eq(factoryDecisions.companyId, companyId), eq(factoryDecisions.projectId, projectId),
            eq(factoryDecisions.key, draft.supersedesKey), eq(factoryDecisions.status, "approved"),
          ));
        }
        await tx.update(factoryDecisionLogs).set({
          status: "approved", baselineVersion: log.baselineVersion + 1, approvedAt: now, reviewNote: approval.decisionNote, updatedAt: now,
        }).where(eq(factoryDecisionLogs.id, log.id));
        await logActivity(tx as unknown as Db, {
          companyId, ...system, action: "factory_decisions.approved", entityType: "project", entityId: projectId,
          details: { approvalId: log.approvalId, baselineVersion: log.baselineVersion + 1, decisionKeys: drafts.map((row) => row.key) },
        }, publications);
      } else {
        const status: FactoryDecisionLogStatus = approval.status === "cancelled" ? "draft" : "changes_requested";
        await tx.update(factoryDecisionLogs).set({ status, reviewNote: approval.decisionNote, updatedAt: now }).where(eq(factoryDecisionLogs.id, log.id));
        await logActivity(tx as unknown as Db, {
          companyId, ...system, action: status === "draft" ? "factory_decisions.review_cancelled" : "factory_decisions.changes_requested",
          entityType: "project", entityId: projectId, details: { approvalId: log.approvalId, approvalStatus: approval.status },
        }, publications);
      }
    });
    for (const publication of publications) publishActivity(publication);
  }

  async function read(companyId: string, projectId: string) {
    await requireProject(companyId, projectId);
    await reconcileLog(companyId, projectId);
    const log = await db.transaction((tx) => factoryDecisionLogRow(tx, companyId, projectId));
    const decisions = await projectDecisions(db, companyId, projectId);
    const [approval] = log.approvalId
      ? await db.select({ id: approvals.id, status: approvals.status, decidedAt: approvals.decidedAt }).from(approvals)
        .where(and(eq(approvals.companyId, companyId), eq(approvals.id, log.approvalId)))
      : [];
    const { approved: specApproved, keys } = await factoryKnownRequirementKeys(db, companyId, projectId);
    return {
      log: { ...log, approval: approval ?? null },
      specApproved,
      requirementKeys: [...keys].sort(),
      decisions,
      summary: {
        inForce: decisionsInForce(decisions).length,
        drafts: decisions.filter((row) => row.status === "draft").length,
        superseded: decisions.filter((row) => row.status === "superseded").length,
      },
    };
  }

  /** Opens the log for editing: refused while in review; an approved log goes back to draft. */
  async function beginEdit(tx: Tx, companyId: string, projectId: string) {
    const log = await factoryDecisionLogRow(tx, companyId, projectId, true);
    if (!EDITABLE_LOG_STATUSES.has(log.status as FactoryDecisionLogStatus)) {
      throw conflict("The decision log is in review. Wait for the decision, or cancel the approval, before editing.");
    }
    if (log.status === "approved") {
      await tx.update(factoryDecisionLogs).set({ status: "draft", updatedAt: new Date() }).where(eq(factoryDecisionLogs.id, log.id));
    }
    return log;
  }

  async function assertKnownRequirements(companyId: string, projectId: string, keys: string[]) {
    if (keys.length === 0) return;
    const known = (await factoryKnownRequirementKeys(db, companyId, projectId)).keys;
    const unknown = keys.filter((key) => !known.has(key));
    if (unknown.length > 0) throw unprocessable(`Unknown requirement keys: ${unknown.join(", ")}.`, { requirementKeys: unknown });
  }

  async function draftDecision(tx: Tx, companyId: string, projectId: string, decisionId: string) {
    const [row] = await tx.select().from(factoryDecisions)
      .where(and(eq(factoryDecisions.companyId, companyId), eq(factoryDecisions.projectId, projectId), eq(factoryDecisions.id, decisionId)));
    if (!row) throw notFound("Decision not found");
    if (row.status !== "draft") throw conflict("Approved decisions cannot be changed. Add a new decision that supersedes it.");
    return row;
  }

  async function mutate<T>(work: (tx: Tx, publications: ActivityPublication[]) => Promise<T>) {
    const publications: ActivityPublication[] = [];
    const result = await db.transaction((tx) => work(tx, publications));
    for (const publication of publications) publishActivity(publication);
    return result;
  }

  return {
    read,
    reconcileLog,

    async createDecision(companyId: string, projectId: string, actor: FactoryDecisionsActor, input: CreateFactoryDecisionInput) {
      await requireProject(companyId, projectId);
      await assertKnownRequirements(companyId, projectId, input.requirementKeys);
      return mutate(async (tx, publications) => {
        const log = await beginEdit(tx, companyId, projectId);
        const existing = await projectDecisions(tx, companyId, projectId);
        if (existing.length >= MAX_FACTORY_DECISIONS_PER_PROJECT) throw unprocessable(`A project can have at most ${MAX_FACTORY_DECISIONS_PER_PROJECT} decisions`);
        if (input.supersedesKey && !supersedableKeys(existing).has(input.supersedesKey)) {
          throw unprocessable(`${input.supersedesKey} is not an approved decision in force, or another draft already supersedes it.`, { supersedesKey: input.supersedesKey });
        }
        const number = log.nextDecisionNumber;
        await tx.update(factoryDecisionLogs).set({ nextDecisionNumber: number + 1, updatedAt: new Date() }).where(eq(factoryDecisionLogs.id, log.id));
        const [row] = await tx.insert(factoryDecisions).values({
          companyId, projectId, number, key: factoryDecisionKey(number), ...input, createdByUserId: actor.userId, updatedByUserId: actor.userId,
        }).returning();
        await logActivity(tx as unknown as Db, {
          companyId, ...actorFields(actor), action: "factory_decision.created", entityType: "project", entityId: projectId,
          details: { decisionId: row!.id, key: row!.key, supersedesKey: row!.supersedesKey },
        }, publications);
        return row!;
      });
    },

    async updateDecision(companyId: string, projectId: string, decisionId: string, actor: FactoryDecisionsActor, input: UpdateFactoryDecisionInput) {
      await requireProject(companyId, projectId);
      if (input.requirementKeys) await assertKnownRequirements(companyId, projectId, input.requirementKeys);
      return mutate(async (tx, publications) => {
        await beginEdit(tx, companyId, projectId);
        await draftDecision(tx, companyId, projectId, decisionId);
        const [row] = await tx.update(factoryDecisions).set({ ...input, updatedByUserId: actor.userId, updatedAt: new Date() })
          .where(eq(factoryDecisions.id, decisionId)).returning();
        await logActivity(tx as unknown as Db, {
          companyId, ...actorFields(actor), action: "factory_decision.updated", entityType: "project", entityId: projectId,
          details: { decisionId, key: row!.key, fields: Object.keys(input) },
        }, publications);
        return row!;
      });
    },

    async deleteDecision(companyId: string, projectId: string, decisionId: string, actor: FactoryDecisionsActor) {
      await requireProject(companyId, projectId);
      await mutate(async (tx, publications) => {
        await beginEdit(tx, companyId, projectId);
        const row = await draftDecision(tx, companyId, projectId, decisionId);
        await tx.delete(factoryDecisions).where(eq(factoryDecisions.id, decisionId));
        await logActivity(tx as unknown as Db, {
          companyId, ...actorFields(actor), action: "factory_decision.deleted", entityType: "project", entityId: projectId,
          details: { decisionId, key: row.key },
        }, publications);
      });
    },

    /** Submits the new (draft) decisions for board approval. Needs an approved specification. */
    async submitLog(companyId: string, projectId: string, actor: FactoryDecisionsActor) {
      const project = await requireProject(companyId, projectId);
      const { approved, keys: known } = await factoryKnownRequirementKeys(db, companyId, projectId);
      if (!approved) throw conflict("Approve the specification before submitting decisions.");
      const publications: ActivityPublication[] = [];
      await writeApprovalChange(db, companyId, async (write) => {
        const tx = write as unknown as Tx;
        const log = await factoryDecisionLogRow(tx, companyId, projectId, true);
        if (log.status === "in_review") throw conflict("The decision log is already in review");
        const rows = await projectDecisions(tx, companyId, projectId);
        const drafts = rows.filter((row) => row.status === "draft");
        if (drafts.length === 0) throw unprocessable("Add at least one new decision before submitting");
        const stale = drafts.filter((row) => row.requirementKeys.some((key) => !known.has(key))).map((row) => row.key);
        if (stale.length > 0) throw unprocessable("Some decisions link to requirements that are not in the approved specification", { decisions: stale });
        const replacing = drafts.filter((row) => row.supersedesKey);
        const [approval] = await tx.insert(approvals).values({
          companyId,
          type: "request_board_approval",
          requestedByUserId: actor.userId,
          status: "pending",
          payload: {
            title: `Approve architecture decisions for ${project.name}`,
            summary: [
              `${drafts.length} new decision${drafts.length === 1 ? "" : "s"}${replacing.length > 0 ? `, replacing ${replacing.map((row) => row.supersedesKey).join(", ")}` : ""}.`,
              "",
              ...drafts.map((row) => `${row.key} ${row.title}${row.supersedesKey ? ` (supersedes ${row.supersedesKey})` : ""}: ${row.decision}`),
            ].join("\n"),
            recommendedAction: "Approve to make these decisions binding for the delivery agents; reject to send them back for changes.",
            nextActionOnApproval: `Decision log v${log.baselineVersion + 1}; delivery agents receive the decisions in force with their tasks.`,
            factoryDecisions: {
              projectId,
              baselineVersion: log.baselineVersion + 1,
              decisionKeys: drafts.map((row) => row.key),
              supersedes: replacing.map((row) => row.supersedesKey),
            },
          },
        }).returning();
        await tx.update(factoryDecisionLogs).set({ status: "in_review", approvalId: approval!.id, reviewNote: null, updatedAt: new Date() })
          .where(eq(factoryDecisionLogs.id, log.id));
        await logActivity(tx as unknown as Db, {
          companyId, ...actorFields(actor), action: "factory_decisions.submitted", entityType: "project", entityId: projectId,
          details: { approvalId: approval!.id, decisionKeys: drafts.map((row) => row.key) },
        }, publications);
        await logActivity(tx as unknown as Db, {
          companyId, ...actorFields(actor), action: "approval.created", entityType: "approval", entityId: approval!.id,
          details: { type: approval!.type, projectId, factoryDecisions: true },
        }, publications);
      });
      for (const publication of publications) publishActivity(publication);
      return read(companyId, projectId);
    },

    /** Per-project decision summary for the Command Center. */
    async summaries(companyId: string, projectIds: string[]) {
      const result = new Map<string, { status: FactoryDecisionLogStatus; baselineVersion: number; inForce: number; drafts: number }>();
      if (projectIds.length === 0) return result;
      const logs = await db.select().from(factoryDecisionLogs)
        .where(and(eq(factoryDecisionLogs.companyId, companyId), inArray(factoryDecisionLogs.projectId, projectIds)));
      const counts = await db.select({ projectId: factoryDecisions.projectId, status: factoryDecisions.status, total: count() })
        .from(factoryDecisions)
        .where(and(eq(factoryDecisions.companyId, companyId), inArray(factoryDecisions.projectId, projectIds)))
        .groupBy(factoryDecisions.projectId, factoryDecisions.status);
      for (const projectId of projectIds) {
        const log = logs.find((row) => row.projectId === projectId);
        const projectCounts = counts.filter((row) => row.projectId === projectId);
        if (!log && projectCounts.length === 0) continue;
        const total = (status: string) => Number(projectCounts.find((row) => row.status === status)?.total ?? 0);
        result.set(projectId, {
          status: (log?.status ?? "draft") as FactoryDecisionLogStatus,
          baselineVersion: log?.baselineVersion ?? 0,
          inForce: total("approved"),
          drafts: total("draft"),
        });
      }
      return result;
    },
  };
}

export { supersedableKeys as factorySupersedableDecisionKeys };
