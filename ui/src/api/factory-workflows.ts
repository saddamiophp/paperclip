import type {
  CreateFactoryWorkflowInput,
  FactoryWorkflowDefinition,
  FactoryWorkflowExecutionOutcome,
  FactoryWorkflowExecutionStatus,
  FactoryWorkflowNodeExecutionStatus,
} from "@paperclipai/shared";
import { api } from "./client";

export interface FactoryWorkflowListItem {
  id: string;
  companyId: string;
  projectId: string | null;
  name: string;
  description: string | null;
  status: "draft" | "active" | "archived";
  currentVersion: number;
  createdAt: string;
  updatedAt: string;
}

export interface PersistedFactoryWorkflow extends FactoryWorkflowListItem {
  definition: FactoryWorkflowDefinition;
  version: number;
}

export interface FactoryWorkflowVersionItem {
  id: string;
  version: number;
  schemaVersion: number;
  createdByUserId: string | null;
  createdAt: string;
}

export interface FactoryWorkflowExecution {
  id: string;
  companyId: string;
  workflowId: string;
  workflowVersion: number;
  status: FactoryWorkflowExecutionStatus;
  outcome: FactoryWorkflowExecutionOutcome | null;
  currentNodeId: string | null;
  triggerPayload: Record<string, unknown>;
  error: string | null;
  createdByUserId: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface FactoryWorkflowNodeExecution {
  id: string;
  nodeId: string;
  nodeType: string;
  status: FactoryWorkflowNodeExecutionStatus;
  attempt: number;
  output: Record<string, unknown> | null;
  issueId: string | null;
  approvalId: string | null;
  nextAttemptAt: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  error: string | null;
  /** The task, its assigned agent and its live run, for agent_task steps. */
  work: FactoryWorkflowNodeWork | null;
}

export interface FactoryWorkflowNodeWork {
  issue: { id: string; identifier: string | null; title: string; status: string };
  agent: { id: string; name: string; status: string; icon: string | null } | null;
  run: { id: string; status: string } | null;
}

export interface FactoryWorkflowExecutionDetail extends FactoryWorkflowExecution {
  definition: FactoryWorkflowDefinition;
  nodes: FactoryWorkflowNodeExecution[];
}

export const factoryWorkflowsApi = {
  list: (companyId: string) =>
    api.get<FactoryWorkflowListItem[]>(`/companies/${companyId}/factory-workflows`),
  create: (companyId: string, definition: CreateFactoryWorkflowInput) =>
    api.post<PersistedFactoryWorkflow>(`/companies/${companyId}/factory-workflows`, definition),
  get: (companyId: string, workflowId: string, version?: number) =>
    api.get<PersistedFactoryWorkflow>(
      `/companies/${companyId}/factory-workflows/${workflowId}${version ? `?version=${version}` : ""}`,
    ),
  update: (
    companyId: string,
    workflowId: string,
    body: { expectedVersion: number; definition: CreateFactoryWorkflowInput },
  ) => api.put<PersistedFactoryWorkflow>(`/companies/${companyId}/factory-workflows/${workflowId}`, body),
  listVersions: (companyId: string, workflowId: string) =>
    api.get<FactoryWorkflowVersionItem[]>(`/companies/${companyId}/factory-workflows/${workflowId}/versions`),
  activate: (companyId: string, workflowId: string) =>
    api.post<FactoryWorkflowListItem>(`/companies/${companyId}/factory-workflows/${workflowId}/activate`, {}),
  startExecution: (companyId: string, workflowId: string, triggerPayload: Record<string, unknown>) =>
    api.post<FactoryWorkflowExecutionDetail>(`/companies/${companyId}/factory-workflows/${workflowId}/executions`, { triggerPayload }),
  listExecutions: (companyId: string, workflowId: string) =>
    api.get<FactoryWorkflowExecution[]>(`/companies/${companyId}/factory-workflows/${workflowId}/executions`),
  getExecution: (companyId: string, workflowId: string, executionId: string) =>
    api.get<FactoryWorkflowExecutionDetail>(`/companies/${companyId}/factory-workflows/${workflowId}/executions/${executionId}`),
  cancelExecution: (companyId: string, workflowId: string, executionId: string) =>
    api.post<FactoryWorkflowExecutionDetail>(`/companies/${companyId}/factory-workflows/${workflowId}/executions/${executionId}/cancel`, {}),
};
