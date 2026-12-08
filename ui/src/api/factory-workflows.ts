import type { CreateFactoryWorkflowInput, FactoryWorkflowDefinition } from "@paperclipai/shared";
import { api } from "./client";

export interface FactoryWorkflowListItem {
  id: string;
  companyId: string;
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
};
