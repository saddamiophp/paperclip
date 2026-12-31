import { and, eq, inArray, isNotNull, notInArray, or } from "drizzle-orm";
import {
  agents,
  approvals,
  factoryProjectDocuments,
  factoryProjectSpecs,
  factoryTestCases,
  factoryTestPlans,
  factoryDecisionLogs,
  factoryDecisions,
  factorySecurityFindings,
  factoryDesignArtifacts,
  factoryDesignArtifactVersions,
  factoryDesignBriefs,
  factoryWorkflowExecutions,
  factoryWorkflowNodeExecutions,
  issues,
  type Db,
} from "@paperclipai/db";
import {
  FACTORY_DECISIONS_DOCUMENT_KEY,
  FACTORY_OPEN_SECURITY_FINDINGS_DOCUMENT_KEY,
  FACTORY_DESIGN_BRIEF_DOCUMENT_KEY,
  formatFactoryApprovedDesignArtifacts,
  FACTORY_SECURITY_RESOLVED_STATUSES,
  formatFactoryOpenSecurityFindings,
  formatFactoryDecisions,
  assertFactoryWorkflowExecutionTransition,
  assertFactoryWorkflowNodeExecutionTransition,
  isTerminalFactoryWorkflowExecutionStatus,
  type FactoryWorkflowDefinition,
  type FactoryWorkflowExecutionOutcome,
  type FactoryWorkflowExecutionStatus,
  type FactoryWorkflowNode,
  type FactoryWorkflowNodeExecutionStatus,
} from "@paperclipai/shared";
import { logger } from "../middleware/logger.js";
import { logActivity, publishActivity, type ActivityPublication } from "./activity-log.js";
import { writeApprovalChange } from "./approval-work-notifications.js";
import { queueIssueAssignmentWakeup, type IssueAssignmentWakeupDeps } from "./issue-assignment-wakeup.js";
import { issueService } from "./issues.js";
import { documentService } from "./documents.js";
import { formatRequirements, formatTestCases, handoffBrief, infrastructureOperationsInstructions } from "./factory-generation-prompts.js";
import {
  evaluateCondition,
  planReadiness,
  retryBackoffMs,
  type FactoryWorkflowRunContext,
  type PlannedNodeState,
} from "./factory-workflow-engine-plan.js";

/**
 * Factory workflow engine: advances a run through its graph by dispatching
 * work into existing Paperclip primitives. An agent_task node becomes a
 * Paperclip issue (done = success, cancelled = failed attempt), an approval
 * node becomes a board approval. The execution and node rows are the durable
 * source of truth; every advance re-reads them under a row lock, so wakes are
 * only hints and repeated or concurrent advances are safe.
 */

/** Approved project pack a project workflow run hands to each agent task. */
export interface FactoryWorkflowHandoff {
  projectId: string;
  projectName: string;
  baselineVersion: number;
  srdVersion: number;
  sldVersion: number;
  /** Approved test plan baseline, when the project has one. */
  testPlanVersion?: number;
  /** Approved decision log version, when the project has one. */
  decisionsVersion?: number;
  /** Approved design brief version, when the project has one. */
  designVersion?: number;
}

/** The parent issue a Factory delivery run files its tasks under, when it has one. */
export function readFactoryWorkflowDeliveryIssueId(triggerPayload: unknown): string | null {
  const value = (triggerPayload as { deliveryIssueId?: unknown } | null)?.deliveryIssueId;
  return typeof value === "string" && value.length > 0 ? value : null;
}

export function readFactoryWorkflowHandoff(triggerPayload: unknown): FactoryWorkflowHandoff | null {
  const handoff = (triggerPayload as { handoff?: unknown } | null)?.handoff;
  if (!handoff || typeof handoff !== "object") return null;
  const value = handoff as Record<string, unknown>;
  return typeof value.projectId === "string" && typeof value.projectName === "string"
    ? {
      projectId: value.projectId,
      projectName: value.projectName,
      baselineVersion: Number(value.baselineVersion) || 0,
      srdVersion: Number(value.srdVersion) || 0,
      sldVersion: Number(value.sldVersion) || 0,
      testPlanVersion: Number(value.testPlanVersion) || 0,
      decisionsVersion: Number(value.decisionsVersion) || 0,
      designVersion: Number(value.designVersion) || 0,
    }
    : null;
}

