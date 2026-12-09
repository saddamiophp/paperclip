import { sql } from "drizzle-orm";
import { check, foreignKey, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import type {
  FactoryWorkflowDefinition,
  FactoryWorkflowExecutionStatus,
  FactoryWorkflowNodeExecutionStatus,
} from "@paperclipai/shared";
import { companies } from "./companies.js";
import { factoryWorkflows } from "./factory_workflows.js";

export const factoryWorkflowExecutions = pgTable(
  "factory_workflow_executions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
    workflowId: uuid("workflow_id").notNull(),
    workflowVersion: integer("workflow_version").notNull(),
    definition: jsonb("definition").$type<FactoryWorkflowDefinition>().notNull(),
    status: text("status").$type<FactoryWorkflowExecutionStatus>().notNull().default("queued"),
    triggerPayload: jsonb("trigger_payload").$type<Record<string, unknown>>().notNull().default({}),
    currentNodeId: text("current_node_id"),
    idempotencyKey: text("idempotency_key"),
    createdByUserId: text("created_by_user_id"),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    error: text("error"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    companyWorkflowIdx: index("factory_workflow_executions_company_workflow_idx")
      .on(table.companyId, table.workflowId, table.createdAt),
    companyStatusIdx: index("factory_workflow_executions_company_status_idx")
      .on(table.companyId, table.status, table.createdAt),
    idempotencyUq: uniqueIndex("factory_workflow_executions_idempotency_uq")
      .on(table.companyId, table.idempotencyKey)
      .where(sql`${table.idempotencyKey} IS NOT NULL`),
    workflowFk: foreignKey({
      name: "factory_workflow_executions_workflow_fk",
      columns: [table.companyId, table.workflowId],
      foreignColumns: [factoryWorkflows.companyId, factoryWorkflows.id],
    }).onDelete("cascade"),
    versionCheck: check("factory_workflow_executions_version_check", sql`${table.workflowVersion} >= 1`),
    statusCheck: check(
      "factory_workflow_executions_status_check",
      sql`${table.status} IN ('queued', 'running', 'waiting_approval', 'completed', 'failed', 'cancelled')`,
    ),
  }),
);

export const factoryWorkflowNodeExecutions = pgTable(
  "factory_workflow_node_executions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
    executionId: uuid("execution_id").notNull(),
    nodeId: text("node_id").notNull(),
    nodeType: text("node_type").notNull(),
    status: text("status").$type<FactoryWorkflowNodeExecutionStatus>().notNull().default("pending"),
    attempt: integer("attempt").notNull().default(0),
    input: jsonb("input").$type<Record<string, unknown>>(),
    output: jsonb("output").$type<Record<string, unknown>>(),
    approvalId: uuid("approval_id"),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    error: text("error"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    executionNodeUq: uniqueIndex("factory_workflow_node_executions_execution_node_uq")
      .on(table.executionId, table.nodeId),
    companyExecutionIdx: index("factory_workflow_node_executions_company_execution_idx")
      .on(table.companyId, table.executionId),
    executionFk: foreignKey({
      name: "factory_workflow_node_executions_execution_fk",
      columns: [table.companyId, table.executionId],
      foreignColumns: [factoryWorkflowExecutions.companyId, factoryWorkflowExecutions.id],
    }).onDelete("cascade"),
    attemptCheck: check("factory_workflow_node_executions_attempt_check", sql`${table.attempt} >= 0`),
    statusCheck: check(
      "factory_workflow_node_executions_status_check",
      sql`${table.status} IN ('pending', 'ready', 'running', 'waiting_approval', 'succeeded', 'failed', 'skipped')`,
    ),
  }),
);
