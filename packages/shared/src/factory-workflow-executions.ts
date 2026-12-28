export const FACTORY_WORKFLOW_EXECUTION_STATUSES = [
  "queued",
  "running",
  "waiting_approval",
  "completed",
  "failed",
  "cancelled",
] as const;

export type FactoryWorkflowExecutionStatus =
  (typeof FACTORY_WORKFLOW_EXECUTION_STATUSES)[number];

/** How a finished run ended: the outcome of the end node it reached, or
 * `rejected` when an approval was rejected, or `failed` when a node failed. */
export const FACTORY_WORKFLOW_EXECUTION_OUTCOMES = ["completed", "rejected", "failed"] as const;

export type FactoryWorkflowExecutionOutcome =
  (typeof FACTORY_WORKFLOW_EXECUTION_OUTCOMES)[number];

export const FACTORY_WORKFLOW_NODE_EXECUTION_STATUSES = [
  "pending",
  "ready",
  "running",
  "waiting_approval",
  "succeeded",
  "failed",
  "skipped",
] as const;

export type FactoryWorkflowNodeExecutionStatus =
  (typeof FACTORY_WORKFLOW_NODE_EXECUTION_STATUSES)[number];

const executionTransitions: Record<FactoryWorkflowExecutionStatus, readonly FactoryWorkflowExecutionStatus[]> = {
  queued: ["running", "cancelled", "failed"],
  running: ["waiting_approval", "completed", "failed", "cancelled"],
  waiting_approval: ["running", "completed", "failed", "cancelled"],
  completed: [],
  failed: [],
  cancelled: [],
};

const nodeExecutionTransitions: Record<FactoryWorkflowNodeExecutionStatus, readonly FactoryWorkflowNodeExecutionStatus[]> = {
  pending: ["ready", "skipped", "failed"],
  ready: ["running", "skipped", "failed"],
  // skipped: the run was cancelled or ended on another branch mid-task.
  running: ["waiting_approval", "succeeded", "failed", "ready", "skipped"],
  waiting_approval: ["running", "succeeded", "failed", "skipped"],
  succeeded: [],
  failed: ["ready"],
  skipped: [],
};

export function isTerminalFactoryWorkflowExecutionStatus(status: FactoryWorkflowExecutionStatus): boolean {
  return executionTransitions[status].length === 0;
}

export function canTransitionFactoryWorkflowExecution(
  from: FactoryWorkflowExecutionStatus,
  to: FactoryWorkflowExecutionStatus,
): boolean {
  return executionTransitions[from].includes(to);
}

export function canTransitionFactoryWorkflowNodeExecution(
  from: FactoryWorkflowNodeExecutionStatus,
  to: FactoryWorkflowNodeExecutionStatus,
): boolean {
  return nodeExecutionTransitions[from].includes(to);
}

export function assertFactoryWorkflowExecutionTransition(
  from: FactoryWorkflowExecutionStatus,
  to: FactoryWorkflowExecutionStatus,
): void {
  if (!canTransitionFactoryWorkflowExecution(from, to)) {
    throw new Error(`Invalid factory workflow execution transition: ${from} -> ${to}`);
  }
}

export function assertFactoryWorkflowNodeExecutionTransition(
  from: FactoryWorkflowNodeExecutionStatus,
  to: FactoryWorkflowNodeExecutionStatus,
): void {
  if (!canTransitionFactoryWorkflowNodeExecution(from, to)) {
    throw new Error(`Invalid factory workflow node transition: ${from} -> ${to}`);
  }
}