interface DispatchedTask {
  id: string;
  assigneeAgentId: string | null;
  status: string;
  companyId: string;
  /** Issue documents to attach before the agent is woken. */
  attachments?: Array<{ key: string; title: string; body: string }>;
}

export interface FactoryWorkflowEngineDeps {
  /** Wakes the assigned agent for a dispatched issue. Absent: the agent's
   * normal assignment recovery picks the issue up. */
  wakeup?: IssueAssignmentWakeupDeps["wakeup"];
}

type NodeRow = typeof factoryWorkflowNodeExecutions.$inferSelect;
type ExecutionRow = typeof factoryWorkflowExecutions.$inferSelect;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

const SYSTEM_ACTOR = { actorType: "system" as const, actorId: "factory-workflow-engine" };
// Bounds one advance. A 100-node graph settles far below this.
const MAX_PASSES = 400;

export interface FactoryWorkflowOpenWaits {
  /** Executions with work to do right now. */
  actionableExecutionIds: string[];
  /** Issues and approvals a run is waiting on; their activity wakes the engine. */
  watchedEntityIds: Set<string>;
  /** Earliest future retry, in epoch ms. */
  nextAttemptAt: number | null;
}

function nodeTitle(node: FactoryWorkflowNode): string {
  if (node.type === "agent_task" || node.type === "approval") {
    const firstLine = node.config.instructions.split("\n").map((line) => line.trim()).find(Boolean) ?? node.id;
    return firstLine.length > 120 ? `${firstLine.slice(0, 117)}...` : firstLine;
  }
  return node.id;
}

