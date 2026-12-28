import { and, asc, count, desc, eq, inArray } from "drizzle-orm";
import {
  approvals,
  documents,
  factoryProjectSpecs,
  factoryRequirements,
  factoryTestCases,
  factoryTestPlans,
  factoryTestResults,
  issueDocuments,
  issues,
  projects,
  type Db,
} from "@paperclipai/db";
import {
  FACTORY_TEST_RESULTS_DOCUMENT_KEY,
  MAX_FACTORY_TEST_CASES_PER_PROJECT,
  computeFactoryTraceability,
  factoryTestCaseKey,
  parseFactoryTestResults,
  type CreateFactoryTestCaseInput,
  type FactoryRequirementBaselineEntry,
  type FactoryTestOutcome,
  type FactoryTestPlanStatus,
  type RecordFactoryTestResultInput,
  type UpdateFactoryTestCaseInput,
} from "@paperclipai/shared";
import { conflict, notFound, unprocessable } from "../errors.js";
import { logActivity, publishActivity, type ActivityPublication } from "./activity-log.js";
import { writeApprovalChange } from "./approval-work-notifications.js";

/**
 * AI Software Factory — test plan and requirement traceability.
 *
 * The plan is approval-gated like the specification: submitting it creates a
 * board approval and locks its test cases; the decision is applied on the
 * next read. Results are append-only. Delivery agents report results in a
 * `test-results` document on their task; each document revision is imported
 * once (keyed by issue, revision and test case), so re-reads are safe.
 */

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type CaseRow = typeof factoryTestCases.$inferSelect;

export interface FactoryTestingActor {
  userId: string | null;
}

const EDITABLE_PLAN_STATUSES: ReadonlySet<FactoryTestPlanStatus> = new Set(["draft", "approved", "changes_requested"]);
const MAX_RESULT_DOCUMENTS_PER_IMPORT = 100;

function actorFields(actor: FactoryTestingActor) {
  return { actorType: "user" as const, actorId: actor.userId ?? "board", responsibleUserIdOverride: actor.userId };
}

/** Locks the project's test plan row, creating it on first use. */
export async function factoryTestPlanRow(tx: Tx, companyId: string, projectId: string, lock = false) {
  await tx.insert(factoryTestPlans).values({ companyId, projectId }).onConflictDoNothing();
  const query = tx.select().from(factoryTestPlans)
    .where(and(eq(factoryTestPlans.companyId, companyId), eq(factoryTestPlans.projectId, projectId)));
  const [plan] = lock ? await query.for("update") : await query;
  if (!plan) throw new Error("Factory test plan row missing after upsert");
  return plan;
}

/**
 * Replaces a project's test cases with an AI draft inside the caller's
 * transaction. Keys keep counting up so a reviewer never sees a reused key;
 * results of removed cases go with them.
 */
export async function replaceFactoryTestCases(tx: Tx, companyId: string, projectId: string, cases: CreateFactoryTestCaseInput[]) {
  const plan = await factoryTestPlanRow(tx, companyId, projectId, true);
  if (plan.status === "in_review") throw conflict("The test plan is in review.");
  await tx.delete(factoryTestCases).where(and(eq(factoryTestCases.companyId, companyId), eq(factoryTestCases.projectId, projectId)));
  let number = plan.nextTestCaseNumber;
  if (cases.length > 0) {
    await tx.insert(factoryTestCases).values(cases.map((testCase) => {
      const row = { companyId, projectId, number, key: factoryTestCaseKey(number), ...testCase };
      number += 1;
      return row;
    }));
  }
  await tx.update(factoryTestPlans).set({ nextTestCaseNumber: number, status: "draft", reviewNote: null, updatedAt: new Date() })
    .where(eq(factoryTestPlans.id, plan.id));
  return cases.length;
}

