import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { activityLog, approvals, companies, createDb, factoryProjectDocuments, issues, projects } from "@paperclipai/db";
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

describeEmbeddedPostgres("factory release readiness and sign-off", () => {
  let db!: Db;
  let tempDb: Awaited<ReturnType<typeof startEmbeddedPostgresTestDatabase>> | null = null;
  let projectsSvc!: ReturnType<typeof import("../services/factory-projects.js")["factoryProjectService"]>;
  let releases!: ReturnType<typeof import("../services/factory-releases.js")["factoryReleaseService"]>;
  let security!: ReturnType<typeof import("../services/factory-security.js")["factorySecurityService"]>;

  beforeAll(async () => {
    tempDb = await startEmbeddedPostgresTestDatabase("paperclip-factory-releases-");
    db = createDb(tempDb.connectionString);
    projectsSvc = (await import("../services/factory-projects.js")).factoryProjectService(db);
    releases = (await import("../services/factory-releases.js")).factoryReleaseService(db);
    security = (await import("../services/factory-security.js")).factorySecurityService(db);
  }, 600_000);

  afterAll(async () => {
    await tempDb?.cleanup();
  });

  async function newProject() {
    const [company] = await db.insert(companies).values({
      name: `Factory ${randomUUID()}`,
      issuePrefix: `FR${randomUUID().replace(/-/g, "").slice(0, 6).toUpperCase()}`,
    }).returning();
    const [project] = await db.insert(projects).values({ companyId: company!.id, name: "Invoicing" }).returning();
    return { companyId: company!.id, projectId: project!.id };
  }

  async function approve(approvalId: string, status = "approved", decisionNote: string | null = null) {
    await db.update(approvals).set({ status, decisionNote, decidedByUserId: "approver-1", decidedAt: new Date() }).where(eq(approvals.id, approvalId));
  }

  it("reports readiness from the other modules and gates the sign-off", async () => {
    const { companyId, projectId } = await newProject();
    let state = await releases.read(companyId, projectId);
    expect(state.readiness.ready).toBe(false);
    expect(state.releases).toEqual([]);
    await expect(releases.submit(companyId, projectId, actor, { version: "1.0.0", notes: "" })).rejects.toMatchObject({ status: 422 });

    await projectsSvc.saveIntake(companyId, projectId, actor, completeAnswers);
    await projectsSvc.submitIntake(companyId, projectId, actor);
    await projectsSvc.createRequirement(companyId, projectId, actor, { title: "Create invoices", description: "", kind: "functional", priority: "must", acceptanceCriteria: ["Numbered"] });
    await approve((await projectsSvc.submitSpec(companyId, projectId, actor)).approvalId!);
    await projectsSvc.readSpec(companyId, projectId);
    await db.insert(factoryProjectDocuments).values([
      { companyId, projectId, kind: "srd", body: "SRD", status: "approved", version: 1, approvedVersion: 1, approvedBody: "SRD" },
      { companyId, projectId, kind: "sld", body: "SLD", status: "approved", version: 1, approvedVersion: 1, approvedBody: "SLD" },
    ]);
    await security.createFinding(companyId, projectId, actor, {
      title: "Public bucket", severity: "high", category: "configuration", description: "", location: "s3", recommendation: "", requirementKeys: [],
    });
    await db.insert(issues).values({ companyId, projectId, title: "Build it", status: "in_progress", identifier: `REL-${randomUUID().slice(0, 6)}` });

    state = await releases.read(companyId, projectId);
    const failing = state.readiness.checks.filter((check) => !check.passed).map((check) => check.key);
    expect(failing).toEqual(expect.arrayContaining(["test_plan", "must_passing", "security_blocking", "open_tasks"]));
    expect(failing).not.toContain("spec");
    expect(failing).not.toContain("documents");

    // Not ready: submitting needs an override reason, which is recorded and shown to the approver.
    state = await releases.submit(companyId, projectId, actor, { version: "1.0.0", notes: "Pilot", overrideReason: "Pilot for one customer; the bucket fix ships next week." });
    const [release] = state.releases;
    expect(release).toMatchObject({ version: "1.0.0", status: "in_review", ready: false, overrideReason: expect.stringContaining("Pilot") });
    expect(release!.readiness.checks.find((check) => check.key === "security_blocking")?.passed).toBe(false);
    const [approval] = await db.select().from(approvals).where(eq(approvals.id, release!.approvalId!));
    expect(String((approval!.payload as { summary: string }).summary)).toContain("NOT READY");
    expect((await projectsSvc.commandCenter(companyId)).pendingApprovals).toEqual([expect.objectContaining({ id: release!.approvalId, kind: "release" })]);
    await expect(releases.submit(companyId, projectId, actor, { version: "1.0.1", notes: "", overrideReason: "Another one while the first is in review." })).rejects.toMatchObject({ status: 409 });

    await approve(release!.approvalId!, "approved", "Ship the pilot");
    state = await releases.read(companyId, projectId);
    expect(state.releases[0]).toMatchObject({ status: "approved", decisionNote: "Ship the pilot" });
    await expect(releases.submit(companyId, projectId, actor, { version: "1.0.0", notes: "", overrideReason: "Same version signed off twice is refused." })).rejects.toMatchObject({ status: 409 });
    expect((await projectsSvc.commandCenter(companyId)).projects[0]).toMatchObject({ release: { version: "1.0.0", status: "approved", ready: false } });

    // A rejected release frees its version for a new submission.
    state = await releases.submit(companyId, projectId, actor, { version: "1.1.0", notes: "", overrideReason: "Second pilot; known gaps are listed above." });
    await approve(state.releases[0]!.approvalId!, "rejected", "Fix the bucket first");
    expect((await releases.read(companyId, projectId)).releases[0]).toMatchObject({ version: "1.1.0", status: "rejected" });
    await releases.submit(companyId, projectId, actor, { version: "1.1.0", notes: "", overrideReason: "Resubmitting after the bucket review." });

    const actions = (await db.select({ action: activityLog.action }).from(activityLog).where(eq(activityLog.companyId, companyId))).map((row) => row.action);
    expect(actions).toEqual(expect.arrayContaining(["factory_release.submitted", "factory_release.approved", "factory_release.rejected"]));
  });

  it("keeps releases company-scoped", async () => {
    const first = await newProject();
    const second = await newProject();
    await expect(releases.read(first.companyId, second.projectId)).rejects.toMatchObject({ status: 404 });
    await expect(releases.submit(first.companyId, second.projectId, actor, { version: "1.0.0", notes: "", overrideReason: "Cross-company attempt must fail." })).rejects.toMatchObject({ status: 404 });
  });
});
