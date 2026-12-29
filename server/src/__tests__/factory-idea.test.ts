import { randomUUID } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { activityLog, agents, approvals, companies, createDb, factoryGenerationJobs, factoryWorkflowVersions, issueApprovals, issueComments, issues, projectWorkspaces, projects } from "@paperclipai/db";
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
const idea = "A portal where our clients see their invoices and pay them online by card.";

describeEmbeddedPostgres("factory idea to delivery", () => {
  let db!: Db;
  let tempDb: Awaited<ReturnType<typeof startEmbeddedPostgresTestDatabase>> | null = null;
  let generation!: ReturnType<typeof import("../services/factory-generation.js")["factoryGenerationService"]>;
  let documents!: ReturnType<typeof import("../services/documents.js")["documentService"]>;

  beforeAll(async () => {
    tempDb = await startEmbeddedPostgresTestDatabase("paperclip-factory-idea-");
    db = createDb(tempDb.connectionString);
    generation = (await import("../services/factory-generation.js")).factoryGenerationService(db);
    documents = (await import("../services/documents.js")).documentService(db);
  }, 600_000);

  afterAll(async () => {
    await tempDb?.cleanup();
  });

  async function newProject() {
    const [company] = await db.insert(companies).values({
      name: `Factory ${randomUUID()}`,
      issuePrefix: `FI${randomUUID().replace(/-/g, "").slice(0, 6).toUpperCase()}`,
    }).returning();
    const [project] = await db.insert(projects).values({ companyId: company!.id, name: "Invoice Portal" }).returning();
    return { companyId: company!.id, projectId: project!.id };
  }

  async function addWorkspace(companyId: string, projectId: string) {
    await db.insert(projectWorkspaces).values({ companyId, projectId, name: "Invoice Portal code", sourceType: "local_path", cwd: "D:/projects/invoice-portal", isPrimary: true });
  }

  async function newAgent(companyId: string, name: string, role: string, status = "idle") {
    const [agent] = await db.insert(agents).values({ companyId, name, role, status, adapterType: "process", adapterConfig: {} }).returning();
    return agent!;
  }

  async function finishTask(issueId: string, docs: Record<string, string>) {
    for (const [key, body] of Object.entries(docs)) {
      await documents.upsertIssueDocument({ issueId, key, format: "markdown", body });
    }
    await db.update(issues).set({ status: "done" }).where(eq(issues.id, issueId));
  }

  async function approve(approvalId: string) {
    await db.update(approvals).set({ status: "approved", decidedByUserId: "approver-1", decidedAt: new Date() }).where(eq(approvals.id, approvalId));
  }

  const questionsDoc = "Two things to settle.\n```json\n" + JSON.stringify({ questions: [
    { question: "How do clients sign in?", why: "Auth design", options: ["Email link", "Password"], assumption: "Email link" },
    { question: "Which payment provider?", assumption: "Stripe" },
  ] }) + "\n```";

  // The manager's plan: loose JSON, no positions or retry policies; the server fills those in.
  const deliveryWorkflowDoc = "Build, approve the release, then deploy.\n```json\n" + JSON.stringify({
    name: "Deliver Invoice Portal",
    nodes: [
      { id: "start", type: "trigger" },
      { id: "build", type: "agent_task", label: "ignored", config: { role: "developer", instructions: "Build the portal\nREQ-001 to REQ-003." } },
      { id: "release", type: "approval", config: { approverRole: "product_owner", instructions: "Approve the production release." } },
      { id: "deploy", type: "agent_task", config: { role: "devops", instructions: "Deploy to production" } },
      { id: "done", type: "end", config: { outcome: "completed" } },
    ],
    edges: [
      { source: "start", target: "build" }, { source: "build", target: "release" },
      { source: "release", target: "deploy" }, { source: "deploy", target: "done" },
    ],
  }) + "\n```";

  function srdDoc(titles: string[]) {
    return [
      "# Invoice Portal SRD",
      "## Solution design",
      "```mermaid",
      "graph TD; Client-->Portal",
      "```",
      "REST API on Postgres. ".repeat(15),
      "```json",
      JSON.stringify({ requirements: titles.map((title) => ({ title, kind: "functional", priority: "must", acceptanceCriteria: [`${title} works`] })) }),
      "```",
    ].join("\n");
  }

  it("goes from an idea to questions, an approved SRD and a delivery handover", async () => {
    const { companyId, projectId } = await newProject();
    await expect(generation.startIdea(companyId, projectId, actor, { idea })).rejects.toMatchObject({ status: 422, details: { code: "no_drafting_agent" } });
    // A paused agent is never picked, whatever its role.
    await newAgent(companyId, "Sleeping CTO", "cto", "paused");
    const architect = await newAgent(companyId, "Solution Architect", "cto");
    const manager = await newAgent(companyId, "Workflow Automation Manager", "pm");
    const engineer = await newAgent(companyId, "Engineer", "engineer");

    const asked = await generation.startIdea(companyId, projectId, actor, { idea });
    expect(asked).toMatchObject({ stage: "questions_drafting", idea, agents: { drafter: { id: architect.id }, manager: { id: manager.id } } });
    expect(asked.jobs.questions).toMatchObject({ kind: "idea_questions", status: "running", agentId: architect.id });
    await expect(generation.startIdea(companyId, projectId, actor, { idea })).rejects.toMatchObject({ status: 409 });
    const [questionTask] = await db.select().from(issues).where(eq(issues.id, asked.jobs.questions!.issueId!));
    expect(questionTask!.description).toContain(idea);
    expect(questionTask!.description).toContain("factory-questions");

    await finishTask(questionTask!.id, { "factory-questions": questionsDoc });
    const answering = await generation.ideaState(companyId, projectId);
    expect(answering.stage).toBe("answering");
    expect(answering.questions?.map((question) => [question.id, question.question])).toEqual([["q1", "How do clients sign in?"], ["q2", "Which payment provider?"]]);

    const drafting = await generation.answerIdea(companyId, projectId, actor, { answers: { q1: "Email link", q2: "  ", q7: "stray" } });
    expect(drafting).toMatchObject({ stage: "srd_drafting", answers: { q1: "Email link" } });
    const [srdTask] = await db.select().from(issues).where(eq(issues.id, drafting.jobs.srd!.issueId!));
    expect(srdTask!.description).toContain("Answer: Email link");
    expect(srdTask!.description).toContain("Use the stated assumption: Stripe");
    expect(srdTask!.description).toContain("starting at REQ-001");

    await finishTask(srdTask!.id, { srd: srdDoc(["View invoices", "Pay by card"]) });
    const review = await generation.ideaState(companyId, projectId);
    expect(review.stage).toBe("srd_review");
    expect(review.srd).toMatchObject({ status: "draft", version: 1, approvedVersion: 0 });
    expect(review.srd.body).toContain("```mermaid");
    expect(review.srd.body).not.toContain("acceptanceCriteria");
    expect(review.requirements.map((row) => row.key)).toEqual(["REQ-001", "REQ-002"]);

    // Changes go back to the agent with the current draft. Nothing is approved yet,
    // so the new draft numbers from REQ-001 again and its text matches the keys.
    const revising = await generation.reviseIdeaSrd(companyId, projectId, actor, { feedback: "Add refunds" });
    const [reviseTask] = await db.select().from(issues).where(eq(issues.id, revising.jobs.srd!.issueId!));
    expect(reviseTask!.description).toContain("Add refunds");
    expect(reviseTask!.description).toContain("REQ-002");
    expect(reviseTask!.description).toContain("starting at REQ-001");
    await finishTask(reviseTask!.id, { srd: srdDoc(["View invoices", "Pay by card", "Refund a payment"]) });
    expect((await generation.ideaState(companyId, projectId)).requirements.map((row) => row.key)).toEqual(["REQ-001", "REQ-002", "REQ-003"]);

    // One approval of the SRD approves the requirement baseline and hands over to the manager.
    const submitted = await generation.submitDocument(companyId, projectId, "srd", actor);
    expect((await generation.ideaState(companyId, projectId)).stage).toBe("srd_in_approval");
    await expect(generation.answerIdea(companyId, projectId, actor, { answers: {} })).rejects.toMatchObject({ status: 409 });
    await approve(submitted.find((doc) => doc.kind === "srd")!.approvalId!);

    // No workspace, nowhere to write code: the handover waits for one.
    const noWorkspace = await generation.ideaState(companyId, projectId);
    expect(noWorkspace).toMatchObject({ stage: "handing_over", workspace: null, jobs: { handover: null } });
    await expect(generation.restartHandover(companyId, projectId)).rejects.toMatchObject({ status: 422 });
    await addWorkspace(companyId, projectId);
    expect((await generation.workspaceReady(companyId, projectId, actor)).workspace).toMatchObject({ cwd: "D:/projects/invoice-portal" });

    // The manager plans delivery as a workflow; it does not create tasks itself.
    const drafting2 = await generation.ideaState(companyId, projectId);
    expect(drafting2).toMatchObject({ stage: "workflow_drafting", baselineVersion: 1, srd: { status: "approved", approvedVersion: 2 }, deliveryWorkflow: null });
    expect(drafting2.jobs.handover).toMatchObject({ kind: "delivery_workflow", status: "running", agentId: manager.id });

    // Every SRD version stays comparable: newest first, with the change request it answers.
    const versions = await generation.srdVersions(companyId, projectId);
    expect(versions.map((item) => [item.version, item.approved, item.current, item.feedback])).toEqual([[2, true, true, "Add refunds"], [1, false, false, null]]);
    expect(versions[0]!.body).not.toContain("acceptanceCriteria");
    const { compareFactoryRequirements } = await import("@paperclipai/shared");
    expect(compareFactoryRequirements(versions[1]!.requirements, versions[0]!.requirements).added.map((item) => item.title)).toEqual(["Refund a payment"]);
    const [planTask] = await db.select().from(issues).where(eq(issues.id, drafting2.jobs.handover!.issueId!));
    expect(planTask).toMatchObject({ assigneeAgentId: manager.id, projectId, title: "Plan delivery: Invoice Portal" });
    expect(planTask!.description).toContain("Folder: `D:/projects/invoice-portal`");
    expect(planTask!.description).toContain("REQ-003");
    expect(planTask!.description).toContain("delivery-workflow");
    expect(planTask!.description).toContain("you do not create tasks or assign agents");
    expect(await generation.handoff(companyId, projectId)).toMatchObject({ ready: true, srdVersion: 2, sldVersion: 0 });

    // The SRD approval also starts the test plan and the security review, with agents picked by role.
    const records = await db.select().from(factoryGenerationJobs)
      .where(and(eq(factoryGenerationJobs.projectId, projectId), inArray(factoryGenerationJobs.kind, ["test_plan", "security_review"])));
    expect(records.map((job) => [job.kind, job.status, job.agentId]).sort()).toEqual([
      ["security_review", "running", architect.id],
      ["test_plan", "running", engineer.id],
    ]);

    // Reading again never hands over twice.
    await generation.ideaState(companyId, projectId);
    const drafts = await db.select().from(factoryGenerationJobs)
      .where(and(eq(factoryGenerationJobs.projectId, projectId), inArray(factoryGenerationJobs.kind, ["handover", "delivery_workflow"])));
    expect(drafts).toHaveLength(1);
    const recordsAfter = await db.select().from(factoryGenerationJobs)
      .where(and(eq(factoryGenerationJobs.projectId, projectId), inArray(factoryGenerationJobs.kind, ["test_plan", "security_review"])));
    expect(recordsAfter).toHaveLength(2);
    await expect(generation.startIdea(companyId, projectId, actor, { idea })).rejects.toMatchObject({ status: 409 });
    await expect(generation.startDelivery(companyId, projectId, actor)).rejects.toMatchObject({ status: 409 });

    // The manager's workflow lands in the designer as a draft, with agents filled in by role.
    await finishTask(planTask!.id, { "delivery-workflow": deliveryWorkflowDoc });
    const review2 = await generation.ideaState(companyId, projectId);
    expect(review2).toMatchObject({
      stage: "workflow_review",
      jobs: { handover: { kind: "delivery_workflow", status: "imported" } },
      deliveryWorkflow: { name: "Deliver Invoice Portal", status: "draft", version: 1, agentSteps: 2, missingRoles: [], run: null },
    });
    const workflowId = review2.deliveryWorkflow!.workflowId;
    const [drafted] = await db.select().from(factoryWorkflowVersions).where(eq(factoryWorkflowVersions.workflowId, workflowId));
    const draftedSteps = drafted!.definition.nodes.filter((node) => node.type === "agent_task");
    expect(draftedSteps.map((node) => [node.id, node.type === "agent_task" ? node.config.agentId : null])).toEqual([["build", engineer.id], ["deploy", engineer.id]]);
    expect(drafted!.definition.nodes.every((node) => Number.isFinite(node.position.x))).toBe(true);

    // Start: the run's tasks are filed under one "Deliver" issue.
    const started = await generation.startDelivery(companyId, projectId, actor);
    expect(started).toMatchObject({ stage: "building", deliveryWorkflow: { status: "active", run: { status: "queued" } } });
    const deliveryIssueId = started.deliveryWorkflow!.run!.deliveryIssueId!;
    const [deliveryIssue] = await db.select().from(issues).where(eq(issues.id, deliveryIssueId));
    expect(deliveryIssue).toMatchObject({ title: "Deliver Invoice Portal", projectId, assigneeAgentId: null });
    await expect(generation.startDelivery(companyId, projectId, actor)).rejects.toMatchObject({ status: 409 });
    await expect(generation.restartHandover(companyId, projectId, { feedback: "More steps" })).rejects.toMatchObject({ status: 409 });

    const engine = (await import("../services/factory-workflow-engine.js")).factoryWorkflowEngine(db);
    await engine.advanceDue();
    const running = await generation.ideaState(companyId, projectId);
    const build = running.deliveryWorkflow!.run!.steps.find((step) => step.nodeId === "build")!;
    expect(build).toMatchObject({ status: "running", role: "developer", title: "Build the portal" });
    const [buildTask] = await db.select().from(issues).where(eq(issues.id, build.issue!.id));
    expect(buildTask).toMatchObject({ parentId: deliveryIssueId, assigneeAgentId: engineer.id, projectId });
    expect(running.delivery).toMatchObject({ issueId: deliveryIssueId, total: 1 });

    // Production waits for the board's approval step.
    await db.update(issues).set({ status: "done" }).where(eq(issues.id, buildTask!.id));
    await engine.advanceDue();
    const gated = await generation.ideaState(companyId, projectId);
    const release = gated.deliveryWorkflow!.run!.steps.find((step) => step.nodeId === "release")!;
    expect(release).toMatchObject({ type: "approval", status: "waiting_approval", approval: { status: "pending" } });
    await approve(release.approval!.id);
    await engine.advanceDue();
    const deploying = await generation.ideaState(companyId, projectId);
    const deploy = deploying.deliveryWorkflow!.run!.steps.find((step) => step.nodeId === "deploy")!;
    await db.update(issues).set({ status: "done" }).where(eq(issues.id, deploy.issue!.id));
    await engine.advanceDue();

    const delivered = await generation.ideaState(companyId, projectId);
    expect(delivered).toMatchObject({ stage: "delivered", deliveryWorkflow: { run: { status: "completed", outcome: "completed" } } });
    const [closed] = await db.select({ status: issues.status }).from(issues).where(eq(issues.id, deliveryIssueId));
    expect(closed!.status).toBe("done");
    const projectsSvc = (await import("../services/factory-projects.js")).factoryProjectService(db);

    // Lessons learned: the manager gets a retrospective task once per delivery.
    expect(delivered.jobs.retrospective).toMatchObject({ status: "running", agentId: manager.id });
    expect(delivered.learning).toMatchObject({ body: "", proposals: [], approval: null });
    const [retroTask] = await db.select().from(issues).where(eq(issues.id, delivered.jobs.retrospective!.issueId!));
    expect(retroTask).toMatchObject({ assigneeAgentId: manager.id, projectId, title: "Lessons learned: Invoice Portal" });
    expect(retroTask!.description).toContain(deliveryIssue!.identifier!);
    expect(retroTask!.description).toContain("factoryLearning");
    expect(retroTask!.description).toContain("/skills/<skillId>/files");
    await generation.ideaState(companyId, projectId);
    expect(await db.select().from(factoryGenerationJobs).where(and(eq(factoryGenerationJobs.projectId, projectId), eq(factoryGenerationJobs.kind, "retrospective")))).toHaveLength(1);

    // The proposals are visible while the board decides.
    await documents.upsertIssueDocument({
      issueId: retroTask!.id, key: "factory-retrospective", format: "markdown",
      body: ["Deploys were slow.", "```json", JSON.stringify({ proposals: [{ title: "Cache builds", skill: "deploy-app", change: "Reuse the build cache.", reason: "Deploys took 20 minutes." }] }), "```"].join("\n"),
    });
    const [lessons] = await db.insert(approvals).values({
      companyId, type: "request_board_approval", status: "pending", requestedByAgentId: manager.id,
      payload: { title: "Apply lessons learned from Invoice Portal", factoryLearning: { projectId } },
    }).returning();
    await db.insert(issueApprovals).values({ companyId, issueId: retroTask!.id, approvalId: lessons!.id, linkedByAgentId: manager.id });
    const reviewing = await generation.ideaState(companyId, projectId);
    expect(reviewing.learning).toMatchObject({
      body: "Deploys were slow.",
      proposals: [{ title: "Cache builds", skill: "deploy-app", change: "Reuse the build cache.", reason: "Deploys took 20 minutes." }],
      approval: { id: lessons!.id, status: "pending" },
    });
    const withLessons = await projectsSvc.commandCenter(companyId);
    expect(withLessons.projects[0]!.idea).toMatchObject({ learningPending: true, handover: "imported", deliveryWorkflow: true, deliveryRun: "completed" });
    expect(withLessons.pendingApprovals).toEqual(expect.arrayContaining([expect.objectContaining({ id: lessons!.id, kind: "lessons" })]));
    await approve(lessons!.id);
    await db.update(issues).set({ status: "done" }).where(eq(issues.id, retroTask!.id));
    expect((await generation.ideaState(companyId, projectId)).jobs.retrospective).toMatchObject({ status: "imported", result: { proposalCount: 1 } });

    const actions = (await db.select({ action: activityLog.action, details: activityLog.details }).from(activityLog).where(eq(activityLog.companyId, companyId)));
    expect(actions.map((row) => row.action)).toEqual(expect.arrayContaining(["factory_generation.started", "factory_document.approved", "factory_spec.approved", "factory_idea.delivery_started"]));
    expect(actions.find((row) => row.action === "factory_spec.approved")?.details).toMatchObject({ via: "srd", requirementCount: 3 });
  });

  it("fails a questions task without its document and restarts a cancelled handover only on request", async () => {
    const { companyId, projectId } = await newProject();
    await newAgent(companyId, "Architect", "cto");
    const started = await generation.startIdea(companyId, projectId, actor, { idea });
    await finishTask(started.jobs.questions!.issueId!, {});
    const failed = await generation.ideaState(companyId, projectId);
    expect(failed.stage).toBe("idea");
    expect(failed.jobs.questions).toMatchObject({ status: "failed", error: expect.stringContaining("factory-questions") });

    const retried = await generation.startIdea(companyId, projectId, actor, { idea });
    await finishTask(retried.jobs.questions!.issueId!, { "factory-questions": "```json\n{\"questions\":[]}\n```" });
    const noQuestions = await generation.answerIdea(companyId, projectId, actor, { answers: {} });
    await finishTask(noQuestions.jobs.srd!.issueId!, { srd: srdDoc(["View invoices"]) });
    await addWorkspace(companyId, projectId);
    const submitted = await generation.submitDocument(companyId, projectId, "srd", actor);
    await approve(submitted.find((doc) => doc.kind === "srd")!.approvalId!);

    // No PM agent: the architect's role is a manager fallback, so the handover starts on this read.
    const waiting = await generation.ideaState(companyId, projectId);
    expect(waiting).toMatchObject({ stage: "workflow_drafting", agents: { manager: { role: "cto" } } });
    expect(waiting.jobs.handover).toMatchObject({ kind: "delivery_workflow", status: "running" });

    await db.update(issues).set({ status: "cancelled" }).where(eq(issues.id, waiting.jobs.handover!.issueId!));
    const cancelled = await generation.ideaState(companyId, projectId);
    expect(cancelled).toMatchObject({ stage: "handing_over", jobs: { handover: { status: "cancelled" } } });
    const restarted = await generation.restartHandover(companyId, projectId);
    expect(restarted).toMatchObject({ stage: "workflow_drafting", jobs: { handover: { status: "running" } } });

    // A workflow that cannot run fails the draft with the reasons, and can be drafted again.
    await finishTask(restarted.jobs.handover!.issueId!, { "delivery-workflow": "```json\n" + JSON.stringify({ nodes: [{ id: "start", type: "trigger" }, { id: "build", type: "agent_task", config: { role: "developer", instructions: "Build" } }], edges: [{ source: "start", target: "build" }] }) + "\n```" });
    const invalid = await generation.ideaState(companyId, projectId);
    expect(invalid).toMatchObject({ stage: "handing_over", jobs: { handover: { status: "failed", error: expect.stringContaining("cannot run") } } });

    // A redraft carries the board's feedback and becomes a new version of the same workflow.
    const redrafting = await generation.restartHandover(companyId, projectId, { feedback: "Deploy after the release approval." });
    const [redraftTask] = await db.select().from(issues).where(eq(issues.id, redrafting.jobs.handover!.issueId!));
    expect(redraftTask!.description).toContain("Deploy after the release approval.");
    await finishTask(redraftTask!.id, { "delivery-workflow": deliveryWorkflowDoc });

    // The architect can build (developer) but nobody fills the devops step: delivery cannot start yet.
    const blocked = await generation.ideaState(companyId, projectId);
    expect(blocked).toMatchObject({ stage: "workflow_review", deliveryWorkflow: { missingRoles: ["devops"] } });
    expect(blocked.jobs.handover!.warnings).toEqual([expect.stringContaining("devops")]);
    await expect(generation.startDelivery(companyId, projectId, actor)).rejects.toMatchObject({ status: 422, details: { code: "missing_roles", roles: ["devops"] } });
    const firstWorkflowId = blocked.deliveryWorkflow!.workflowId;

    // A hired DevOps agent fills the step when delivery starts.
    const devops = await newAgent(companyId, "DevOps", "devops");
    expect((await generation.ideaState(companyId, projectId)).deliveryWorkflow).toMatchObject({ missingRoles: [] });
    const redraft2 = await generation.restartHandover(companyId, projectId, { feedback: "Same plan." });
    await finishTask(redraft2.jobs.handover!.issueId!, { "delivery-workflow": deliveryWorkflowDoc });
    const second = await generation.ideaState(companyId, projectId);
    expect(second.deliveryWorkflow).toMatchObject({ workflowId: firstWorkflowId, version: 2 });
    const running = await generation.startDelivery(companyId, projectId, actor);
    expect(running.stage).toBe("building");
    const [version] = await db.select().from(factoryWorkflowVersions)
      .where(and(eq(factoryWorkflowVersions.workflowId, firstWorkflowId), eq(factoryWorkflowVersions.version, 2)));
    expect(version!.definition.nodes.find((node) => node.id === "deploy")).toMatchObject({ config: { agentId: devops.id } });
  });

  it("keeps a legacy handover, where the manager runs delivery itself, working", async () => {
    const { companyId, projectId } = await newProject();
    const manager = await newAgent(companyId, "Workflow Automation Manager", "pm");
    const engineer = await newAgent(companyId, "Engineer", "engineer");
    const started = await generation.startIdea(companyId, projectId, actor, { idea });
    await finishTask(started.jobs.questions!.issueId!, { "factory-questions": "```json\n{\"questions\":[]}\n```" });
    const noQuestions = await generation.answerIdea(companyId, projectId, actor, { answers: {} });
    await finishTask(noQuestions.jobs.srd!.issueId!, { srd: srdDoc(["View invoices"]) });
    const submitted = await generation.submitDocument(companyId, projectId, "srd", actor);
    await approve(submitted.find((doc) => doc.kind === "srd")!.approvalId!);

    // The approval is recorded on read; with no workspace yet, nothing is handed over.
    expect((await generation.ideaState(companyId, projectId)).jobs.handover).toBeNull();
    // A handover from before delivery workflows: the manager's own delivery task.
    const [handoverTask] = await db.insert(issues).values({ companyId, projectId, title: "Deliver Invoice Portal", status: "in_progress", assigneeAgentId: manager.id }).returning();
    await db.insert(factoryGenerationJobs).values({ companyId, projectId, kind: "handover", status: "running", issueId: handoverTask!.id, agentId: manager.id });
    const building = await generation.ideaState(companyId, projectId);
    expect(building).toMatchObject({ stage: "building", deliveryWorkflow: null, jobs: { handover: { kind: "handover", status: "running" } } });

    // A workspace announced during delivery is posted to the manager's task.
    await addWorkspace(companyId, projectId);
    await generation.workspaceReady(companyId, projectId, actor);
    const [notice] = await db.select().from(issueComments).where(eq(issueComments.issueId, handoverTask!.id));
    expect(notice!.body).toContain("The project workspace is ready");
    expect(await db.select().from(factoryGenerationJobs).where(and(eq(factoryGenerationJobs.projectId, projectId), eq(factoryGenerationJobs.kind, "delivery_workflow")))).toHaveLength(0);

    // The release request and hires linked to the delivery task show on the page and the Command Center.
    const [release] = await db.insert(approvals).values({
      companyId, type: "request_board_approval", status: "pending", requestedByAgentId: manager.id,
      payload: { title: "Approve the production release of Invoice Portal", summary: "All REQs pass.", factoryProductionRelease: { projectId, version: "1.0.0" } },
    }).returning();
    await db.insert(issueApprovals).values({ companyId, issueId: handoverTask!.id, approvalId: release!.id, linkedByAgentId: manager.id });
    const [hire] = await db.insert(approvals).values({
      companyId, type: "hire_agent", status: "pending", requestedByAgentId: manager.id,
      payload: { name: "DevOps Engineer", role: "devops" },
    }).returning();
    await db.insert(issueApprovals).values({ companyId, issueId: handoverTask!.id, approvalId: hire!.id, linkedByAgentId: manager.id });
    const withApprovals = await generation.ideaState(companyId, projectId);
    expect(withApprovals.releaseApproval).toMatchObject({ id: release!.id, status: "pending", title: "Approve the production release of Invoice Portal" });
    expect(withApprovals.hireRequests).toEqual([expect.objectContaining({ id: hire!.id, status: "pending", name: "DevOps Engineer", role: "devops" })]);
    const projectsSvc = (await import("../services/factory-projects.js")).factoryProjectService(db);
    const overview = await projectsSvc.commandCenter(companyId);
    expect(overview.projects[0]!.idea).toMatchObject({ releasePending: true, handover: "running", hiresPending: 1, deliveryWorkflow: false, deliveryRun: null });
    expect(overview.pendingApprovals).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: release!.id, kind: "production_release" }),
      expect.objectContaining({ id: hire!.id, kind: "hire", title: "Hire DevOps Engineer" }),
    ]));

    // Delivery progress counts the manager's subtasks; a finished task delivers and starts the retrospective.
    await db.insert(issues).values([
      { companyId, projectId, title: "Build API", status: "done", parentId: handoverTask!.id, assigneeAgentId: engineer.id },
      { companyId, projectId, title: "Build UI", status: "in_progress", parentId: handoverTask!.id, assigneeAgentId: engineer.id },
    ]);
    expect((await generation.ideaState(companyId, projectId)).delivery).toMatchObject({ total: 2, tasks: { done: 1, in_progress: 1 } });
    await finishTask(handoverTask!.id, { "delivery-report": "Deployed." });
    const delivered = await generation.ideaState(companyId, projectId);
    expect(delivered).toMatchObject({ stage: "delivered", jobs: { retrospective: { status: "running", agentId: manager.id } } });

    // Moving to a delivery workflow: the manager plans only the remaining work.
    await db.insert(issues).values([
      { companyId, projectId, title: "Staging deploy", status: "blocked", parentId: handoverTask!.id },
      { companyId, projectId, title: "Old fix", status: "cancelled", parentId: handoverTask!.id },
    ]);
    const replanning = await generation.restartHandover(companyId, projectId);
    expect(replanning).toMatchObject({ stage: "workflow_drafting", jobs: { handover: { kind: "delivery_workflow", status: "running" } } });
    const [planTask] = await db.select().from(issues).where(eq(issues.id, replanning.jobs.handover!.issueId!));
    const plan = planTask!.description!;
    expect(plan).toContain("Plan only the remaining work");
    expect(plan.indexOf("Build API")).toBeGreaterThan(plan.indexOf("Done: the code exists"));
    expect(plan.indexOf("Build UI")).toBeGreaterThan(plan.indexOf("In progress:"));
    expect(plan.indexOf("Staging deploy")).toBeGreaterThan(plan.indexOf("Not started or blocked"));
    expect(plan).not.toContain("Old fix");
  });
});
