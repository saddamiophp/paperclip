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
  waiting_approval: ["running", "failed", "cancelled"],
  completed: [],
  failed: [],
  cancelled: [],
};

const nodeExecutionTransitions: Record<FactoryWorkflowNodeExecutionStatus, readonly FactoryWorkflowNodeExecutionStatus[]> = {
  pending: ["ready", "skipped", "failed"],
  ready: ["running", "skipped", "failed"],
  running: ["waiting_approval", "succeeded", "failed", "ready"],
  waiting_approval: ["running", "succeeded", "failed", "skipped"],
  succeeded: [],
  failed: ["ready"],
  skipped: [],
};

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
