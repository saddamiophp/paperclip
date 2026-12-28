import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { activityLog, agents, approvals, companies, createDb, factoryProjectDocuments, issues, projects } from "@paperclipai/db";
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

describeEmbeddedPostgres("factory architecture decisions", () => {
  let db!: Db;
  let tempDb: Awaited<ReturnType<typeof startEmbeddedPostgresTestDatabase>> | null = null;
  let projectsSvc!: ReturnType<typeof import("../services/factory-projects.js")["factoryProjectService"]>;
  let decisions!: ReturnType<typeof import("../services/factory-decisions.js")["factoryDecisionService"]>;
  let generation!: ReturnType<typeof import("../services/factory-generation.js")["factoryGenerationService"]>;
  let documents!: ReturnType<typeof import("../services/documents.js")["documentService"]>;

  beforeAll(async () => {
    tempDb = await startEmbeddedPostgresTestDatabase("paperclip-factory-decisions-");
    db = createDb(tempDb.connectionString);
    projectsSvc = (await import("../services/factory-projects.js")).factoryProjectService(db);
    decisions = (await import("../services/factory-decisions.js")).factoryDecisionService(db);
    generation = (await import("../services/factory-generation.js")).factoryGenerationService(db);
    documents = (await import("../services/documents.js")).documentService(db);
  }, 600_000);

  afterAll(async () => {
    await tempDb?.cleanup();
  });

  async function decide(approvalId: string, status: "approved" | "rejected", decisionNote: string | null = null) {
    await db.update(approvals).set({ status, decisionNote, decidedByUserId: "approver-1", decidedAt: new Date() }).where(eq(approvals.id, approvalId));
  }

  async function newProject() {
    const [company] = await db.insert(companies).values({
      name: `Factory ${randomUUID()}`,
      issuePrefix: `FD${randomUUID().replace(/-/g, "").slice(0, 6).toUpperCase()}`,
    }).returning();
    const [project] = await db.insert(projects).values({ companyId: company!.id, name: "Invoicing" }).returning();
    return { companyId: company!.id, projectId: project!.id };
  }

  /** A project whose specification is approved with REQ-001. */
  async function approvedProject() {
    const { companyId, projectId } = await newProject();
    await projectsSvc.saveIntake(companyId, projectId, actor, completeAnswers);
    await projectsSvc.submitIntake(companyId, projectId, actor);
    await projectsSvc.createRequirement(companyId, projectId, actor, { title: "Create invoices", description: "", kind: "functional", priority: "must", acceptanceCriteria: ["Numbered"] });
    const spec = await projectsSvc.submitSpec(companyId, projectId, actor);
    await decide(spec.approvalId!, "approved");
    await projectsSvc.readSpec(companyId, projectId);
    return { companyId, projectId };
  }

  function adr(title: string, extra: Partial<{ requirementKeys: string[]; supersedesKey: string | null }> = {}) {
    return { title, context: "Invoices are relational", decision: `${title}.`, consequences: "", alternatives: [], requirementKeys: [], supersedesKey: null, ...extra };
  }

  async function submitAndApprove(companyId: string, projectId: string) {
    const submitted = await decisions.submitLog(companyId, projectId, actor);
    await decide(submitted.log.approvalId!, "approved");
    return decisions.read(companyId, projectId);
  }

  it("approves decisions, keeps them immutable and replaces them only by superseding", async () => {
    const { companyId, projectId } = await approvedProject();
    expect((await decisions.read(companyId, projectId)).log).toMatchObject({ status: "draft", baselineVersion: 0 });
    await expect(decisions.submitLog(companyId, projectId, actor)).rejects.toMatchObject({ status: 422 });
    await expect(decisions.createDecision(companyId, projectId, actor, adr("Ghost", { requirementKeys: ["REQ-999"] }))).rejects.toMatchObject({ status: 422 });

    const first = await decisions.createDecision(companyId, projectId, actor, adr("Use PostgreSQL", { requirementKeys: ["REQ-001"] }));
    expect(first).toMatchObject({ key: "ADR-001", status: "draft" });
    const inReview = await decisions.submitLog(companyId, projectId, actor);
    expect(inReview.log).toMatchObject({ status: "in_review", approval: { status: "pending" } });
    const [approval] = await db.select().from(approvals).where(eq(approvals.id, inReview.log.approvalId!));
    expect((approval!.payload as Record<string, unknown>).factoryDecisions).toMatchObject({ projectId, baselineVersion: 1, decisionKeys: ["ADR-001"] });
    expect((await projectsSvc.commandCenter(companyId)).pendingApprovals).toEqual([expect.objectContaining({ id: approval!.id, kind: "decisions" })]);
    await expect(decisions.updateDecision(companyId, projectId, first.id, actor, { title: "Changed" })).rejects.toMatchObject({ status: 409 });

    await decide(approval!.id, "approved");
    const approved = await decisions.read(companyId, projectId);
    expect(approved.log).toMatchObject({ status: "approved", baselineVersion: 1 });
    expect(approved.decisions.map((row) => [row.key, row.status])).toEqual([["ADR-001", "approved"]]);

    // Approved decisions never change.
    await expect(decisions.updateDecision(companyId, projectId, first.id, actor, { title: "Changed" })).rejects.toMatchObject({ status: 409 });
    await expect(decisions.deleteDecision(companyId, projectId, first.id, actor)).rejects.toMatchObject({ status: 409 });

    // A new decision supersedes it; only one draft may claim it, and only an approved one can be superseded.
    await expect(decisions.createDecision(companyId, projectId, actor, adr("Replace a ghost", { supersedesKey: "ADR-404" }))).rejects.toMatchObject({ status: 422 });
    const second = await decisions.createDecision(companyId, projectId, actor, adr("Move to Aurora", { supersedesKey: "ADR-001" }));
    await expect(decisions.createDecision(companyId, projectId, actor, adr("Move to CockroachDB", { supersedesKey: "ADR-001" }))).rejects.toMatchObject({ status: 422 });
    expect(second.key).toBe("ADR-002");
    expect((await decisions.read(companyId, projectId)).log.status).toBe("draft");

    const after = await submitAndApprove(companyId, projectId);
    expect(after.log).toMatchObject({ status: "approved", baselineVersion: 2 });
    expect(after.decisions.map((row) => [row.key, row.status, row.supersededByKey])).toEqual([
      ["ADR-001", "superseded", "ADR-002"],
      ["ADR-002", "approved", null],
    ]);
    expect(after.summary).toEqual({ inForce: 1, drafts: 0, superseded: 1 });

    const overview = await projectsSvc.commandCenter(companyId);
    expect(overview.projects[0]).toMatchObject({ decisions: { status: "approved", baselineVersion: 2, inForce: 1, drafts: 0 } });
    const actions = (await db.select({ action: activityLog.action }).from(activityLog).where(eq(activityLog.companyId, companyId))).map((row) => row.action);
    expect(actions).toEqual(expect.arrayContaining(["factory_decision.created", "factory_decisions.submitted", "factory_decisions.approved"]));
  });

  it("returns rejected decisions with the reviewer's note and needs an approved specification", async () => {
    const draftOnly = await newProject();
    await decisions.createDecision(draftOnly.companyId, draftOnly.projectId, actor, adr("Use PostgreSQL"));
    await expect(decisions.submitLog(draftOnly.companyId, draftOnly.projectId, actor)).rejects.toMatchObject({ status: 409 });

    const { companyId, projectId } = await approvedProject();
    const draft = await decisions.createDecision(companyId, projectId, actor, adr("Use PostgreSQL"));
    const submitted = await decisions.submitLog(companyId, projectId, actor);
    await decide(submitted.log.approvalId!, "rejected", "Explain the backup strategy");
    expect((await decisions.read(companyId, projectId)).log).toMatchObject({ status: "changes_requested", reviewNote: "Explain the backup strategy", baselineVersion: 0 });
    await decisions.updateDecision(companyId, projectId, draft.id, actor, { consequences: "Nightly snapshots" });
    await decisions.deleteDecision(companyId, projectId, draft.id, actor);
    expect((await decisions.read(companyId, projectId)).decisions).toEqual([]);
  });

  it("drafts decisions from the approved SLD with an agent and keeps approved ones", async () => {
    const { companyId, projectId } = await approvedProject();
    const [agent] = await db.insert(agents).values({ companyId, name: "Architect", role: "worker", adapterType: "process", adapterConfig: {} }).returning();
    await expect(generation.startDecisions(companyId, projectId, actor, { agentId: agent!.id })).rejects.toMatchObject({ status: 409 });
    await db.insert(factoryProjectDocuments).values({
      companyId, projectId, kind: "sld", body: "SLD", status: "approved", version: 1, approvedVersion: 1, approvedBody: "A REST API over PostgreSQL.",
    });
    await decisions.createDecision(companyId, projectId, actor, adr("Use PostgreSQL"));
    await submitAndApprove(companyId, projectId);
    await decisions.createDecision(companyId, projectId, actor, adr("Draft to be replaced"));

    const job = await generation.startDecisions(companyId, projectId, actor, { agentId: agent!.id });
    const [task] = await db.select().from(issues).where(eq(issues.id, job.issueId!));
    expect(task).toMatchObject({ projectId, assigneeAgentId: agent!.id });
    expect(task!.description).toContain("A REST API over PostgreSQL.");
    expect(task!.description).toContain("ADR-001: Use PostgreSQL");
    expect(task!.description).toContain("REQ-001");

    await documents.upsertIssueDocument({
      issueId: job.issueId!, key: "decisions", format: "markdown",
      body: "```json\n" + JSON.stringify({
        decisions: [
          { title: "REST over HTTPS", decision: "JSON REST API", requirementKeys: ["REQ-001", "REQ-777"] },
          { title: "Aurora instead", decision: "Aurora Serverless", supersedes: "ADR-001" },
          { title: "" },
        ],
      }) + "\n```",
    });
    await db.update(issues).set({ status: "done" }).where(eq(issues.id, job.issueId!));

    const latest = await generation.latestJobs(companyId, projectId);
    expect(latest.decisions).toMatchObject({ status: "imported", result: { decisionCount: 2 } });
    expect(latest.decisions?.warnings).toEqual(expect.arrayContaining([expect.stringContaining("REQ-777"), expect.stringContaining("Ignored decision 3")]));
    const log = await decisions.read(companyId, projectId);
    expect(log.decisions.map((row) => [row.key, row.status, row.title, row.supersedesKey])).toEqual([
      ["ADR-001", "approved", "Use PostgreSQL", null],
      ["ADR-003", "draft", "REST over HTTPS", null],
      ["ADR-004", "draft", "Aurora instead", "ADR-001"],
    ]);
    expect((await generation.handoff(companyId, projectId))).toMatchObject({ decisionsVersion: 1 });
  });

  it("keeps decision logs company-scoped", async () => {
    const first = await newProject();
    const second = await newProject();
    await expect(decisions.read(first.companyId, second.projectId)).rejects.toMatchObject({ status: 404 });
    await expect(decisions.createDecision(first.companyId, second.projectId, actor, adr("x"))).rejects.toMatchObject({ status: 404 });
  });
});
