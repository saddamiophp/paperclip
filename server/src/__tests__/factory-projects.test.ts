import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { activityLog, agents, approvals, companies, createDb, issues, projectAccessMembers, projects } from "@paperclipai/db";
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

describeEmbeddedPostgres("factory project intake and specification", () => {
  let db!: Db;
  let tempDb: Awaited<ReturnType<typeof startEmbeddedPostgresTestDatabase>> | null = null;
  let service!: ReturnType<typeof import("../services/factory-projects.js")["factoryProjectService"]>;

  beforeAll(async () => {
    tempDb = await startEmbeddedPostgresTestDatabase("paperclip-factory-projects-");
    db = createDb(tempDb.connectionString);
    service = (await import("../services/factory-projects.js")).factoryProjectService(db);
  }, 600_000);

  afterAll(async () => {
    await tempDb?.cleanup();
  });

  async function newProject() {
    const [company] = await db.insert(companies).values({
      name: `Factory ${randomUUID()}`,
      issuePrefix: `FP${randomUUID().replace(/-/g, "").slice(0, 6).toUpperCase()}`,
    }).returning();
    const [project] = await db.insert(projects).values({ companyId: company!.id, name: "Invoicing" }).returning();
    return { companyId: company!.id, projectId: project!.id };
  }

  /** The board approves intake and specification together, so specs need a submitted intake. */
  async function submittedIntake(companyId: string, projectId: string) {
    await service.saveIntake(companyId, projectId, actor, completeAnswers);
    await service.submitIntake(companyId, projectId, actor);
  }

  async function decide(approvalId: string, status: "approved" | "rejected" | "cancelled", decisionNote: string | null = null) {
    await db.update(approvals).set({ status, decisionNote, decidedByUserId: "approver-1", decidedAt: new Date() }).where(eq(approvals.id, approvalId));
  }

  it("saves a draft intake, drops hidden answers and submits once complete", async () => {
    const { companyId, projectId } = await newProject();
    const empty = await service.readIntake(companyId, projectId);
    expect(empty).toMatchObject({ status: "draft", answers: {}, progress: { answered: 0, required: 10 } });

    const saved = await service.saveIntake(companyId, projectId, actor, { ...completeAnswers, auth_methods: ["sso"] });
    expect(saved.answers).not.toHaveProperty("auth_methods");
    expect(saved.progress).toEqual({ answered: 10, required: 10 });

    await expect(service.saveIntake(companyId, projectId, actor, { platforms: ["tv"] })).rejects.toMatchObject({ status: 422 });

    const submitted = await service.submitIntake(companyId, projectId, actor);
    expect(submitted.status).toBe("submitted");

    const reopened = await service.saveIntake(companyId, projectId, actor, { ...completeAnswers, needs_auth: true });
    expect(reopened.status).toBe("draft");
    await expect(service.submitIntake(companyId, projectId, actor)).rejects.toMatchObject({ status: 422 });

    const actions = (await db.select({ action: activityLog.action }).from(activityLog).where(eq(activityLog.companyId, companyId))).map((row) => row.action);
    expect(actions).toEqual(expect.arrayContaining(["factory_intake.saved", "factory_intake.submitted"]));
  });

  it("numbers requirements with stable keys that are never reused", async () => {
    const { companyId, projectId } = await newProject();
    const first = await service.createRequirement(companyId, projectId, actor, { title: "Create invoices", description: "", kind: "functional", priority: "must", acceptanceCriteria: ["An invoice has a number"] });
    const second = await service.createRequirement(companyId, projectId, actor, { title: "Export PDF", description: "", kind: "functional", priority: "should", acceptanceCriteria: ["PDF downloads"] });
    expect([first.key, second.key]).toEqual(["REQ-001", "REQ-002"]);
    await service.deleteRequirement(companyId, projectId, second.id, actor);
    const third = await service.createRequirement(companyId, projectId, actor, { title: "Email invoice", description: "", kind: "functional", priority: "could", acceptanceCriteria: ["Email is sent"] });
    expect(third.key).toBe("REQ-003");
  });

  it("gates the specification on approval and records the approved baseline", async () => {
    const { companyId, projectId } = await newProject();
    await service.createRequirement(companyId, projectId, actor, { title: "Placeholder", description: "", kind: "functional", priority: "wont", acceptanceCriteria: [] });
    await expect(service.submitSpec(companyId, projectId, actor)).rejects.toMatchObject({ status: 422, details: { code: "intake_not_submitted" } });
    const placeholder = (await service.readSpec(companyId, projectId)).requirements[0]!;
    await service.deleteRequirement(companyId, projectId, placeholder.id, actor);
    await submittedIntake(companyId, projectId);
    await expect(service.submitSpec(companyId, projectId, actor)).rejects.toMatchObject({ status: 422 });

    const req = await service.createRequirement(companyId, projectId, actor, { title: "Create invoices", description: "", kind: "functional", priority: "must", acceptanceCriteria: [] });
    await expect(service.submitSpec(companyId, projectId, actor)).rejects.toMatchObject({ status: 422 });
    await service.updateRequirement(companyId, projectId, req.id, actor, { acceptanceCriteria: ["An invoice has a unique number"] });

    const inReview = await service.submitSpec(companyId, projectId, actor);
    expect(inReview.status).toBe("in_review");
    expect(inReview.approval?.status).toBe("pending");
    const [approval] = await db.select().from(approvals).where(eq(approvals.id, inReview.approvalId!));
    expect(approval).toMatchObject({ companyId, type: "request_board_approval", status: "pending" });
    expect((approval!.payload as Record<string, unknown>).factorySpec).toMatchObject({ projectId, requirementKeys: ["REQ-002"] });

    // Locked while in review.
    await expect(service.updateRequirement(companyId, projectId, req.id, actor, { title: "Changed" })).rejects.toMatchObject({ status: 409 });
    await expect(service.submitSpec(companyId, projectId, actor)).rejects.toMatchObject({ status: 409 });

    await decide(approval!.id, "approved");
    const approved = await service.readSpec(companyId, projectId);
    expect(approved).toMatchObject({ status: "approved", baselineVersion: 1 });
    expect(approved.requirements.map((row) => row.status)).toEqual(["approved"]);
    expect(approved.approvedBaseline).toEqual([expect.objectContaining({ key: "REQ-002", acceptanceCriteria: ["An invoice has a unique number"] })]);

    // Reading again does not apply the decision twice.
    expect(await service.reconcileSpec(companyId, projectId)).toBe(false);

    // Editing an approved spec reopens it as a draft; the baseline is kept until the next approval.
    await service.updateRequirement(companyId, projectId, req.id, actor, { title: "Create and number invoices" });
    const reopened = await service.readSpec(companyId, projectId);
    expect(reopened).toMatchObject({ status: "draft", baselineVersion: 1 });
    expect(reopened.requirements[0]).toMatchObject({ status: "draft", title: "Create and number invoices" });
    expect(reopened.approvedBaseline?.[0]?.title).toBe("Create invoices");
  });

  it("returns a rejected specification for changes with the reviewer's note", async () => {
    const { companyId, projectId } = await newProject();
    await submittedIntake(companyId, projectId);
    await service.createRequirement(companyId, projectId, actor, { title: "Create invoices", description: "", kind: "functional", priority: "must", acceptanceCriteria: ["Numbered"] });
    const submitted = await service.submitSpec(companyId, projectId, actor);
    await decide(submitted.approvalId!, "rejected", "Add tax rules");
    const spec = await service.readSpec(companyId, projectId);
    expect(spec).toMatchObject({ status: "changes_requested", reviewNote: "Add tax rules", baselineVersion: 0 });
    expect(spec.requirements[0]!.status).toBe("draft");
  });

  it("keeps projects company-scoped", async () => {
    const first = await newProject();
    const second = await newProject();
    await expect(service.readIntake(first.companyId, second.projectId)).rejects.toMatchObject({ status: 404 });
    await expect(service.createRequirement(first.companyId, second.projectId, actor, { title: "x", description: "", kind: "functional", priority: "must", acceptanceCriteria: [] })).rejects.toMatchObject({ status: 404 });
  });

  it("summarises projects, live runs and pending approvals for the Command Center", async () => {
    const { companyId, projectId } = await newProject();
    await submittedIntake(companyId, projectId);
    await service.createRequirement(companyId, projectId, actor, { title: "Create invoices", description: "", kind: "functional", priority: "must", acceptanceCriteria: ["Numbered"] });
    const submitted = await service.submitSpec(companyId, projectId, actor);

    const overview = await service.commandCenter(companyId);
    expect(overview.projects).toEqual([expect.objectContaining({
      id: projectId,
      intake: { status: "submitted", progress: { answered: 10, required: 10 } },
      spec: expect.objectContaining({ status: "in_review", requirementCount: 1, approvedCount: 0 }),
    })]);
    expect(overview.pendingApprovals).toEqual([expect.objectContaining({ id: submitted.approvalId, kind: "specification" })]);

    await decide(submitted.approvalId!, "approved");
    const after = await service.commandCenter(companyId);
    expect(after.projects[0]!.spec).toMatchObject({ status: "approved", approvedCount: 1, baselineVersion: 1 });
    expect(after.pendingApprovals).toEqual([]);
  });

  describe("AI drafting and the SDLC document pack", () => {
    let generation!: ReturnType<typeof import("../services/factory-generation.js")["factoryGenerationService"]>;
    let documents!: ReturnType<typeof import("../services/documents.js")["documentService"]>;

    beforeAll(async () => {
      generation = (await import("../services/factory-generation.js")).factoryGenerationService(db);
      documents = (await import("../services/documents.js")).documentService(db);
    });

    async function newAgent(companyId: string, name = "Business Analyst") {
      const [agent] = await db.insert(agents).values({ companyId, name, role: "worker", adapterType: "process", adapterConfig: {} }).returning();
      return agent!;
    }

    async function finishTask(issueId: string, docs: Record<string, string>) {
      for (const [key, body] of Object.entries(docs)) {
        await documents.upsertIssueDocument({ issueId, key, format: "markdown", body });
      }
      await db.update(issues).set({ status: "done" }).where(eq(issues.id, issueId));
    }

    const brief = "Finance needs a web portal to create, approve and email invoices; managers sign in with SSO.";

    it("imports an agent's intake and specification draft from its task", async () => {
      const { companyId, projectId } = await newProject();
      const agent = await newAgent(companyId);
      const job = await generation.startIntakeSpec(companyId, projectId, actor, { agentId: agent.id, brief });
      expect(job).toMatchObject({ kind: "intake_spec", status: "running", agentId: agent.id });
      const [task] = await db.select().from(issues).where(eq(issues.id, job.issueId!));
      expect(task).toMatchObject({ projectId, assigneeAgentId: agent.id, status: "todo" });
      expect(task!.description).toContain(brief);
      expect(task!.description).toContain("factory-intake-spec");
      await expect(generation.startIntakeSpec(companyId, projectId, actor, { agentId: agent.id, brief })).rejects.toMatchObject({ status: 409 });

      // Not done yet: nothing is imported.
      expect((await generation.latestJobs(companyId, projectId)).intake_spec?.status).toBe("running");

      await finishTask(job.issueId!, {
        "factory-intake-spec": "Assumed web only.\n```json\n" + JSON.stringify({
          answers: { ...completeAnswers, needs_auth: true, auth_methods: ["sso"], platforms: ["web", "tv"] },
          requirements: [
            { title: "Create invoices", description: "", kind: "functional", priority: "must", acceptanceCriteria: ["An invoice has a number"] },
            { title: "SSO sign-in", kind: "non_functional", priority: "must", acceptanceCriteria: ["Managers sign in with SSO"] },
          ],
        }) + "\n```",
      });
      const latest = await generation.latestJobs(companyId, projectId);
      expect(latest.intake_spec).toMatchObject({ status: "imported", result: { requirementCount: 2 }, warnings: ['Ignored an invalid answer to "platforms".'] });
      const intake = await service.readIntake(companyId, projectId);
      expect(intake).toMatchObject({ brief, status: "draft" });
      expect(intake.answers).toMatchObject({ needs_auth: true, auth_methods: ["sso"] });
      expect(intake.answers).not.toHaveProperty("platforms");
      expect((await service.readSpec(companyId, projectId)).requirements.map((row) => row.key)).toEqual(["REQ-001", "REQ-002"]);

      // Regenerating replaces the requirement set without reusing keys.
      const again = await generation.startIntakeSpec(companyId, projectId, actor, { agentId: agent.id, brief, feedback: "Merge into one requirement" });
      await finishTask(again.issueId!, { "factory-intake-spec": "```json\n" + JSON.stringify({ answers: {}, requirements: [{ title: "Invoices", acceptanceCriteria: ["Numbered"] }] }) + "\n```" });
      await generation.reconcileJobs(companyId, projectId);
      expect((await service.readSpec(companyId, projectId)).requirements.map((row) => row.key)).toEqual(["REQ-003"]);
    });

    it("fails a draft the agent did not deliver and refuses agents outside a private project", async () => {
      const { companyId, projectId } = await newProject();
      const agent = await newAgent(companyId);
      const job = await generation.startIntakeSpec(companyId, projectId, actor, { agentId: agent.id, brief });
      await finishTask(job.issueId!, {});
      expect((await generation.latestJobs(companyId, projectId)).intake_spec).toMatchObject({ status: "failed", error: expect.stringContaining("factory-intake-spec") });

      await db.update(projects).set({ visibility: "private" }).where(eq(projects.id, projectId));
      await expect(generation.startIntakeSpec(companyId, projectId, actor, { agentId: agent.id, brief }))
        .rejects.toMatchObject({ status: 422, details: { code: "agent_not_project_member" } });
      await db.insert(projectAccessMembers).values({ companyId, projectId, subjectType: "agent", subjectId: agent.id });
      await expect(generation.startIntakeSpec(companyId, projectId, actor, { agentId: agent.id, brief })).resolves.toMatchObject({ status: "running" });
    });

    it("writes, reviews and approves the SRD and SLD, and hands off only approved text", async () => {
      const { companyId, projectId } = await newProject();
      const architect = await newAgent(companyId, "Architect");
      await expect(generation.startSdlcDocs(companyId, projectId, actor, { agentId: architect.id })).rejects.toMatchObject({ status: 409 });

      await submittedIntake(companyId, projectId);
      await service.createRequirement(companyId, projectId, actor, { title: "Create invoices", description: "", kind: "functional", priority: "must", acceptanceCriteria: ["Numbered"] });
      const spec = await service.submitSpec(companyId, projectId, actor);
      await decide(spec.approvalId!, "approved");
      await service.readSpec(companyId, projectId);

      const job = await generation.startSdlcDocs(companyId, projectId, actor, { agentId: architect.id });
      const [task] = await db.select().from(issues).where(eq(issues.id, job.issueId!));
      expect(task!.description).toContain("REQ-001");
      const srd = `# SRD\n${"Covers REQ-001. ".repeat(20)}`.trim();
      const sld = `# SLD\n${"Postgres and a REST API. ".repeat(20)}`.trim();
      await finishTask(job.issueId!, { srd, sld });
      await generation.reconcileJobs(companyId, projectId);
      const drafts = await generation.readDocuments(companyId, projectId);
      expect(drafts.map((doc) => [doc.kind, doc.status, doc.version])).toEqual([["srd", "draft", 1], ["sld", "draft", 1]]);
      expect((await generation.handoff(companyId, projectId))).toMatchObject({ ready: false, missing: ["Approve the SRD"] });

      for (const kind of ["srd", "sld"] as const) {
        const submitted = await generation.submitDocument(companyId, projectId, kind, actor);
        const approvalId = submitted.find((doc) => doc.kind === kind)!.approvalId!;
        await expect(generation.updateDocument(companyId, projectId, kind, actor, { body: "x", expectedVersion: 1 })).rejects.toMatchObject({ status: 409 });
        await decide(approvalId, "approved");
      }
      const ready = await generation.handoff(companyId, projectId);
      expect(ready).toMatchObject({ ready: true, srdVersion: 1, sldVersion: 1, baselineVersion: 1 });
      expect(ready.pack.srd).toBe(srd);

      // An edit after approval is a new draft; agents keep receiving the approved text.
      await generation.updateDocument(companyId, projectId, "srd", actor, { body: `${srd}\nEdited.`, expectedVersion: 1 });
      await expect(generation.updateDocument(companyId, projectId, "srd", actor, { body: "stale", expectedVersion: 1 })).rejects.toMatchObject({ status: 409 });
      const afterEdit = await generation.handoff(companyId, projectId);
      expect(afterEdit).toMatchObject({ ready: true, srdVersion: 1 });
      expect(afterEdit.pack.srd).toBe(srd);

      const overview = await service.commandCenter(companyId);
      expect(overview.projects[0]).toMatchObject({ documents: { srd: { status: "draft", approvedVersion: 1 }, sld: { status: "approved", approvedVersion: 1 } }, generating: [] });
    });
  });
});