/** The requirements tests are traced against: the approved baseline, or the current draft before the first approval. */
async function traceRequirements(db: Db, companyId: string, projectId: string) {
  const [spec] = await db.select({ approvedBaseline: factoryProjectSpecs.approvedBaseline }).from(factoryProjectSpecs)
    .where(and(eq(factoryProjectSpecs.companyId, companyId), eq(factoryProjectSpecs.projectId, projectId)));
  if (spec?.approvedBaseline) {
    return { approved: true, requirements: (spec.approvedBaseline as FactoryRequirementBaselineEntry[]).map(({ key, title, priority }) => ({ key, title, priority })) };
  }
  const rows = await db.select({ key: factoryRequirements.key, title: factoryRequirements.title, priority: factoryRequirements.priority })
    .from(factoryRequirements)
    .where(and(eq(factoryRequirements.companyId, companyId), eq(factoryRequirements.projectId, projectId)))
    .orderBy(asc(factoryRequirements.number));
  return { approved: false, requirements: rows };
}

export function factoryTestingService(db: Db) {
  async function requireProject(companyId: string, projectId: string) {
    const [project] = await db.select({ id: projects.id, name: projects.name }).from(projects)
      .where(and(eq(projects.companyId, companyId), eq(projects.id, projectId)));
    if (!project) throw notFound("Project not found");
    return project;
  }

  /** Applies a decided test plan approval. */
  async function reconcilePlan(companyId: string, projectId: string) {
    const publications: ActivityPublication[] = [];
    await db.transaction(async (tx) => {
      const [plan] = await tx.select().from(factoryTestPlans)
        .where(and(eq(factoryTestPlans.companyId, companyId), eq(factoryTestPlans.projectId, projectId)))
        .for("update");
      if (!plan || plan.status !== "in_review" || !plan.approvalId) return;
      const [approval] = await tx.select({ status: approvals.status, decisionNote: approvals.decisionNote, decidedByUserId: approvals.decidedByUserId })
        .from(approvals).where(and(eq(approvals.companyId, companyId), eq(approvals.id, plan.approvalId)));
      if (!approval || approval.status === "pending") return;
      const now = new Date();
      const system = { actorType: "system" as const, actorId: "factory-testing", responsibleUserIdOverride: approval.decidedByUserId };
      if (approval.status === "approved") {
        await tx.update(factoryTestCases).set({ status: "approved", updatedAt: now })
          .where(and(eq(factoryTestCases.companyId, companyId), eq(factoryTestCases.projectId, projectId)));
        await tx.update(factoryTestPlans).set({
          status: "approved", baselineVersion: plan.baselineVersion + 1, approvedAt: now, reviewNote: approval.decisionNote, updatedAt: now,
        }).where(eq(factoryTestPlans.id, plan.id));
        await logActivity(tx as unknown as Db, {
          companyId, ...system, action: "factory_test_plan.approved", entityType: "project", entityId: projectId,
          details: { approvalId: plan.approvalId, baselineVersion: plan.baselineVersion + 1 },
        }, publications);
      } else {
        const status: FactoryTestPlanStatus = approval.status === "cancelled" ? "draft" : "changes_requested";
        await tx.update(factoryTestPlans).set({ status, reviewNote: approval.decisionNote, updatedAt: now }).where(eq(factoryTestPlans.id, plan.id));
        await logActivity(tx as unknown as Db, {
          companyId, ...system, action: status === "draft" ? "factory_test_plan.review_cancelled" : "factory_test_plan.changes_requested",
          entityType: "project", entityId: projectId, details: { approvalId: plan.approvalId, approvalStatus: approval.status },
        }, publications);
      }
    });
    for (const publication of publications) publishActivity(publication);
  }

  /** Imports new revisions of `test-results` documents on the project's tasks. */
  async function importTaskResults(companyId: string, projectId: string) {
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
        eq(issueDocuments.key, FACTORY_TEST_RESULTS_DOCUMENT_KEY),
      ))
      .orderBy(desc(documents.updatedAt))
      .limit(MAX_RESULT_DOCUMENTS_PER_IMPORT);
    if (docs.length === 0) return { imported: 0, warnings: [] as string[] };
    const cases = await db.select({ id: factoryTestCases.id, key: factoryTestCases.key }).from(factoryTestCases)
      .where(and(eq(factoryTestCases.companyId, companyId), eq(factoryTestCases.projectId, projectId)));
    const caseByKey = new Map(cases.map((row) => [row.key, row.id]));
    const knownKeys = new Set(caseByKey.keys());
    let imported = 0;
    const warnings: string[] = [];
    const publications: ActivityPublication[] = [];
    for (const doc of docs) {
      const revision = doc.revisionId ?? "initial";
      const prefix = `${doc.issueId}:${revision}:`;
      let parsed;
      try {
        parsed = parseFactoryTestResults(doc.body, knownKeys);
      } catch (error) {
        warnings.push(`Task ${doc.issueId}: ${error instanceof Error ? error.message : "unreadable test results"}`);
        continue;
      }
      warnings.push(...parsed.warnings);
      if (parsed.results.length === 0) continue;
      const inserted = await db.insert(factoryTestResults).values(parsed.results.map((result) => ({
        companyId,
        projectId,
        testCaseId: caseByKey.get(result.testCaseKey)!,
        outcome: result.outcome,
        evidence: result.evidence,
        sourceIssueId: doc.issueId,
        sourceKey: `${prefix}${result.testCaseKey}`,
        reportedByAgentId: doc.agentId ?? doc.createdByAgentId ?? null,
      }))).onConflictDoNothing().returning({ id: factoryTestResults.id });
      if (inserted.length > 0) {
        imported += inserted.length;
        await logActivity(db, {
          companyId, actorType: "system", actorId: "factory-testing", action: "factory_test_results.imported",
          entityType: "issue", entityId: doc.issueId, details: { projectId, count: inserted.length },
        }, publications);
      }
    }
    for (const publication of publications) publishActivity(publication);
    return { imported, warnings };
  }

  async function latestOutcomes(companyId: string, projectId: string) {
    const rows = await db.selectDistinctOn([factoryTestResults.testCaseId], {
      testCaseId: factoryTestResults.testCaseId,
      outcome: factoryTestResults.outcome,
      evidence: factoryTestResults.evidence,
      createdAt: factoryTestResults.createdAt,
    }).from(factoryTestResults)
      .where(and(eq(factoryTestResults.companyId, companyId), eq(factoryTestResults.projectId, projectId)))
      .orderBy(factoryTestResults.testCaseId, desc(factoryTestResults.createdAt));
    return new Map(rows.map((row) => [row.testCaseId, row]));
  }

  async function read(companyId: string, projectId: string) {
    await requireProject(companyId, projectId);
    await reconcilePlan(companyId, projectId);
    const importReport = await importTaskResults(companyId, projectId);
    const plan = await db.transaction((tx) => factoryTestPlanRow(tx, companyId, projectId));
    const cases = await db.select().from(factoryTestCases)
      .where(and(eq(factoryTestCases.companyId, companyId), eq(factoryTestCases.projectId, projectId)))
      .orderBy(asc(factoryTestCases.number));
    const latest = await latestOutcomes(companyId, projectId);
    const recentResults = await db.select({
      id: factoryTestResults.id,
      testCaseId: factoryTestResults.testCaseId,
      testCaseKey: factoryTestCases.key,
      outcome: factoryTestResults.outcome,
      evidence: factoryTestResults.evidence,
      sourceIssueId: factoryTestResults.sourceIssueId,
      sourceIssueIdentifier: issues.identifier,
      reportedByAgentId: factoryTestResults.reportedByAgentId,
      reportedByUserId: factoryTestResults.reportedByUserId,
      createdAt: factoryTestResults.createdAt,
    }).from(factoryTestResults)
      .innerJoin(factoryTestCases, eq(factoryTestCases.id, factoryTestResults.testCaseId))
      .leftJoin(issues, eq(issues.id, factoryTestResults.sourceIssueId))
      .where(and(eq(factoryTestResults.companyId, companyId), eq(factoryTestResults.projectId, projectId)))
      .orderBy(desc(factoryTestResults.createdAt))
      .limit(50);
    const [approval] = plan.approvalId
      ? await db.select({ id: approvals.id, status: approvals.status, decidedAt: approvals.decidedAt }).from(approvals)
        .where(and(eq(approvals.companyId, companyId), eq(approvals.id, plan.approvalId)))
      : [];
    const { approved: specApproved, requirements } = await traceRequirements(db, companyId, projectId);
    const testCases = cases.map((row) => ({ ...row, latestResult: latest.get(row.id) ?? null }));
    return {
      plan: { ...plan, approval: approval ?? null },
      specApproved,
      testCases,
      recentResults,
      importWarnings: importReport.warnings.slice(0, 20),
      traceability: computeFactoryTraceability(requirements, testCases.map((row) => ({
        key: row.key,
        requirementKeys: row.requirementKeys,
        latestOutcome: (row.latestResult?.outcome ?? null) as FactoryTestOutcome | null,
      }))),
    };
  }

  async function beginCaseEdit(tx: Tx, companyId: string, projectId: string) {
    const plan = await factoryTestPlanRow(tx, companyId, projectId, true);
    if (!EDITABLE_PLAN_STATUSES.has(plan.status as FactoryTestPlanStatus)) {
      throw conflict("The test plan is in review. Wait for the decision, or cancel the approval, before editing.");
    }
    if (plan.status === "approved") {
      await tx.update(factoryTestPlans).set({ status: "draft", updatedAt: new Date() }).where(eq(factoryTestPlans.id, plan.id));
    }
    return plan;
  }

  async function assertKnownRequirements(companyId: string, projectId: string, keys: string[]) {
    const { requirements } = await traceRequirements(db, companyId, projectId);
    const known = new Set(requirements.map((requirement) => requirement.key));
    const unknown = keys.filter((key) => !known.has(key));
    if (unknown.length > 0) throw unprocessable(`Unknown requirement keys: ${unknown.join(", ")}.`, { requirementKeys: unknown });
  }

  async function mutate<T>(companyId: string, projectId: string, work: (tx: Tx, publications: ActivityPublication[]) => Promise<T>) {
    const publications: ActivityPublication[] = [];
    const result = await db.transaction((tx) => work(tx, publications));
    for (const publication of publications) publishActivity(publication);
    return result;
  }

  return {
    read,
    reconcilePlan,
    importTaskResults,

    async createCase(companyId: string, projectId: string, actor: FactoryTestingActor, input: CreateFactoryTestCaseInput) {
      await requireProject(companyId, projectId);
      await assertKnownRequirements(companyId, projectId, input.requirementKeys);
      return mutate(companyId, projectId, async (tx, publications) => {
        const plan = await beginCaseEdit(tx, companyId, projectId);
        const [{ total } = { total: 0 }] = await tx.select({ total: count() }).from(factoryTestCases)
          .where(and(eq(factoryTestCases.companyId, companyId), eq(factoryTestCases.projectId, projectId)));
        if (total >= MAX_FACTORY_TEST_CASES_PER_PROJECT) throw unprocessable(`A project can have at most ${MAX_FACTORY_TEST_CASES_PER_PROJECT} test cases`);
        const number = plan.nextTestCaseNumber;
        await tx.update(factoryTestPlans).set({ nextTestCaseNumber: number + 1, updatedAt: new Date() }).where(eq(factoryTestPlans.id, plan.id));
        const [row] = await tx.insert(factoryTestCases).values({
          companyId, projectId, number, key: factoryTestCaseKey(number), ...input, createdByUserId: actor.userId, updatedByUserId: actor.userId,
        }).returning();
        await logActivity(tx as unknown as Db, {
          companyId, ...actorFields(actor), action: "factory_test_case.created", entityType: "project", entityId: projectId,
          details: { testCaseId: row!.id, key: row!.key },
        }, publications);
        return row!;
      });
    },

    async updateCase(companyId: string, projectId: string, testCaseId: string, actor: FactoryTestingActor, input: UpdateFactoryTestCaseInput) {
      await requireProject(companyId, projectId);
      if (input.requirementKeys) await assertKnownRequirements(companyId, projectId, input.requirementKeys);
      return mutate(companyId, projectId, async (tx, publications) => {
        await beginCaseEdit(tx, companyId, projectId);
        const [row] = await tx.update(factoryTestCases).set({ ...input, status: "draft", updatedByUserId: actor.userId, updatedAt: new Date() })
          .where(and(eq(factoryTestCases.companyId, companyId), eq(factoryTestCases.projectId, projectId), eq(factoryTestCases.id, testCaseId)))
          .returning();
        if (!row) throw notFound("Test case not found");
        await logActivity(tx as unknown as Db, {
          companyId, ...actorFields(actor), action: "factory_test_case.updated", entityType: "project", entityId: projectId,
          details: { testCaseId: row.id, key: row.key, fields: Object.keys(input) },
        }, publications);
        return row;
      });
    },

    async deleteCase(companyId: string, projectId: string, testCaseId: string, actor: FactoryTestingActor) {
      await requireProject(companyId, projectId);
      await mutate(companyId, projectId, async (tx, publications) => {
        await beginCaseEdit(tx, companyId, projectId);
        const [row] = await tx.delete(factoryTestCases)
          .where(and(eq(factoryTestCases.companyId, companyId), eq(factoryTestCases.projectId, projectId), eq(factoryTestCases.id, testCaseId)))
          .returning({ id: factoryTestCases.id, key: factoryTestCases.key });
        if (!row) throw notFound("Test case not found");
        await logActivity(tx as unknown as Db, {
          companyId, ...actorFields(actor), action: "factory_test_case.deleted", entityType: "project", entityId: projectId,
          details: { testCaseId: row.id, key: row.key },
        }, publications);
      });
    },

    /** Submits the plan for board approval: needs an approved specification and every case traced to it. */
    async submitPlan(companyId: string, projectId: string, actor: FactoryTestingActor) {
      const project = await requireProject(companyId, projectId);
      const { approved, requirements } = await traceRequirements(db, companyId, projectId);
      if (!approved) throw conflict("Approve the specification before submitting the test plan.");
      const known = new Set(requirements.map((requirement) => requirement.key));
      const publications: ActivityPublication[] = [];
      await writeApprovalChange(db, companyId, async (write) => {
        const tx = write as unknown as Tx;
        const plan = await factoryTestPlanRow(tx, companyId, projectId, true);
        if (plan.status === "in_review") throw conflict("The test plan is already in review");
        if (plan.status === "approved") throw conflict("This test plan is already approved");
        const cases: CaseRow[] = await tx.select().from(factoryTestCases)
          .where(and(eq(factoryTestCases.companyId, companyId), eq(factoryTestCases.projectId, projectId)))
          .orderBy(asc(factoryTestCases.number));
        if (cases.length === 0) throw unprocessable("Add at least one test case before submitting");
        const stale = cases.filter((row) => row.requirementKeys.some((key) => !known.has(key))).map((row) => row.key);
        if (stale.length > 0) throw unprocessable("Some test cases link to requirements that are not in the approved specification", { testCases: stale });
        const traceability = computeFactoryTraceability(requirements, cases.map((row) => ({ key: row.key, requirementKeys: row.requirementKeys, latestOutcome: null })));
        const uncovered = traceability.rows.filter((row) => row.status === "uncovered").map((row) => row.key);
        const [approval] = await tx.insert(approvals).values({
          companyId,
          type: "request_board_approval",
          requestedByUserId: actor.userId,
          status: "pending",
          payload: {
            title: `Approve the test plan for ${project.name}`,
            summary: [
              `${cases.length} test cases covering ${traceability.summary.covered} of ${traceability.summary.requirements} requirements (${traceability.summary.coveragePercent}%).`,
              ...(uncovered.length > 0 ? [`Not covered: ${uncovered.join(", ")}.`] : []),
              "",
              ...cases.map((row) => `${row.key} [${row.type}] ${row.title} → ${row.requirementKeys.join(", ")}`),
            ].join("\n"),
            recommendedAction: "Approve to make these test cases the project's test baseline; reject to send them back for changes.",
            nextActionOnApproval: `Test plan baseline v${plan.baselineVersion + 1}; delivery agents receive it with their tasks.`,
            factoryTestPlan: { projectId, baselineVersion: plan.baselineVersion + 1, testCaseKeys: cases.map((row) => row.key) },
          },
        }).returning();
        await tx.update(factoryTestPlans).set({ status: "in_review", approvalId: approval!.id, reviewNote: null, updatedAt: new Date() })
          .where(eq(factoryTestPlans.id, plan.id));
        await logActivity(tx as unknown as Db, {
          companyId, ...actorFields(actor), action: "factory_test_plan.submitted", entityType: "project", entityId: projectId,
          details: { approvalId: approval!.id, testCaseCount: cases.length, coveragePercent: traceability.summary.coveragePercent },
        }, publications);
        await logActivity(tx as unknown as Db, {
          companyId, ...actorFields(actor), action: "approval.created", entityType: "approval", entityId: approval!.id,
          details: { type: approval!.type, projectId, factoryTestPlan: true },
        }, publications);
      });
      for (const publication of publications) publishActivity(publication);
      return read(companyId, projectId);
    },

    /** Records a result by a person. Results are append-only; the latest one per test case counts. */
    async recordResult(companyId: string, projectId: string, testCaseId: string, actor: FactoryTestingActor, input: RecordFactoryTestResultInput) {
      await requireProject(companyId, projectId);
      await mutate(companyId, projectId, async (tx, publications) => {
        const [testCase] = await tx.select({ id: factoryTestCases.id, key: factoryTestCases.key }).from(factoryTestCases)
          .where(and(eq(factoryTestCases.companyId, companyId), eq(factoryTestCases.projectId, projectId), eq(factoryTestCases.id, testCaseId)));
        if (!testCase) throw notFound("Test case not found");
        await tx.insert(factoryTestResults).values({
          companyId, projectId, testCaseId, outcome: input.outcome, evidence: input.evidence ?? "", reportedByUserId: actor.userId,
        });
        await logActivity(tx as unknown as Db, {
          companyId, ...actorFields(actor), action: "factory_test_result.recorded", entityType: "project", entityId: projectId,
          details: { testCaseId, key: testCase.key, outcome: input.outcome },
        }, publications);
      });
      return read(companyId, projectId);
    },

    /** Per-project test summary for the Command Center. */
    async summaries(companyId: string, projectIds: string[]) {
      const result = new Map<string, { status: FactoryTestPlanStatus; baselineVersion: number; testCaseCount: number; coveragePercent: number; passPercent: number; failing: number }>();
      if (projectIds.length === 0) return result;
      const plans = await db.select().from(factoryTestPlans)
        .where(and(eq(factoryTestPlans.companyId, companyId), inArray(factoryTestPlans.projectId, projectIds)));
      const cases = await db.select({ id: factoryTestCases.id, projectId: factoryTestCases.projectId, key: factoryTestCases.key, requirementKeys: factoryTestCases.requirementKeys })
        .from(factoryTestCases)
        .where(and(eq(factoryTestCases.companyId, companyId), inArray(factoryTestCases.projectId, projectIds)));
      const latest = cases.length > 0 ? await db.selectDistinctOn([factoryTestResults.testCaseId], {
        testCaseId: factoryTestResults.testCaseId, outcome: factoryTestResults.outcome,
      }).from(factoryTestResults)
        .where(and(eq(factoryTestResults.companyId, companyId), inArray(factoryTestResults.projectId, projectIds)))
        .orderBy(factoryTestResults.testCaseId, desc(factoryTestResults.createdAt)) : [];
      const outcomeByCase = new Map(latest.map((row) => [row.testCaseId, row.outcome as FactoryTestOutcome]));
      for (const projectId of projectIds) {
        const projectCases = cases.filter((row) => row.projectId === projectId);
        const plan = plans.find((row) => row.projectId === projectId);
        if (!plan && projectCases.length === 0) continue;
        const { requirements } = await traceRequirements(db, companyId, projectId);
        const trace = computeFactoryTraceability(requirements, projectCases.map((row) => ({
          key: row.key, requirementKeys: row.requirementKeys, latestOutcome: outcomeByCase.get(row.id) ?? null,
        })));
        result.set(projectId, {
          status: (plan?.status ?? "draft") as FactoryTestPlanStatus,
          baselineVersion: plan?.baselineVersion ?? 0,
          testCaseCount: projectCases.length,
          coveragePercent: trace.summary.coveragePercent,
          passPercent: trace.summary.passPercent,
          failing: trace.summary.failing,
        });
      }
      return result;
    },
  };
}