export function factoryWorkflowEngine(db: Db, deps: FactoryWorkflowEngineDeps = {}) {
  const issuesSvc = issueService(db);

  /** One pass over the persisted state of every active run. */
  async function readOpenWaits(now = new Date()): Promise<FactoryWorkflowOpenWaits> {
    const queued = await db.select({ id: factoryWorkflowExecutions.id }).from(factoryWorkflowExecutions)
      .where(eq(factoryWorkflowExecutions.status, "queued"));
    const open = await db.select({
      executionId: factoryWorkflowNodeExecutions.executionId,
      status: factoryWorkflowNodeExecutions.status,
      issueId: factoryWorkflowNodeExecutions.issueId,
      approvalId: factoryWorkflowNodeExecutions.approvalId,
      nextAttemptAt: factoryWorkflowNodeExecutions.nextAttemptAt,
      issueStatus: issues.status,
      approvalStatus: approvals.status,
    })
      .from(factoryWorkflowNodeExecutions)
      .innerJoin(factoryWorkflowExecutions, and(
        eq(factoryWorkflowExecutions.companyId, factoryWorkflowNodeExecutions.companyId),
        eq(factoryWorkflowExecutions.id, factoryWorkflowNodeExecutions.executionId),
      ))
      .leftJoin(issues, and(
        eq(issues.companyId, factoryWorkflowNodeExecutions.companyId),
        eq(issues.id, factoryWorkflowNodeExecutions.issueId),
      ))
      .leftJoin(approvals, and(
        eq(approvals.companyId, factoryWorkflowNodeExecutions.companyId),
        eq(approvals.id, factoryWorkflowNodeExecutions.approvalId),
      ))
      .where(and(
        inArray(factoryWorkflowExecutions.status, ["running", "waiting_approval"]),
        or(
          eq(factoryWorkflowNodeExecutions.status, "ready"),
          and(eq(factoryWorkflowNodeExecutions.status, "running"), isNotNull(factoryWorkflowNodeExecutions.issueId)),
          eq(factoryWorkflowNodeExecutions.status, "waiting_approval"),
        ),
      ));

    const actionable = new Set(queued.map((row) => row.id));
    const watched = new Set<string>();
    let nextAttemptAt: number | null = null;
    for (const row of open) {
      if (row.status === "ready") {
        const due = row.nextAttemptAt?.getTime() ?? 0;
        if (due <= now.getTime()) actionable.add(row.executionId);
        else nextAttemptAt = nextAttemptAt === null ? due : Math.min(nextAttemptAt, due);
      } else if (row.status === "running" && row.issueId) {
        watched.add(row.issueId);
        if (row.issueStatus === null || row.issueStatus === "done" || row.issueStatus === "cancelled") {
          actionable.add(row.executionId);
        }
      } else if (row.status === "waiting_approval" && row.approvalId) {
        watched.add(row.approvalId);
        if (row.approvalStatus === null || ["approved", "rejected", "cancelled"].includes(row.approvalStatus)) {
          actionable.add(row.executionId);
        }
      }
    }
    return { actionableExecutionIds: [...actionable], watchedEntityIds: watched, nextAttemptAt };
  }

  async function advance(executionId: string): Promise<void> {
    const publications: ActivityPublication[] = [];
    const wakeups: DispatchedTask[] = [];
    await db.transaction(async (tx) => {
      const [execution] = await tx.select().from(factoryWorkflowExecutions)
        .where(eq(factoryWorkflowExecutions.id, executionId))
        .for("update");
      if (!execution || isTerminalFactoryWorkflowExecutionStatus(execution.status)) return;
      const nodeRows = await tx.select().from(factoryWorkflowNodeExecutions).where(and(
        eq(factoryWorkflowNodeExecutions.companyId, execution.companyId),
        eq(factoryWorkflowNodeExecutions.executionId, execution.id),
      ));
      await new RunAdvance(tx, execution, nodeRows, publications, wakeups).run();
    });
    for (const publication of publications) publishActivity(publication);
    // Attach the approved project pack before the agent can start.
    for (const task of wakeups) {
      for (const attachment of task.attachments ?? []) {
        try {
          await documentService(db).upsertIssueDocument({
            issueId: task.id, key: attachment.key, title: attachment.title, format: "markdown", body: attachment.body,
            changeSummary: "Approved project document attached by the Factory workflow",
          }, { initialTaskCreation: true });
        } catch (error) {
          logger.warn({ err: error, issueId: task.id, key: attachment.key }, "factory workflow could not attach a project document");
        }
      }
    }
    const wakeup = deps.wakeup;
    if (!wakeup) return;
    for (const issue of wakeups) {
      void queueIssueAssignmentWakeup({
        heartbeat: { wakeup },
        issue,
        reason: "issue_assigned",
        mutation: "create",
        contextSource: "factory_workflow.dispatch",
        requestedByActorType: "system",
        requestedByActorId: SYSTEM_ACTOR.actorId,
      });
    }
  }

  /** The state of one run, advanced to a fixed point inside its transaction. */
  class RunAdvance {
    private readonly definition: FactoryWorkflowDefinition;
    private readonly nodeById: Map<string, FactoryWorkflowNode>;
    private readonly rows: Map<string, NodeRow>;
    private readonly dirtyNodes = new Set<string>();
    private status: FactoryWorkflowExecutionStatus;
    private outcome: FactoryWorkflowExecutionOutcome | null;
    private error: string | null;
    private currentNodeId: string | null;
    private readonly now = new Date();

    constructor(
      private readonly tx: Tx,
      private readonly execution: ExecutionRow,
      nodeRows: NodeRow[],
      private readonly publications: ActivityPublication[],
      private readonly wakeups: DispatchedTask[],
    ) {
      this.definition = execution.definition;
      this.nodeById = new Map(this.definition.nodes.map((node) => [node.id, node]));
      this.rows = new Map(nodeRows.map((row) => [row.nodeId, row]));
      this.status = execution.status;
      this.outcome = execution.outcome ?? null;
      this.error = execution.error;
      this.currentNodeId = execution.currentNodeId;
    }

    private get finished() {
      return isTerminalFactoryWorkflowExecutionStatus(this.status);
    }

    private setNode(nodeId: string, to: FactoryWorkflowNodeExecutionStatus, patch: Partial<NodeRow> = {}) {
      const row = this.rows.get(nodeId);
      if (!row) return;
      if (row.status !== to) assertFactoryWorkflowNodeExecutionTransition(row.status, to);
      this.rows.set(nodeId, { ...row, ...patch, status: to, updatedAt: this.now });
      this.dirtyNodes.add(nodeId);
    }

    private setStatus(to: FactoryWorkflowExecutionStatus) {
      if (this.status === to) return;
      assertFactoryWorkflowExecutionTransition(this.status, to);
      this.status = to;
    }

    private finish(outcome: FactoryWorkflowExecutionOutcome, error: string | null) {
      if (this.finished) return;
      if (this.status === "queued") this.setStatus("running");
      this.setStatus(outcome === "failed" ? "failed" : "completed");
      this.outcome = outcome;
      this.error = error;
      // Work still in flight on other branches no longer affects this run.
      for (const row of this.rows.values()) {
        if (["pending", "ready", "running", "waiting_approval"].includes(row.status)) {
          this.setNode(row.nodeId, "skipped", { finishedAt: this.now });
        }
      }
    }

    private context(): FactoryWorkflowRunContext {
      const nodes: FactoryWorkflowRunContext["nodes"] = {};
      for (const row of this.rows.values()) nodes[row.nodeId] = row.output ?? null;
      return { trigger: this.execution.triggerPayload ?? {}, nodes };
    }

    async run() {
      if (this.status === "queued") this.setStatus("running");
      for (let pass = 0; pass < MAX_PASSES && !this.finished; pass += 1) {
        const resolved = await this.resolveWaits();
        const dispatched = this.finished ? false : await this.dispatchReady();
        const propagated = this.finished ? false : this.propagate();
        if (!resolved && !dispatched && !propagated) break;
      }
      if (!this.finished) this.settleStatus();
      await this.persist();
    }

    /** Applies finished issues and decided approvals to their nodes. */
    private async resolveWaits(): Promise<boolean> {
      let changed = false;
      const issueRows = [...this.rows.values()].filter((row) => row.status === "running" && row.issueId);
      if (issueRows.length > 0) {
        const found = await this.tx.select({ id: issues.id, status: issues.status }).from(issues).where(and(
          eq(issues.companyId, this.execution.companyId),
          inArray(issues.id, issueRows.map((row) => row.issueId!)),
        ));
        const statusById = new Map(found.map((issue) => [issue.id, issue.status]));
        for (const row of issueRows) {
          const issueStatus = statusById.get(row.issueId!) ?? null;
          if (issueStatus === "done") {
            this.setNode(row.nodeId, "succeeded", {
              output: { issueId: row.issueId, issueStatus, attempt: row.attempt },
              finishedAt: this.now,
            });
            changed = true;
          } else if (issueStatus === "cancelled" || issueStatus === null) {
            this.failAttempt(row, issueStatus === null ? "Dispatched issue no longer exists" : "Dispatched issue was cancelled");
            changed = true;
          }
        }
      }

      const approvalRows = [...this.rows.values()].filter((row) => row.status === "waiting_approval" && row.approvalId);
      if (approvalRows.length > 0) {
        const found = await this.tx.select({ id: approvals.id, status: approvals.status, decisionNote: approvals.decisionNote })
          .from(approvals).where(and(
            eq(approvals.companyId, this.execution.companyId),
            inArray(approvals.id, approvalRows.map((row) => row.approvalId!)),
          ));
        const byId = new Map(found.map((approval) => [approval.id, approval]));
        for (const row of approvalRows) {
          const approval = byId.get(row.approvalId!);
          const decision = { approvalId: row.approvalId, decision: approval?.status ?? null, note: approval?.decisionNote ?? null };
          if (approval?.status === "approved") {
            this.setNode(row.nodeId, "succeeded", { output: decision, finishedAt: this.now });
            changed = true;
          } else if (approval?.status === "rejected") {
            this.setNode(row.nodeId, "failed", { output: decision, finishedAt: this.now, error: "Approval rejected" });
            this.currentNodeId = row.nodeId;
            this.finish("rejected", null);
            return true;
          } else if (!approval || approval.status === "cancelled") {
            this.setNode(row.nodeId, "failed", { output: decision, finishedAt: this.now, error: "Approval was cancelled" });
            this.currentNodeId = row.nodeId;
            this.finish("failed", `Approval for node ${row.nodeId} was cancelled`);
            return true;
          }
        }
      }
      return changed;
    }

    private failAttempt(row: NodeRow, reason: string) {
      const node = this.nodeById.get(row.nodeId);
      const retry = node?.type === "agent_task" ? node.config.retry : { maxAttempts: 1, initialBackoffMs: 0 };
      if (row.attempt < retry.maxAttempts) {
        const nextAttemptAt = new Date(this.now.getTime() + retryBackoffMs(retry.initialBackoffMs, row.attempt));
        this.setNode(row.nodeId, "ready", { error: reason, nextAttemptAt });
        return;
      }
      this.setNode(row.nodeId, "failed", { error: reason, finishedAt: this.now });
      this.currentNodeId = row.nodeId;
      this.finish("failed", `Node ${row.nodeId} failed after ${row.attempt} attempt(s): ${reason}`);
    }

    private async dispatchReady(): Promise<boolean> {
      let changed = false;
      for (const node of this.definition.nodes) {
        if (this.finished) break;
        const row = this.rows.get(node.id);
        if (row?.status !== "ready") continue;
        if (row.nextAttemptAt && row.nextAttemptAt.getTime() > this.now.getTime()) continue;
        this.currentNodeId = node.id;
        changed = true;
        switch (node.type) {
          case "agent_task":
            await this.dispatchAgentTask(node, row);
            break;
          case "approval":
            await this.dispatchApproval(node, row);
            break;
          case "condition": {
            const result = evaluateCondition(node.config, this.context());
            this.setNode(node.id, "running", { startedAt: this.now, attempt: row.attempt + 1 });
            this.setNode(node.id, "succeeded", { output: { result, field: node.config.field }, finishedAt: this.now });
            break;
          }
          case "end":
            this.setNode(node.id, "running", { startedAt: this.now, attempt: row.attempt + 1 });
            this.setNode(node.id, "succeeded", { output: { outcome: node.config.outcome }, finishedAt: this.now });
            this.finish(node.config.outcome, node.config.outcome === "failed" ? `Reached end node ${node.id}` : null);
            break;
          default:
            // parallel and join only route; trigger is settled at start.
            this.setNode(node.id, "running", { startedAt: this.now, attempt: row.attempt + 1 });
            this.setNode(node.id, "succeeded", { output: {}, finishedAt: this.now });
        }
      }
      return changed;
    }

    private async dispatchAgentTask(node: Extract<FactoryWorkflowNode, { type: "agent_task" }>, row: NodeRow) {
      const { companyId } = this.execution;
      let assigneeAgentId: string | null = null;
      if (node.config.agentId) {
        const [agent] = await this.tx.select({ id: agents.id }).from(agents)
          .where(and(eq(agents.companyId, companyId), eq(agents.id, node.config.agentId)));
        assigneeAgentId = agent?.id ?? null;
      }
      const attempt = row.attempt + 1;
      const handoff = readFactoryWorkflowHandoff(this.execution.triggerPayload);
      const attachments = handoff ? await this.handoffAttachments(handoff) : [];
      // A Factory delivery run groups its tasks under one delivery issue.
      const deliveryIssueId = readFactoryWorkflowDeliveryIssueId(this.execution.triggerPayload);
      const description = [
        node.config.instructions,
        ...(handoff ? ["", handoffBrief(handoff)] : []),
        ...(node.config.role === "devops" ? ["", infrastructureOperationsInstructions()] : []),
        "",
        "---",
        `Factory workflow: ${this.definition.name} (v${this.execution.workflowVersion})`,
        `Step: ${node.id} · role: ${node.config.role} · attempt ${attempt} of ${node.config.retry.maxAttempts}`,
        "Mark this issue done to continue the workflow, or cancel it to fail this attempt.",
      ].join("\n");
      const issue = await issuesSvc.create(companyId, {
        title: nodeTitle(node),
        description,
        status: "todo",
        priority: "medium",
        assigneeAgentId,
        ...(handoff ? { projectId: handoff.projectId } : {}),
        ...(deliveryIssueId ? { parentId: deliveryIssueId } : {}),
        createdByUserId: this.execution.createdByUserId,
      }, this.tx);
      this.setNode(node.id, "running", {
        issueId: issue.id,
        attempt,
        nextAttemptAt: null,
        error: null,
        startedAt: row.startedAt ?? this.now,
        output: { issueId: issue.id, attempt },
      });
      await logActivity(this.tx as unknown as Db, {
        companyId,
        ...SYSTEM_ACTOR,
        action: "factory_workflow.task_dispatched",
        entityType: "issue",
        entityId: issue.id,
        details: { executionId: this.execution.id, workflowId: this.execution.workflowId, nodeId: node.id, attempt, assigneeAgentId },
      }, this.publications);
      this.wakeups.push({ id: issue.id, assigneeAgentId: issue.assigneeAgentId ?? null, status: issue.status, companyId, attachments });
    }

    /** The project's approved SRD, SLD and requirements baseline, as issue documents. */
    private async handoffAttachments(handoff: FactoryWorkflowHandoff) {
      const { companyId } = this.execution;
      const docs = await this.tx.select({ kind: factoryProjectDocuments.kind, approvedBody: factoryProjectDocuments.approvedBody, approvedVersion: factoryProjectDocuments.approvedVersion })
        .from(factoryProjectDocuments)
        .where(and(eq(factoryProjectDocuments.companyId, companyId), eq(factoryProjectDocuments.projectId, handoff.projectId)));
      const [spec] = await this.tx.select({ approvedBaseline: factoryProjectSpecs.approvedBaseline, baselineVersion: factoryProjectSpecs.baselineVersion })
        .from(factoryProjectSpecs)
        .where(and(eq(factoryProjectSpecs.companyId, companyId), eq(factoryProjectSpecs.projectId, handoff.projectId)));
      const attachments: Array<{ key: string; title: string; body: string }> = [];
      for (const doc of docs) {
        if (!doc.approvedBody) continue;
        attachments.push({ key: doc.kind, title: `${doc.kind.toUpperCase()} (approved v${doc.approvedVersion})`, body: doc.approvedBody });
      }
      if (spec?.approvedBaseline) {
        attachments.push({ key: "requirements", title: `Requirements baseline v${spec.baselineVersion}`, body: formatRequirements(spec.approvedBaseline) });
      }
      const [plan] = await this.tx.select({ baselineVersion: factoryTestPlans.baselineVersion }).from(factoryTestPlans)
        .where(and(eq(factoryTestPlans.companyId, companyId), eq(factoryTestPlans.projectId, handoff.projectId)));
      if (plan && plan.baselineVersion > 0) {
        // Only approved cases: a case edited since approval waits for the next approval.
        const cases = await this.tx.select().from(factoryTestCases).where(and(
          eq(factoryTestCases.companyId, companyId),
          eq(factoryTestCases.projectId, handoff.projectId),
          eq(factoryTestCases.status, "approved"),
        )).orderBy(factoryTestCases.number);
        if (cases.length > 0) {
          attachments.push({ key: "test-plan", title: `Test plan v${plan.baselineVersion}`, body: formatTestCases(cases) });
        }
      }
      const [decisionLog] = await this.tx.select({ baselineVersion: factoryDecisionLogs.baselineVersion }).from(factoryDecisionLogs)
        .where(and(eq(factoryDecisionLogs.companyId, companyId), eq(factoryDecisionLogs.projectId, handoff.projectId)));
      if (decisionLog && decisionLog.baselineVersion > 0) {
        // Approved decisions are immutable; superseded ones are no longer in force.
        const inForce = await this.tx.select().from(factoryDecisions).where(and(
          eq(factoryDecisions.companyId, companyId),
          eq(factoryDecisions.projectId, handoff.projectId),
          eq(factoryDecisions.status, "approved"),
        )).orderBy(factoryDecisions.number);
        if (inForce.length > 0) {
          attachments.push({
            key: FACTORY_DECISIONS_DOCUMENT_KEY,
            title: `Architecture decisions v${decisionLog.baselineVersion}`,
            body: formatFactoryDecisions(inForce),
          });
        }
      }
      const [design] = await this.tx.select().from(factoryDesignBriefs)
        .where(and(eq(factoryDesignBriefs.companyId, companyId), eq(factoryDesignBriefs.projectId, handoff.projectId)));
      if (design?.approvedBody) {
        // Approved text and approved artifact versions only: drafts and newer versions wait for the next approval.
        attachments.push({ key: FACTORY_DESIGN_BRIEF_DOCUMENT_KEY, title: `Design brief (approved v${design.approvedVersion})`, body: design.approvedBody });
        const artifacts = await this.tx.select().from(factoryDesignArtifacts).where(and(
          eq(factoryDesignArtifacts.companyId, companyId), eq(factoryDesignArtifacts.projectId, handoff.projectId),
        )).orderBy(factoryDesignArtifacts.number);
        const approvedArtifacts = artifacts.filter((artifact) => artifact.approvedVersion > 0);
        if (approvedArtifacts.length > 0) {
          const versions = await this.tx.select().from(factoryDesignArtifactVersions).where(and(
            eq(factoryDesignArtifactVersions.companyId, companyId),
            inArray(factoryDesignArtifactVersions.artifactId, approvedArtifacts.map((artifact) => artifact.id)),
          ));
          attachments.push({
            key: "approved-design-artifacts",
            title: `Approved design artifacts (${approvedArtifacts.length})`,
            body: formatFactoryApprovedDesignArtifacts(approvedArtifacts.map((artifact) => ({
              ...artifact, versions: versions.filter((version) => version.artifactId === artifact.id),
            }))),
          });
        }
      }
      const unresolved = await this.tx.select().from(factorySecurityFindings).where(and(
        eq(factorySecurityFindings.companyId, companyId),
        eq(factorySecurityFindings.projectId, handoff.projectId),
        notInArray(factorySecurityFindings.status, [...FACTORY_SECURITY_RESOLVED_STATUSES]),
      )).orderBy(factorySecurityFindings.number);
      if (unresolved.length > 0) {
        attachments.push({
          key: FACTORY_OPEN_SECURITY_FINDINGS_DOCUMENT_KEY,
          title: `Unresolved security findings (${unresolved.length})`,
          body: formatFactoryOpenSecurityFindings(unresolved),
        });
      }
      return attachments;
    }

    private async dispatchApproval(node: Extract<FactoryWorkflowNode, { type: "approval" }>, row: NodeRow) {
      const { companyId } = this.execution;
      const approval = await writeApprovalChange(this.tx as unknown as Db, companyId, (write) => write.insert(approvals).values({
        companyId,
        type: "request_board_approval",
        requestedByUserId: this.execution.createdByUserId,
        status: "pending",
        payload: {
          title: nodeTitle(node),
          summary: node.config.instructions,
          recommendedAction: `Approve to continue the "${this.definition.name}" workflow; reject to stop it.`,
          nextActionOnApproval: "The workflow continues to its next step.",
          factoryWorkflow: {
            workflowId: this.execution.workflowId,
            executionId: this.execution.id,
            nodeId: node.id,
            approverRole: node.config.approverRole,
          },
        },
      }).returning().then((rows) => rows[0]!));
      this.setNode(node.id, "running", { startedAt: this.now, attempt: row.attempt + 1 });
      this.setNode(node.id, "waiting_approval", { approvalId: approval.id, output: { approvalId: approval.id } });
      await logActivity(this.tx as unknown as Db, {
        companyId,
        ...SYSTEM_ACTOR,
        action: "approval.created",
        entityType: "approval",
        entityId: approval.id,
        details: { type: approval.type, executionId: this.execution.id, nodeId: node.id, approverRole: node.config.approverRole },
      }, this.publications);
    }

    private propagate(): boolean {
      const states = new Map<string, PlannedNodeState>(
        [...this.rows.values()].map((row) => [row.nodeId, { nodeId: row.nodeId, status: row.status, output: row.output ?? null }]),
      );
      const changes = planReadiness(this.definition, states);
      for (const change of changes) {
        this.setNode(change.nodeId, change.status, change.status === "skipped" ? { finishedAt: this.now } : {});
      }
      return changes.length > 0;
    }

    /** A live run is waiting on agents, approvals or a retry deadline. */
    private settleStatus() {
      const statuses = [...this.rows.values()].map((row) => row.status);
      if (statuses.some((status) => status === "running" || status === "ready")) {
        this.setStatus("running");
      } else if (statuses.includes("waiting_approval")) {
        this.setStatus("waiting_approval");
      } else {
        this.finish("failed", "Workflow cannot make progress: no reachable end node");
      }
    }

    private async persist() {
      for (const nodeId of this.dirtyNodes) {
        const row = this.rows.get(nodeId)!;
        await this.tx.update(factoryWorkflowNodeExecutions).set({
          status: row.status,
          attempt: row.attempt,
          output: row.output,
          issueId: row.issueId,
          approvalId: row.approvalId,
          nextAttemptAt: row.nextAttemptAt,
          startedAt: row.startedAt,
          finishedAt: row.finishedAt,
          error: row.error,
          updatedAt: this.now,
        }).where(and(
          eq(factoryWorkflowNodeExecutions.companyId, this.execution.companyId),
          eq(factoryWorkflowNodeExecutions.id, row.id),
        ));
      }
      const statusChanged = this.status !== this.execution.status;
      if (!statusChanged && this.dirtyNodes.size === 0) return;
      await this.tx.update(factoryWorkflowExecutions).set({
        status: this.status,
        outcome: this.outcome,
        error: this.error,
        currentNodeId: this.currentNodeId,
        startedAt: this.execution.startedAt ?? this.now,
        finishedAt: this.finished ? this.now : null,
        updatedAt: this.now,
      }).where(eq(factoryWorkflowExecutions.id, this.execution.id));
      if (statusChanged && this.finished) {
        await logActivity(this.tx as unknown as Db, {
          companyId: this.execution.companyId,
          ...SYSTEM_ACTOR,
          action: this.status === "failed" ? "factory_workflow.execution_failed" : "factory_workflow.execution_completed",
          entityType: "factory_workflow_execution",
          entityId: this.execution.id,
          details: { workflowId: this.execution.workflowId, outcome: this.outcome, error: this.error },
        }, this.publications);
      }
    }
  }

  /** Stops a live run. Open issues and approvals stay for people to close. */
  async function cancel(companyId: string, workflowId: string, executionId: string) {
    return db.transaction(async (tx) => {
      const [execution] = await tx.select().from(factoryWorkflowExecutions).where(and(
        eq(factoryWorkflowExecutions.companyId, companyId),
        eq(factoryWorkflowExecutions.workflowId, workflowId),
        eq(factoryWorkflowExecutions.id, executionId),
      )).for("update");
      if (!execution) return null;
      if (isTerminalFactoryWorkflowExecutionStatus(execution.status)) return { execution, changed: false };
      assertFactoryWorkflowExecutionTransition(execution.status, "cancelled");
      const now = new Date();
      await tx.update(factoryWorkflowNodeExecutions).set({ status: "skipped", finishedAt: now, updatedAt: now }).where(and(
        eq(factoryWorkflowNodeExecutions.companyId, companyId),
        eq(factoryWorkflowNodeExecutions.executionId, executionId),
        inArray(factoryWorkflowNodeExecutions.status, ["pending", "ready", "running", "waiting_approval"]),
      ));
      const [updated] = await tx.update(factoryWorkflowExecutions).set({
        status: "cancelled",
        finishedAt: now,
        updatedAt: now,
      }).where(eq(factoryWorkflowExecutions.id, executionId)).returning();
      return { execution: updated!, changed: true };
    });
  }

  async function advanceDue(now = new Date()) {
    const waits = await readOpenWaits(now);
    const failures: unknown[] = [];
    for (const executionId of waits.actionableExecutionIds) {
      try {
        await advance(executionId);
      } catch (error) {
        logger.warn({ err: error, executionId }, "Factory workflow execution advance failed");
        failures.push(error);
      }
    }
    if (failures.length > 0) throw failures[0];
    return readOpenWaits();
  }

  return { advance, advanceDue, readOpenWaits, cancel };
}
