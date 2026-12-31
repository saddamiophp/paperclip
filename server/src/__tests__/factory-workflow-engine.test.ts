import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  approvals,
  companies,
  createDb,
  factoryProjectDocuments,
  factoryProjectSpecs,
  factoryDecisionLogs,
  factoryDecisions,
  factorySecurityFindings,
  factoryTestCases,
  factoryTestPlans,
  factoryWorkflowNodeExecutions,
  issues,
  projects,
} from "@paperclipai/db";
import type { CreateFactoryWorkflowInput } from "@paperclipai/shared";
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
const position = { x: 0, y: 0 };

function deliveryWorkflow(maxAttempts = 1): CreateFactoryWorkflowInput {
  return {
    schemaVersion: 1,
    name: "Delivery",
    nodes: [
      { id: "start", type: "trigger", position, config: { triggerType: "manual" } },
      { id: "build", type: "agent_task", position, config: {
        role: "developer", instructions: "Build the feature", retry: { maxAttempts, initialBackoffMs: 0 } } },
      { id: "signoff", type: "approval", position, config: { approverRole: "engineering_lead", instructions: "Sign off the build" } },
      { id: "urgent", type: "condition", position, config: { field: "priority", operator: "equals", value: "high" } },
      { id: "shipped", type: "end", position, config: { outcome: "completed" } },
      { id: "parked", type: "end", position, config: { outcome: "rejected" } },
    ],
    edges: [
      { id: "e1", source: "start", target: "build" },
      { id: "e2", source: "build", target: "signoff" },
      { id: "e3", source: "signoff", target: "urgent" },
      { id: "e4", source: "urgent", target: "shipped", label: "yes" },
      { id: "e5", source: "urgent", target: "parked", label: "no" },
    ],
  };
}

