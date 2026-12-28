import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { activityLog, agents, approvals, companies, createDb, issues, projects } from "@paperclipai/db";
import type { FactoryIntakeAnswers } from "@paperclipai/shared";
import {
  getEmbeddedPostgresTestSupport,
  startEmbeddedPostgresTestDatabase,
} from "./helpers/embedded-postgres.js";

vi.hoisted(() => {
  process.env.PAPERCLIP_HOME = "/tmp/paperclip-test-home";
  process.env.PAPERCLIP_INSTANCE_ID = "vitest";
  process.env.PAPERCLIP_LOG_DIR = "/tmp/paperclip-test-home/logs";
  process.env.PAPERCLIP_IN_WORKTREE = "false";
});

const embeddedPostgresSupport = await getEmbeddedPostgresTestSupport();
const describeEmbeddedPostgres = embeddedPostgresSupport.supported ? describe : describe.skip;

type Db = ReturnType<typeof createDb>;
const actor = { userId: "user-1" };

const completeAnswers: FactoryIntakeAnswers = {
  problem: "Manual invoicing is slow",
  target_users: "Finance team",
  goals: "Invoices sent same day",
  project_type: "new",
  platforms: ["web"],
  needs_auth: false,
  handles_personal_data: false,
  expected_users: 50,
  availability: "99_5",
  stakeholders: "CFO",
};

