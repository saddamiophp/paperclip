import { sql } from "drizzle-orm";
import { check, foreignKey, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import type { FactoryWorkflowDefinition } from "@paperclipai/shared";
import { companies } from "./companies.js";
import { projects } from "./projects.js";

export const factoryWorkflows = pgTable(
  "factory_workflows",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
    /** The project this workflow delivers; null for a company template. */
    projectId: uuid("project_id"),
    name: text("name").notNull(),
    description: text("description"),
    status: text("status").notNull().default("draft"),
    currentVersion: integer("current_version").notNull().default(1),
    createdByUserId: text("created_by_user_id"),
    updatedByUserId: text("updated_by_user_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    companyIdx: index("factory_workflows_company_idx").on(table.companyId, table.updatedAt),
    companyIdUq: uniqueIndex("factory_workflows_company_id_uq").on(table.companyId, table.id),
    projectIdx: index("factory_workflows_project_idx").on(table.companyId, table.projectId),
    projectFk: foreignKey({
      name: "factory_workflows_project_fk",
      columns: [table.companyId, table.projectId],
      foreignColumns: [projects.companyId, projects.id],
    }).onDelete("cascade"),
    statusCheck: check("factory_workflows_status_check", sql`${table.status} in ('draft', 'active', 'archived')`),
    versionCheck: check("factory_workflows_version_check", sql`${table.currentVersion} >= 1`),
  }),
);

export const factoryWorkflowVersions = pgTable(
  "factory_workflow_versions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
    workflowId: uuid("workflow_id").notNull(),
    version: integer("version").notNull(),
    schemaVersion: integer("schema_version").notNull(),
    definition: jsonb("definition").$type<FactoryWorkflowDefinition>().notNull(),
    createdByUserId: text("created_by_user_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    workflowVersionUq: uniqueIndex("factory_workflow_versions_workflow_version_uq").on(table.workflowId, table.version),
    companyWorkflowIdx: index("factory_workflow_versions_company_workflow_idx").on(table.companyId, table.workflowId, table.version),
    workflowFk: foreignKey({
      name: "factory_workflow_versions_workflow_fk",
      columns: [table.companyId, table.workflowId],
      foreignColumns: [factoryWorkflows.companyId, factoryWorkflows.id],
    }).onDelete("cascade"),
    versionCheck: check("factory_workflow_versions_version_check", sql`${table.version} >= 1`),
    schemaVersionCheck: check("factory_workflow_versions_schema_version_check", sql`${table.schemaVersion} >= 1`),
  }),
);