describeEmbeddedPostgres("factory workflow engine", () => {
  let db!: Db;
  let tempDb: Awaited<ReturnType<typeof startEmbeddedPostgresTestDatabase>> | null = null;
  let modules!: {
    engine: typeof import("../services/factory-workflow-engine.js");
    workflows: typeof import("../services/factory-workflows.js");
    executions: typeof import("../services/factory-workflow-executions.js");
  };

  beforeAll(async () => {
    tempDb = await startEmbeddedPostgresTestDatabase("paperclip-factory-workflow-engine-");
    db = createDb(tempDb.connectionString);
    modules = {
      engine: await import("../services/factory-workflow-engine.js"),
      workflows: await import("../services/factory-workflows.js"),
      executions: await import("../services/factory-workflow-executions.js"),
    };
  }, 300_000);

  afterAll(async () => {
    await tempDb?.cleanup();
  });

  async function startRun(input: CreateFactoryWorkflowInput, triggerPayload: Record<string, unknown> = {}) {
    const [company] = await db.insert(companies).values({
      name: `Factory ${randomUUID()}`,
      issuePrefix: `FW${randomUUID().replace(/-/g, "").slice(0, 6).toUpperCase()}`,
    }).returning();
    const workflow = await modules.workflows.factoryWorkflowService(db).create(company!.id, "user-1", input);
    const executions = modules.executions.factoryWorkflowExecutionService(db);
    await executions.activate(company!.id, workflow.id);
    const started = await executions.startManual(company!.id, workflow.id, "user-1", triggerPayload);
    const engine = modules.engine.factoryWorkflowEngine(db);
    const read = () => executions.read(company!.id, workflow.id, started.id);
    const node = async (nodeId: string) => (await read()).nodes.find((row) => row.nodeId === nodeId)!;
    return { companyId: company!.id, workflowId: workflow.id, executionId: started.id, engine, read, node };
  }

  async function setIssueStatus(issueId: string, status: string) {
    await db.update(issues).set({ status }).where(eq(issues.id, issueId));
  }

  async function decide(approvalId: string, status: "approved" | "rejected") {
    await db.update(approvals).set({ status, decidedAt: new Date() }).where(eq(approvals.id, approvalId));
  }

  it("runs agent task, approval and condition through to the completed end", async () => {
    const run = await startRun(deliveryWorkflow(), { priority: "high" });
    let waits = await run.engine.advanceDue();

    const build = await run.node("build");
    expect(build.status).toBe("running");
    const [issue] = await db.select().from(issues).where(eq(issues.id, build.issueId!));
    expect(issue).toMatchObject({ companyId: run.companyId, status: "todo", title: "Build the feature" });
    expect(build.work).toEqual({
      issue: { id: build.issueId, identifier: issue!.identifier, title: "Build the feature", status: "todo" },
      agent: null,
      run: null,
    });
    expect((await run.read()).status).toBe("running");
    expect(waits.watchedEntityIds.has(build.issueId!)).toBe(true);
    expect(waits.actionableExecutionIds).toEqual([]);

    await setIssueStatus(build.issueId!, "done");
    waits = await run.engine.advanceDue();
    const signoff = await run.node("signoff");
    expect(signoff.status).toBe("waiting_approval");
    const [approval] = await db.select().from(approvals).where(eq(approvals.id, signoff.approvalId!));
    expect(approval).toMatchObject({ type: "request_board_approval", status: "pending", companyId: run.companyId });
    expect((await run.read()).status).toBe("waiting_approval");
    expect(waits.watchedEntityIds.has(signoff.approvalId!)).toBe(true);

    await decide(signoff.approvalId!, "approved");
    waits = await run.engine.advanceDue();
    const finished = await run.read();
    expect(finished).toMatchObject({ status: "completed", outcome: "completed", currentNodeId: "shipped" });
    expect(Object.fromEntries(finished.nodes.map((row) => [row.nodeId, row.status]))).toEqual({
      start: "succeeded", build: "succeeded", signoff: "succeeded", urgent: "succeeded", shipped: "succeeded", parked: "skipped",
    });
    expect(waits.watchedEntityIds.size).toBe(0);
  });

  it("routes the condition's no branch to its end outcome", async () => {
    const run = await startRun(deliveryWorkflow(), { priority: "low" });
    await run.engine.advanceDue();
    await setIssueStatus((await run.node("build")).issueId!, "done");
    await run.engine.advanceDue();
    await decide((await run.node("signoff")).approvalId!, "approved");
    await run.engine.advanceDue();
    expect(await run.read()).toMatchObject({ status: "completed", outcome: "rejected", currentNodeId: "parked" });
  });

  it("stops the run with a rejected outcome when the approval is rejected", async () => {
    const run = await startRun(deliveryWorkflow(), { priority: "high" });
    await run.engine.advanceDue();
    await setIssueStatus((await run.node("build")).issueId!, "done");
    await run.engine.advanceDue();
    await decide((await run.node("signoff")).approvalId!, "rejected");
    await run.engine.advanceDue();
    const finished = await run.read();
    expect(finished).toMatchObject({ status: "completed", outcome: "rejected", currentNodeId: "signoff" });
    expect((await run.node("signoff")).status).toBe("failed");
    expect((await run.node("urgent")).status).toBe("skipped");
  });

  it("retries a cancelled task with a new issue, then fails the run when attempts run out", async () => {
    const run = await startRun(deliveryWorkflow(2));
    await run.engine.advanceDue();
    const first = await run.node("build");
    expect(first.attempt).toBe(1);

    await setIssueStatus(first.issueId!, "cancelled");
    await run.engine.advanceDue();
    const second = await run.node("build");
    expect(second).toMatchObject({ status: "running", attempt: 2 });
    expect(second.issueId).not.toBe(first.issueId);

    await setIssueStatus(second.issueId!, "cancelled");
    await run.engine.advanceDue();
    const finished = await run.read();
    expect(finished).toMatchObject({ status: "failed", outcome: "failed" });
    expect(finished.error).toContain("failed after 2 attempt(s)");
    expect((await run.node("signoff")).status).toBe("skipped");
  });

  it("holds a retry until its backoff deadline and reports that deadline", async () => {
    const input = deliveryWorkflow(2);
    input.nodes = input.nodes.map((node) => node.type === "agent_task"
      ? { ...node, config: { ...node.config, retry: { maxAttempts: 2, initialBackoffMs: 60_000 } } }
      : node);
    const run = await startRun(input);
    await run.engine.advanceDue();
    await setIssueStatus((await run.node("build")).issueId!, "cancelled");
    const waits = await run.engine.advanceDue();
    const waiting = await run.node("build");
    expect(waiting).toMatchObject({ status: "ready", attempt: 1 });
    expect(waits.nextAttemptAt).toBe(waiting.nextAttemptAt!.getTime());
    expect(waits.actionableExecutionIds).not.toContain(run.executionId);

    await db.update(factoryWorkflowNodeExecutions).set({ nextAttemptAt: new Date(Date.now() - 1) })
      .where(and(eq(factoryWorkflowNodeExecutions.executionId, run.executionId), eq(factoryWorkflowNodeExecutions.nodeId, "build")));
    await run.engine.advanceDue();
    expect(await run.node("build")).toMatchObject({ status: "running", attempt: 2 });
  });

  it("dispatches parallel branches together and joins them", async () => {
    const run = await startRun({
      schemaVersion: 1,
      name: "Parallel",
      nodes: [
        { id: "start", type: "trigger", position, config: { triggerType: "manual" } },
        { id: "split", type: "parallel", position, config: {} },
        { id: "qa", type: "agent_task", position, config: { role: "qa", instructions: "Test it", retry: { maxAttempts: 1, initialBackoffMs: 0 } } },
        { id: "sec", type: "agent_task", position, config: { role: "security_reviewer", instructions: "Review it", retry: { maxAttempts: 1, initialBackoffMs: 0 } } },
        { id: "join", type: "join", position, config: { joinPolicy: "all" } },
        { id: "done", type: "end", position, config: { outcome: "completed" } },
      ],
      edges: [
        { id: "e1", source: "start", target: "split" },
        { id: "e2", source: "split", target: "qa" },
        { id: "e3", source: "split", target: "sec" },
        { id: "e4", source: "qa", target: "join" },
        { id: "e5", source: "sec", target: "join" },
        { id: "e6", source: "join", target: "done" },
      ],
    });
    await run.engine.advanceDue();
    const [qa, sec] = [await run.node("qa"), await run.node("sec")];
    expect([qa.status, sec.status]).toEqual(["running", "running"]);

    await setIssueStatus(qa.issueId!, "done");
    await run.engine.advanceDue();
    expect((await run.node("join")).status).toBe("pending");

    await setIssueStatus(sec.issueId!, "done");
    await run.engine.advanceDue();
    expect(await run.read()).toMatchObject({ status: "completed", outcome: "completed" });
  });

  it("cancels a live run and ignores later activity on its issue", async () => {
    const run = await startRun(deliveryWorkflow());
    await run.engine.advanceDue();
    const result = await run.engine.cancel(run.companyId, run.workflowId, run.executionId);
    expect(result?.changed).toBe(true);
    expect((await run.read()).status).toBe("cancelled");
    expect((await run.node("build")).status).toBe("skipped");

    await setIssueStatus((await run.node("build")).issueId!, "done");
    const waits = await run.engine.advanceDue();
    expect(waits.actionableExecutionIds).not.toContain(run.executionId);
    expect((await run.read()).status).toBe("cancelled");
    expect((await run.engine.cancel(run.companyId, run.workflowId, run.executionId))?.changed).toBe(false);
  });

  it("is scoped to the company that owns the run", async () => {
    const run = await startRun(deliveryWorkflow());
    expect(await run.engine.cancel(randomUUID(), run.workflowId, run.executionId)).toBeNull();
  });

  it("files a project run's tasks in the project with the approved SRD, SLD, requirements, decisions and test plan attached", async () => {
    const [company] = await db.insert(companies).values({
      name: `Factory ${randomUUID()}`,
      issuePrefix: `FH${randomUUID().replace(/-/g, "").slice(0, 6).toUpperCase()}`,
    }).returning();
    const companyId = company!.id;
    const [project] = await db.insert(projects).values({ companyId, name: "Invoice Portal" }).returning();
    const projectId = project!.id;
    await db.insert(factoryProjectSpecs).values({
      companyId, projectId, status: "approved", baselineVersion: 2,
      approvedBaseline: [{ key: "REQ-001", title: "Create invoices", description: "", kind: "functional", priority: "must", acceptanceCriteria: ["Numbered"] }],
    });
    await db.insert(factoryProjectDocuments).values([
      // The SRD was edited after approval: agents get the approved text, not the draft.
      { companyId, projectId, kind: "srd", body: "draft SRD", status: "draft", version: 2, approvedVersion: 1, approvedBody: "approved SRD" },
      { companyId, projectId, kind: "sld", body: "approved SLD", status: "approved", version: 1, approvedVersion: 1, approvedBody: "approved SLD" },
    ]);
    await db.insert(factoryTestPlans).values({ companyId, projectId, status: "draft", baselineVersion: 1, nextTestCaseNumber: 3 });
    await db.insert(factoryTestCases).values([
      { companyId, projectId, number: 1, key: "TC-001", title: "Invoice gets a number", type: "integration", requirementKeys: ["REQ-001"], steps: ["Create an invoice"], expectedResult: "It has a number", status: "approved" },
      // Added after the approval: not part of the baseline agents receive.
      { companyId, projectId, number: 2, key: "TC-002", title: "Unapproved case", type: "e2e", requirementKeys: ["REQ-001"], status: "draft" },
    ]);
    await db.insert(factoryDecisionLogs).values({ companyId, projectId, status: "draft", baselineVersion: 2, nextDecisionNumber: 4 });
    await db.insert(factoryDecisions).values([
      { companyId, projectId, number: 1, key: "ADR-001", title: "Use MySQL", decision: "MySQL 8", status: "superseded", supersededByKey: "ADR-002" },
      { companyId, projectId, number: 2, key: "ADR-002", title: "Use PostgreSQL", decision: "PostgreSQL 16", supersedesKey: "ADR-001", status: "approved" },
      { companyId, projectId, number: 3, key: "ADR-003", title: "Unapproved idea", decision: "GraphQL", status: "draft" },
    ]);
    await db.insert(factorySecurityFindings).values([
      { companyId, projectId, number: 1, key: "SEC-001", title: "Tenant data leak", severity: "critical", category: "access_control", fingerprint: "a", status: "open" },
      { companyId, projectId, number: 2, key: "SEC-002", title: "Old fix", severity: "low", category: "other", fingerprint: "b", status: "verified" },
    ]);
    const workflows = modules.workflows.factoryWorkflowService(db);
    const workflow = await workflows.create(companyId, "user-1", deliveryWorkflow(), projectId);
    expect(workflow.projectId).toBe(projectId);
    expect((await workflows.list(companyId)).map((row) => row.id)).not.toContain(workflow.id);
    expect((await workflows.list(companyId, projectId)).map((row) => row.id)).toEqual([workflow.id]);

    const executions = modules.executions.factoryWorkflowExecutionService(db);
    await executions.activate(companyId, workflow.id);
    const handoff = { projectId, projectName: "Invoice Portal", baselineVersion: 2, srdVersion: 1, sldVersion: 1, testPlanVersion: 1, decisionsVersion: 2 };
    const started = await executions.startManual(companyId, workflow.id, "user-1", { handoff });
    await modules.engine.factoryWorkflowEngine(db).advanceDue();

    const build = (await executions.read(companyId, workflow.id, started.id)).nodes.find((row) => row.nodeId === "build")!;
    const [task] = await db.select().from(issues).where(eq(issues.id, build.issueId!));
    expect(task).toMatchObject({ projectId, status: "todo" });
    expect(task!.description).toContain("Approved project documents");
    const { documentService } = await import("../services/documents.js");
    const docs = documentService(db);
    expect((await docs.getIssueDocumentByKey(task!.id, "srd"))?.body).toBe("approved SRD");
    expect((await docs.getIssueDocumentByKey(task!.id, "sld"))?.body).toBe("approved SLD");
    expect((await docs.getIssueDocumentByKey(task!.id, "requirements"))?.body).toContain("REQ-001");
    const testPlan = (await docs.getIssueDocumentByKey(task!.id, "test-plan"))?.body ?? "";
    expect(testPlan).toContain("TC-001");
    expect(testPlan).not.toContain("TC-002");
    expect(task!.description).toContain("test-results");
    expect(task!.description).toContain("architecture decisions in force");
    const adrs = (await docs.getIssueDocumentByKey(task!.id, "decisions"))?.body ?? "";
    expect(adrs).toContain("ADR-002: Use PostgreSQL");
    expect(adrs).not.toContain("Use MySQL");
    expect(adrs).not.toContain("ADR-003");
    const openFindings = (await docs.getIssueDocumentByKey(task!.id, "open-security-findings"))?.body ?? "";
    expect(openFindings).toContain("SEC-001 [critical] Tenant data leak");
    expect(openFindings).not.toContain("SEC-002");
    expect(task!.description).toContain("Reporting security findings");
  });

  it.each([["devops", true], ["developer", false]] as const)("gives a %s task infrastructure instructions: %s", async (role, expected) => {
    const [company] = await db.insert(companies).values({ name: `Ops ${role}`, issuePrefix: `O${randomUUID().slice(0, 6).toUpperCase()}` }).returning();
    const definition = deliveryWorkflow();
    const build = definition.nodes.find((node) => node.id === "build")!;
    if (build.type !== "agent_task") throw new Error("Expected the build step");
    build.config.role = role;
    const workflow = await modules.workflows.factoryWorkflowService(db).create(company!.id, "user-1", definition);
    const executions = modules.executions.factoryWorkflowExecutionService(db);
    await executions.activate(company!.id, workflow.id);
    const started = await executions.startManual(company!.id, workflow.id, "user-1", {});
    await modules.engine.factoryWorkflowEngine(db).advanceDue();
    const row = (await executions.read(company!.id, workflow.id, started.id)).nodes.find((node) => node.nodeId === "build")!;
    const [task] = await db.select().from(issues).where(eq(issues.id, row.issueId!));
    expect(task!.description!.includes("## Infrastructure operations")).toBe(expected);
  });
});