describeEmbeddedPostgres("factory test plan and traceability", () => {
  let db!: Db;
  let tempDb: Awaited<ReturnType<typeof startEmbeddedPostgresTestDatabase>> | null = null;
  let projectsSvc!: ReturnType<typeof import("../services/factory-projects.js")["factoryProjectService"]>;
  let testing!: ReturnType<typeof import("../services/factory-testing.js")["factoryTestingService"]>;
  let generation!: ReturnType<typeof import("../services/factory-generation.js")["factoryGenerationService"]>;
  let documents!: ReturnType<typeof import("../services/documents.js")["documentService"]>;

  beforeAll(async () => {
    tempDb = await startEmbeddedPostgresTestDatabase("paperclip-factory-testing-");
    db = createDb(tempDb.connectionString);
    projectsSvc = (await import("../services/factory-projects.js")).factoryProjectService(db);
    testing = (await import("../services/factory-testing.js")).factoryTestingService(db);
    generation = (await import("../services/factory-generation.js")).factoryGenerationService(db);
    documents = (await import("../services/documents.js")).documentService(db);
  }, 600_000);

  afterAll(async () => {
    await tempDb?.cleanup();
  });

  async function decide(approvalId: string, status: "approved" | "rejected", decisionNote: string | null = null) {
    await db.update(approvals).set({ status, decisionNote, decidedByUserId: "approver-1", decidedAt: new Date() }).where(eq(approvals.id, approvalId));
  }

  /** A project whose specification is approved with REQ-001 (must), REQ-002 (should) and REQ-003 (wont). */
  async function approvedProject() {
    const [company] = await db.insert(companies).values({
      name: `Factory ${randomUUID()}`,
      issuePrefix: `FT${randomUUID().replace(/-/g, "").slice(0, 6).toUpperCase()}`,
    }).returning();
    const companyId = company!.id;
    const [project] = await db.insert(projects).values({ companyId, name: "Invoicing" }).returning();
    const projectId = project!.id;
    await projectsSvc.saveIntake(companyId, projectId, actor, completeAnswers);
    await projectsSvc.submitIntake(companyId, projectId, actor);
    await projectsSvc.createRequirement(companyId, projectId, actor, { title: "Create invoices", description: "", kind: "functional", priority: "must", acceptanceCriteria: ["Numbered"] });
    await projectsSvc.createRequirement(companyId, projectId, actor, { title: "Export PDF", description: "", kind: "functional", priority: "should", acceptanceCriteria: ["PDF downloads"] });
    await projectsSvc.createRequirement(companyId, projectId, actor, { title: "Fax invoices", description: "", kind: "functional", priority: "wont", acceptanceCriteria: [] });
    const spec = await projectsSvc.submitSpec(companyId, projectId, actor);
    await decide(spec.approvalId!, "approved");
    await projectsSvc.readSpec(companyId, projectId);
    return { companyId, projectId };
  }

  function testCase(title: string, requirementKeys: string[]) {
    return { title, type: "integration" as const, requirementKeys, preconditions: "", steps: ["Do it"], expectedResult: "It works" };
  }

  it("numbers test cases, traces them to requirements and gates the plan on approval", async () => {
    const { companyId, projectId } = await approvedProject();
    const empty = await testing.read(companyId, projectId);
    expect(empty.plan).toMatchObject({ status: "draft", baselineVersion: 0 });
    expect(empty.traceability.summary).toMatchObject({ requirements: 2, covered: 0, coveragePercent: 0 });

    await expect(testing.createCase(companyId, projectId, actor, testCase("Ghost", ["REQ-999"]))).rejects.toMatchObject({ status: 422 });
    await expect(testing.submitPlan(companyId, projectId, actor)).rejects.toMatchObject({ status: 422 });

    const first = await testing.createCase(companyId, projectId, actor, testCase("Invoice gets a number", ["REQ-001"]));
    expect(first.key).toBe("TC-001");
    const second = await testing.createCase(companyId, projectId, actor, testCase("Duplicate numbers are refused", ["REQ-001"]));
    await testing.deleteCase(companyId, projectId, second.id, actor);
    const third = await testing.createCase(companyId, projectId, actor, testCase("PDF downloads", ["REQ-002"]));
    expect(third.key).toBe("TC-003");

    const inReview = await testing.submitPlan(companyId, projectId, actor);
    expect(inReview.plan).toMatchObject({ status: "in_review", approval: { status: "pending" } });
    const [approval] = await db.select().from(approvals).where(eq(approvals.id, inReview.plan.approvalId!));
    expect((approval!.payload as Record<string, unknown>).factoryTestPlan).toMatchObject({ projectId, baselineVersion: 1, testCaseKeys: ["TC-001", "TC-003"] });
    await expect(testing.createCase(companyId, projectId, actor, testCase("Late", ["REQ-001"]))).rejects.toMatchObject({ status: 409 });
    await expect(testing.submitPlan(companyId, projectId, actor)).rejects.toMatchObject({ status: 409 });

    await decide(approval!.id, "approved");
    const approved = await testing.read(companyId, projectId);
    expect(approved.plan).toMatchObject({ status: "approved", baselineVersion: 1 });
    expect(approved.testCases.map((row) => row.status)).toEqual(["approved", "approved"]);
    expect(approved.traceability.summary).toMatchObject({ requirements: 2, covered: 2, coveragePercent: 100, passPercent: 0 });
    expect(approved.traceability.rows.map((row) => [row.key, row.status])).toEqual([["REQ-001", "not_run"], ["REQ-002", "not_run"]]);

    // An edit after approval reopens the plan; the baseline version is kept until the next approval.
    await testing.updateCase(companyId, projectId, first.id, actor, { title: "Invoice gets a unique number" });
    expect((await testing.read(companyId, projectId)).plan).toMatchObject({ status: "draft", baselineVersion: 1 });

    const actions = (await db.select({ action: activityLog.action }).from(activityLog).where(eq(activityLog.companyId, companyId))).map((row) => row.action);
    expect(actions).toEqual(expect.arrayContaining(["factory_test_case.created", "factory_test_case.deleted", "factory_test_plan.submitted", "factory_test_plan.approved"]));
  });

  it("returns a rejected plan with the reviewer's note and needs an approved specification", async () => {
    const [company] = await db.insert(companies).values({ name: `Factory ${randomUUID()}`, issuePrefix: `FR${randomUUID().replace(/-/g, "").slice(0, 6).toUpperCase()}` }).returning();
    const [project] = await db.insert(projects).values({ companyId: company!.id, name: "Draft only" }).returning();
    await expect(testing.submitPlan(company!.id, project!.id, actor)).rejects.toMatchObject({ status: 409 });

    const { companyId, projectId } = await approvedProject();
    await testing.createCase(companyId, projectId, actor, testCase("Invoice gets a number", ["REQ-001"]));
    const submitted = await testing.submitPlan(companyId, projectId, actor);
    await decide(submitted.plan.approvalId!, "rejected", "Cover the PDF export");
    expect((await testing.read(companyId, projectId)).plan).toMatchObject({ status: "changes_requested", reviewNote: "Cover the PDF export", baselineVersion: 0 });
  });

  it("imports results from a task's test-results document once per revision and rolls them up", async () => {
    const { companyId, projectId } = await approvedProject();
    const tc1 = await testing.createCase(companyId, projectId, actor, testCase("Invoice gets a number", ["REQ-001"]));
    const tc2 = await testing.createCase(companyId, projectId, actor, testCase("Duplicate numbers are refused", ["REQ-001"]));
    await testing.createCase(companyId, projectId, actor, testCase("PDF downloads", ["REQ-002"]));

    const [task] = await db.insert(issues).values({ companyId, projectId, title: "Run the tests", status: "in_progress", identifier: `QA-${randomUUID().slice(0, 6)}` }).returning();
    const report = (results: unknown) => "Ran the suite.\n```json\n" + JSON.stringify(results) + "\n```";
    await documents.upsertIssueDocument({
      issueId: task!.id, key: "test-results", format: "markdown",
      body: report([
        { testCase: "TC-001", outcome: "passed", evidence: "CI #1" },
        { testCase: "tc-002", outcome: "failed", evidence: "Duplicate accepted" },
        { testCase: "TC-404", outcome: "passed" },
      ]),
    });

    const afterFirst = await testing.read(companyId, projectId);
    expect(afterFirst.importWarnings).toEqual(['Ignored result 3: unknown test case "TC-404".']);
    expect(afterFirst.testCases.map((row) => [row.key, row.latestResult?.outcome ?? null])).toEqual([["TC-001", "passed"], ["TC-002", "failed"], ["TC-003", null]]);
    expect(afterFirst.traceability.rows.map((row) => [row.key, row.status])).toEqual([["REQ-001", "failing"], ["REQ-002", "not_run"]]);
    expect(afterFirst.recentResults[0]).toMatchObject({ sourceIssueId: task!.id });

    // Reading again does not record the same revision twice.
    await testing.read(companyId, projectId);
    expect((await testing.read(companyId, projectId)).recentResults).toHaveLength(2);

    // A new revision of the document is a new test run.
    const current = await documents.getIssueDocumentByKey(task!.id, "test-results");
    await documents.upsertIssueDocument({
      issueId: task!.id, key: "test-results", format: "markdown", baseRevisionId: current!.latestRevisionId,
      body: report([{ testCase: "TC-002", outcome: "passed", evidence: "Fixed in #42" }]),
    });
    const afterFix = await testing.read(companyId, projectId);
    expect(afterFix.recentResults).toHaveLength(3);
    expect(afterFix.traceability.rows.map((row) => [row.key, row.status])).toEqual([["REQ-001", "passing"], ["REQ-002", "not_run"]]);

    // A person can record a result too; the latest result per test case counts.
    const recorded = await testing.recordResult(companyId, projectId, tc1.id, actor, { outcome: "blocked", evidence: "Staging is down" });
    expect(recorded.testCases.find((row) => row.id === tc1.id)?.latestResult?.outcome).toBe("blocked");
    expect(recorded.traceability.summary).toMatchObject({ covered: 2, failing: 1, coveragePercent: 100, passPercent: 0 });
    expect(tc2.key).toBe("TC-002");

    const overview = await projectsSvc.commandCenter(companyId);
    expect(overview.projects[0]).toMatchObject({ tests: { status: "draft", testCaseCount: 3, coveragePercent: 100, failing: 1 } });
  });

  it("imports an agent's test plan draft and keeps only cases traced to the approved specification", async () => {
    const { companyId, projectId } = await approvedProject();
    const [agent] = await db.insert(agents).values({ companyId, name: "QA Lead", role: "worker", adapterType: "process", adapterConfig: {} }).returning();
    const job = await generation.startTestPlan(companyId, projectId, actor, { agentId: agent!.id });
    const [task] = await db.select().from(issues).where(eq(issues.id, job.issueId!));
    expect(task).toMatchObject({ projectId, assigneeAgentId: agent!.id });
    expect(task!.description).toContain("REQ-001");
    expect(task!.description).toContain("test-plan");

    await documents.upsertIssueDocument({
      issueId: job.issueId!, key: "test-plan", format: "markdown",
      body: "```json\n" + JSON.stringify({
        testCases: [
          { title: "Invoice gets a number", type: "e2e", requirementKeys: ["REQ-001"], steps: ["Create an invoice"], expectedResult: "Numbered" },
          { title: "PDF downloads", requirementKeys: ["REQ-002", "REQ-777"] },
          { title: "Untraced", requirementKeys: ["REQ-999"] },
        ],
      }) + "\n```",
    });
    await db.update(issues).set({ status: "done" }).where(eq(issues.id, job.issueId!));

    const latest = await generation.latestJobs(companyId, projectId);
    expect(latest.test_plan).toMatchObject({ status: "imported", result: { testCaseCount: 2 } });
    expect(latest.test_plan?.warnings).toEqual(expect.arrayContaining([expect.stringContaining("REQ-777"), expect.stringContaining("Untraced")]));
    const plan = await testing.read(companyId, projectId);
    expect(plan.testCases.map((row) => [row.key, row.type, row.requirementKeys])).toEqual([
      ["TC-001", "e2e", ["REQ-001"]],
      ["TC-002", "integration", ["REQ-002"]],
    ]);
  });

  it("keeps test plans company-scoped", async () => {
    const first = await approvedProject();
    const second = await approvedProject();
    await expect(testing.read(first.companyId, second.projectId)).rejects.toMatchObject({ status: 404 });
    await expect(testing.createCase(first.companyId, second.projectId, actor, testCase("x", ["REQ-001"]))).rejects.toMatchObject({ status: 404 });
  });
});
