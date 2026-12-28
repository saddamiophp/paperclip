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

describeEmbeddedPostgres("factory security findings", () => {
  let db!: Db;
  let tempDb: Awaited<ReturnType<typeof startEmbeddedPostgresTestDatabase>> | null = null;
  let projectsSvc!: ReturnType<typeof import("../services/factory-projects.js")["factoryProjectService"]>;
  let security!: ReturnType<typeof import("../services/factory-security.js")["factorySecurityService"]>;
  let generation!: ReturnType<typeof import("../services/factory-generation.js")["factoryGenerationService"]>;
  let documents!: ReturnType<typeof import("../services/documents.js")["documentService"]>;

  beforeAll(async () => {
    tempDb = await startEmbeddedPostgresTestDatabase("paperclip-factory-security-");
    db = createDb(tempDb.connectionString);
    projectsSvc = (await import("../services/factory-projects.js")).factoryProjectService(db);
    security = (await import("../services/factory-security.js")).factorySecurityService(db);
    generation = (await import("../services/factory-generation.js")).factoryGenerationService(db);
    documents = (await import("../services/documents.js")).documentService(db);
  }, 600_000);

  afterAll(async () => {
    await tempDb?.cleanup();
  });

  async function newProject() {
    const [company] = await db.insert(companies).values({
      name: `Factory ${randomUUID()}`,
      issuePrefix: `FS${randomUUID().replace(/-/g, "").slice(0, 6).toUpperCase()}`,
    }).returning();
    const [project] = await db.insert(projects).values({ companyId: company!.id, name: "Invoicing" }).returning();
    return { companyId: company!.id, projectId: project!.id };
  }

  async function newTask(companyId: string, projectId: string) {
    const [task] = await db.insert(issues).values({ companyId, projectId, title: "Build search", status: "in_progress", identifier: `DEV-${randomUUID().slice(0, 6)}` }).returning();
    return task!;
  }

  async function writeReport(issueId: string, findings: unknown[]) {
    const body = "Scan done.\n```json\n" + JSON.stringify({ findings }) + "\n```";
    const current = await documents.getIssueDocumentByKey(issueId, "security-findings");
    await documents.upsertIssueDocument({ issueId, key: "security-findings", format: "markdown", body, baseRevisionId: current?.latestRevisionId ?? null });
  }

  const sqlInjection = { title: "SQL injection in search", severity: "high", category: "injection", location: "api/search", evidence: "sqlmap confirmed" };

  it("imports agent reports once, dedupes repeated scans and reopens regressions", async () => {
    const { companyId, projectId } = await newProject();
    const task = await newTask(companyId, projectId);
    await writeReport(task.id, [sqlInjection, { title: "Verbose stack traces", severity: "low", category: "logging" }]);

    const first = await security.read(companyId, projectId);
    expect(first.findings.map((row) => [row.key, row.severity, row.status, row.sourceIssueId])).toEqual([
      ["SEC-001", "high", "open", task.id],
      ["SEC-002", "low", "open", task.id],
    ]);
    expect(first.summary).toMatchObject({ unresolved: 2, blocking: 1 });
    expect((await security.read(companyId, projectId)).findings[0]!.events).toHaveLength(1);

    // The agent fixes it, and tries to verify its own fix.
    await writeReport(task.id, [{ finding: "SEC-001", status: "fixed", evidence: "Parameterised query, PR #12" }, { finding: "SEC-002", status: "verified" }]);
    const fixed = await security.read(companyId, projectId);
    expect(fixed.findings.map((row) => row.status)).toEqual(["fixed", "open"]);
    expect(fixed.importWarnings).toEqual(expect.arrayContaining([expect.stringContaining("agents can only set in_progress or fixed")]));
    expect(fixed.summary).toMatchObject({ blocking: 1, awaitingVerification: 1 });

    // A person verifies; a later scan from another task finds the same issue again: a regression.
    await security.changeStatus(companyId, projectId, fixed.findings[0]!.id, actor, { status: "verified", note: "Re-ran sqlmap: clean" });
    const other = await newTask(companyId, projectId);
    await writeReport(other.id, [{ ...sqlInjection, title: "SQL Injection in Search ", evidence: "found again" }]);
    const regressed = await security.read(companyId, projectId);
    expect(regressed.findings).toHaveLength(2);
    expect(regressed.findings[0]).toMatchObject({ key: "SEC-001", status: "open", resolvedAt: null });
    expect(regressed.findings[0]!.events.map((event) => [event.type, event.toStatus])).toEqual([
      ["reported", "open"],
      ["status_changed", "fixed"],
      ["status_changed", "verified"],
      ["status_changed", "open"],
    ]);

    const actions = (await db.select({ action: activityLog.action }).from(activityLog).where(eq(activityLog.companyId, companyId))).map((row) => row.action);
    expect(actions).toEqual(expect.arrayContaining(["factory_security.report_imported", "factory_security.status_changed"]));
  });

  it("lets people report, triage and evidence findings, with guarded transitions", async () => {
    const { companyId, projectId } = await newProject();
    const finding = await security.createFinding(companyId, projectId, actor, {
      title: "Secrets in repo", severity: "critical", category: "cryptography", description: "", location: ".env", recommendation: "Rotate", requirementKeys: [],
    });
    expect(finding.key).toBe("SEC-001");
    await expect(security.createFinding(companyId, projectId, actor, {
      title: "secrets in repo", severity: "high", category: "cryptography", description: "", location: ".ENV", recommendation: "", requirementKeys: [],
    })).rejects.toMatchObject({ status: 409 });
    await expect(security.changeStatus(companyId, projectId, finding.id, actor, { status: "verified", note: "?" })).rejects.toMatchObject({ status: 409 });

    await security.changeStatus(companyId, projectId, finding.id, actor, { status: "in_progress", note: "" });
    await security.addEvidence(companyId, projectId, finding.id, actor, { note: "Keys rotated", url: "https://vault.example.com/audit/1" });
    await security.updateFinding(companyId, projectId, finding.id, actor, { severity: "high" });
    const state = await security.read(companyId, projectId);
    expect(state.findings[0]).toMatchObject({ severity: "high", status: "in_progress" });
    expect(state.findings[0]!.events.map((event) => event.type)).toEqual(["reported", "status_changed", "evidence", "updated"]);
    expect(state.findings[0]!.events[3]!.note).toContain("Severity critical → high");

    const dismissed = await security.changeStatus(companyId, projectId, finding.id, actor, { status: "false_positive", note: "Test fixture keys" });
    expect(dismissed.summary).toMatchObject({ unresolved: 0, blocking: 0 });
  });

  it("closes a finding as an accepted risk only with board approval", async () => {
    const { companyId, projectId } = await newProject();
    const finding = await security.createFinding(companyId, projectId, actor, {
      title: "Outdated PDF library", severity: "high", category: "dependency", description: "", location: "pdfkit", recommendation: "", requirementKeys: [],
    });
    const inReview = await security.requestRiskAcceptance(companyId, projectId, finding.id, actor, { rationale: "Library is only used offline on trusted templates." });
    expect(inReview.findings[0]).toMatchObject({ status: "risk_review" });
    const approvalId = inReview.findings[0]!.approvalId!;
    expect((await projectsSvc.commandCenter(companyId)).pendingApprovals).toEqual([expect.objectContaining({ id: approvalId, kind: "security_risk" })]);
    await expect(security.changeStatus(companyId, projectId, finding.id, actor, { status: "fixed", note: "" })).rejects.toMatchObject({ status: 409 });

    await db.update(approvals).set({ status: "rejected", decisionNote: "Upgrade it", decidedByUserId: "approver-1", decidedAt: new Date() }).where(eq(approvals.id, approvalId));
    expect((await security.read(companyId, projectId)).findings[0]).toMatchObject({ status: "open" });

    const again = await security.requestRiskAcceptance(companyId, projectId, finding.id, actor, { rationale: "Upgrade scheduled next sprint; input is trusted." });
    await db.update(approvals).set({ status: "approved", decidedByUserId: "approver-1", decidedAt: new Date() }).where(eq(approvals.id, again.findings[0]!.approvalId!));
    const accepted = await security.read(companyId, projectId);
    expect(accepted.findings[0]).toMatchObject({ status: "accepted_risk" });
    expect(accepted.summary.blocking).toBe(0);

    const overview = await projectsSvc.commandCenter(companyId);
    expect(overview.projects[0]).toMatchObject({ security: { total: 1, unresolved: 0, blocking: 0 } });
  });

  it("runs an AI security review of the approved design", async () => {
    const { companyId, projectId } = await newProject();
    await projectsSvc.saveIntake(companyId, projectId, actor, completeAnswers);
    await projectsSvc.submitIntake(companyId, projectId, actor);
    await projectsSvc.createRequirement(companyId, projectId, actor, { title: "Create invoices", description: "", kind: "functional", priority: "must", acceptanceCriteria: ["Numbered"] });
    const spec = await projectsSvc.submitSpec(companyId, projectId, actor);
    await db.update(approvals).set({ status: "approved", decidedByUserId: "approver-1", decidedAt: new Date() }).where(eq(approvals.id, spec.approvalId!));
    await projectsSvc.readSpec(companyId, projectId);
    const [agent] = await db.insert(agents).values({ companyId, name: "Security Reviewer", role: "worker", adapterType: "process", adapterConfig: {} }).returning();
    await expect(generation.startSecurityReview(companyId, projectId, actor, { agentId: agent!.id })).rejects.toMatchObject({ status: 409 });
    await db.insert(factoryProjectDocuments).values({
      companyId, projectId, kind: "sld", body: "SLD", status: "approved", version: 1, approvedVersion: 1, approvedBody: "Public REST API, PostgreSQL, S3 for PDFs.",
    });

    const job = await generation.startSecurityReview(companyId, projectId, actor, { agentId: agent!.id, feedback: "Focus on tenant isolation" });
    const [task] = await db.select().from(issues).where(eq(issues.id, job.issueId!));
    expect(task!.description).toContain("Public REST API, PostgreSQL, S3 for PDFs.");
    expect(task!.description).toContain("Focus on tenant isolation");
    await writeReport(job.issueId!, [
      { title: "Invoices readable across tenants", severity: "critical", category: "access_control", location: "GET /invoices/:id", requirementKeys: ["REQ-001"] },
      { title: "PDF bucket is public", severity: "high", category: "configuration", location: "s3://invoices" },
    ]);
    await db.update(issues).set({ status: "done" }).where(eq(issues.id, job.issueId!));

    expect((await generation.latestJobs(companyId, projectId)).security_review).toMatchObject({ status: "imported", result: { findingCount: 2 } });
    const register = await security.read(companyId, projectId);
    expect(register.findings.map((row) => [row.key, row.severity, row.requirementKeys])).toEqual([
      ["SEC-001", "critical", ["REQ-001"]],
      ["SEC-002", "high", []],
    ]);
    expect(await generation.handoff(companyId, projectId)).toMatchObject({ securityBlocking: 2 });
  });

  it("keeps findings company-scoped", async () => {
    const first = await newProject();
    const second = await newProject();
    await expect(security.read(first.companyId, second.projectId)).rejects.toMatchObject({ status: 404 });
    const finding = await security.createFinding(second.companyId, second.projectId, actor, {
      title: "x", severity: "low", category: "other", description: "", location: "", recommendation: "", requirementKeys: [],
    });
    await expect(security.addEvidence(first.companyId, second.projectId, finding.id, actor, { note: "n" })).rejects.toMatchObject({ status: 404 });
  });
});
