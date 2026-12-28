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

describeEmbeddedPostgres("factory design brief and artifacts", () => {
  let db!: Db;
  let tempDb: Awaited<ReturnType<typeof startEmbeddedPostgresTestDatabase>> | null = null;
  let projectsSvc!: ReturnType<typeof import("../services/factory-projects.js")["factoryProjectService"]>;
  let design!: ReturnType<typeof import("../services/factory-design.js")["factoryDesignService"]>;
  let generation!: ReturnType<typeof import("../services/factory-generation.js")["factoryGenerationService"]>;
  let documents!: ReturnType<typeof import("../services/documents.js")["documentService"]>;

  beforeAll(async () => {
    tempDb = await startEmbeddedPostgresTestDatabase("paperclip-factory-design-");
    db = createDb(tempDb.connectionString);
    projectsSvc = (await import("../services/factory-projects.js")).factoryProjectService(db);
    design = (await import("../services/factory-design.js")).factoryDesignService(db);
    generation = (await import("../services/factory-generation.js")).factoryGenerationService(db);
    documents = (await import("../services/documents.js")).documentService(db);
  }, 600_000);

  afterAll(async () => {
    await tempDb?.cleanup();
  });

  async function newProject() {
    const [company] = await db.insert(companies).values({
      name: `Factory ${randomUUID()}`,
      issuePrefix: `FD${randomUUID().replace(/-/g, "").slice(0, 6).toUpperCase()}`,
    }).returning();
    const [project] = await db.insert(projects).values({ companyId: company!.id, name: "Invoicing" }).returning();
    return { companyId: company!.id, projectId: project!.id };
  }

  async function approveSpec(companyId: string, projectId: string) {
    await projectsSvc.saveIntake(companyId, projectId, actor, completeAnswers);
    await projectsSvc.submitIntake(companyId, projectId, actor);
    await projectsSvc.createRequirement(companyId, projectId, actor, { title: "Create invoices", description: "", kind: "functional", priority: "must", acceptanceCriteria: ["Numbered"] });
    const spec = await projectsSvc.submitSpec(companyId, projectId, actor);
    await db.update(approvals).set({ status: "approved", decidedByUserId: "approver-1", decidedAt: new Date() }).where(eq(approvals.id, spec.approvalId!));
    await projectsSvc.readSpec(companyId, projectId);
  }

  async function writeDoc(issueId: string, key: string, body: string) {
    const current = await documents.getIssueDocumentByKey(issueId, key);
    await documents.upsertIssueDocument({ issueId, key, format: "markdown", body, baseRevisionId: current?.latestRevisionId ?? null });
  }

  const artifact = (title: string, url: string) => ({ title, kind: "mockup" as const, description: "", requirementKeys: ["REQ-001"], url, note: "" });

  it("approves the brief and the submitted artifact versions as one package", async () => {
    const { companyId, projectId } = await newProject();
    await expect(design.submitPackage(companyId, projectId, actor)).rejects.toMatchObject({ status: 409 });
    await approveSpec(companyId, projectId);
    await expect(design.submitPackage(companyId, projectId, actor)).rejects.toMatchObject({ status: 422 });

    let state = await design.updateBrief(companyId, projectId, actor, { body: "# Brief\nPersonas…", expectedVersion: 0 });
    await expect(design.updateBrief(companyId, projectId, actor, { body: "stale", expectedVersion: 0 })).rejects.toMatchObject({ status: 409 });
    state = await design.createArtifact(companyId, projectId, actor, artifact("Invoice list", "https://figma.com/a"));
    await expect(design.createArtifact(companyId, projectId, actor, artifact(" invoice  LIST", "https://figma.com/x"))).rejects.toMatchObject({ status: 409 });
    await expect(design.createArtifact(companyId, projectId, actor, { ...artifact("Other", "https://figma.com/o"), requirementKeys: ["REQ-999"] })).rejects.toMatchObject({ status: 422 });
    const artifactId = state.artifacts[0]!.id;
    expect(state.artifacts[0]).toMatchObject({ key: "DES-001", latestVersion: 1, approvedVersion: 0 });

    state = await design.submitPackage(companyId, projectId, actor);
    expect(state.brief.status).toBe("in_review");
    const approvalId = state.brief.approvalId!;
    expect((await projectsSvc.commandCenter(companyId)).pendingApprovals).toEqual([expect.objectContaining({ id: approvalId, kind: "design" })]);
    await expect(design.updateBrief(companyId, projectId, actor, { body: "edit", expectedVersion: 1 })).rejects.toMatchObject({ status: 409 });

    // A version added during review is not part of the approval.
    await design.addVersion(companyId, projectId, artifactId, actor, { url: "https://figma.com/b", note: "tweak" });
    await db.update(approvals).set({ status: "approved", decidedByUserId: "approver-1", decidedAt: new Date() }).where(eq(approvals.id, approvalId));
    state = await design.read(companyId, projectId);
    expect(state.brief).toMatchObject({ approvedVersion: 1, approvedBody: "# Brief\nPersonas…", status: "draft" });
    expect(state.artifacts[0]).toMatchObject({ latestVersion: 2, approvedVersion: 1 });
    expect(state.pendingChanges).toEqual({ brief: false, artifacts: ["DES-001"] });
    await expect(design.deleteArtifact(companyId, projectId, artifactId, actor)).rejects.toMatchObject({ status: 409 });

    // The approved package reaches agents; the newer version does not.
    expect(await generation.handoff(companyId, projectId)).toMatchObject({ designVersion: 1 });
    const { handoffBrief } = await import("../services/factory-generation-prompts.js");
    const brief = handoffBrief({ projectName: "Invoicing", baselineVersion: 1, srdVersion: 1, sldVersion: 1, designVersion: 1 });
    expect(brief).toContain("approved-design-artifacts");
    expect(brief).toContain("Jira project for **Invoicing**");

    // Rejection returns the package for changes.
    state = await design.submitPackage(companyId, projectId, actor);
    await db.update(approvals).set({ status: "rejected", decisionNote: "Add empty states", decidedByUserId: "approver-1", decidedAt: new Date() }).where(eq(approvals.id, state.brief.approvalId!));
    state = await design.read(companyId, projectId);
    expect(state.brief).toMatchObject({ status: "changes_requested", reviewNote: "Add empty states", approvedVersion: 1 });
    expect(state.artifacts[0]!.approvedVersion).toBe(1);

    const actions = (await db.select({ action: activityLog.action }).from(activityLog).where(eq(activityLog.companyId, companyId))).map((row) => row.action);
    expect(actions).toEqual(expect.arrayContaining([
      "factory_design.brief_updated", "factory_design.artifact_created", "factory_design.submitted", "factory_design.artifact_version_added", "factory_design.approved", "factory_design.changes_requested",
    ]));
  });

  it("imports agent-reported artifacts once and adds versions to known ones", async () => {
    const { companyId, projectId } = await newProject();
    await approveSpec(companyId, projectId);
    const [task] = await db.insert(issues).values({ companyId, projectId, title: "Design screens", status: "in_progress", identifier: `DES-${randomUUID().slice(0, 6)}` }).returning();
    const report = (artifacts: unknown[]) => "Done.\n```json\n" + JSON.stringify({ artifacts }) + "\n```";
    await writeDoc(task!.id, "design-artifacts", report([
      { title: "Login", kind: "wireframe", url: "https://figma.com/login", requirementKeys: ["REQ-001", "REQ-404"] },
      { title: "Bad", url: "javascript:alert(1)" },
    ]));
    let state = await design.read(companyId, projectId);
    expect(state.artifacts.map((row) => [row.key, row.kind, row.requirementKeys, row.latestVersion])).toEqual([["DES-001", "wireframe", ["REQ-001"], 1]]);
    expect(state.artifacts[0]!.versions[0]).toMatchObject({ sourceIssueId: task!.id });
    expect(state.importWarnings.length).toBeGreaterThan(0);
    expect((await design.read(companyId, projectId)).artifacts[0]!.versions).toHaveLength(1);

    // A new revision: same link again (ignored), a version by key, and a re-report by title.
    await writeDoc(task!.id, "design-artifacts", report([
      { title: "Login", url: "https://figma.com/login" },
      { artifact: "DES-001", url: "https://figma.com/login-v2", note: "dark mode" },
      { title: "  LOGIN ", url: "https://figma.com/login-v3" },
    ]));
    state = await design.read(companyId, projectId);
    expect(state.artifacts).toHaveLength(1);
    expect(state.artifacts[0]!.versions.map((row) => row.url)).toEqual(["https://figma.com/login", "https://figma.com/login-v2", "https://figma.com/login-v3"]);
    expect((await design.read(companyId, projectId)).artifacts[0]!.latestVersion).toBe(3);
  });

  it("drafts the brief with an agent from the approved specification", async () => {
    const { companyId, projectId } = await newProject();
    const [agent] = await db.insert(agents).values({ companyId, name: "Designer", role: "worker", adapterType: "process", adapterConfig: {} }).returning();
    await expect(generation.startDesignBrief(companyId, projectId, actor, { agentId: agent!.id })).rejects.toMatchObject({ status: 409 });
    await approveSpec(companyId, projectId);
    const job = await generation.startDesignBrief(companyId, projectId, actor, { agentId: agent!.id, feedback: "Mobile first" });
    const [task] = await db.select().from(issues).where(eq(issues.id, job.issueId!));
    expect(task!.description).toContain("Create invoices");
    expect(task!.description).toContain("Mobile first");
    expect(task!.description).toContain("If you have Figma tools");
    await writeDoc(job.issueId!, "design-brief", "# Design brief\nMobile first.");
    await db.update(issues).set({ status: "done" }).where(eq(issues.id, job.issueId!));
    expect((await generation.latestJobs(companyId, projectId)).design_brief).toMatchObject({ status: "imported", result: { version: 1 } });
    expect((await design.read(companyId, projectId)).brief).toMatchObject({ body: "# Design brief\nMobile first.", version: 1, status: "draft" });
  });

  it("keeps the design company-scoped", async () => {
    const first = await newProject();
    const second = await newProject();
    await expect(design.read(first.companyId, second.projectId)).rejects.toMatchObject({ status: 404 });
    await approveSpec(second.companyId, second.projectId);
    const state = await design.createArtifact(second.companyId, second.projectId, actor, artifact("Home", "https://figma.com/h"));
    await expect(design.addVersion(first.companyId, second.projectId, state.artifacts[0]!.id, actor, { url: "https://figma.com/x", note: "" })).rejects.toMatchObject({ status: 404 });
  });
});
