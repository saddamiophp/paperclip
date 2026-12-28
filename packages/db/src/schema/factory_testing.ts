import { sql } from "drizzle-orm";
import { check, foreignKey, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import type { FactoryTestOutcome, FactoryTestType } from "@paperclipai/shared";
import { companies } from "./companies.js";
import { projects } from "./projects.js";
import { approvals } from "./approvals.js";
import { agents } from "./agents.js";
import { issues } from "./issues.js";

/** Test plan state for a project: review status and the last approved baseline. */
export const factoryTestPlans = pgTable(
  "factory_test_plans",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
    projectId: uuid("project_id").notNull(),
    status: text("status").notNull().default("draft"),
    /** Next test case number; keys are never reused, even after a deletion. */
    nextTestCaseNumber: integer("next_test_case_number").notNull().default(1),
    approvalId: uuid("approval_id").references(() => approvals.id, { onDelete: "set null" }),
    reviewNote: text("review_note"),
    baselineVersion: integer("baseline_version").notNull().default(0),
    approvedAt: timestamp("approved_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    projectUq: uniqueIndex("factory_test_plans_project_uq").on(table.companyId, table.projectId),
    approvalIdx: index("factory_test_plans_approval_idx").on(table.approvalId),
    projectFk: foreignKey({
      name: "factory_test_plans_project_fk",
      columns: [table.companyId, table.projectId],
      foreignColumns: [projects.companyId, projects.id],
    }).onDelete("cascade"),
    statusCheck: check("factory_test_plans_status_check", sql`${table.status} in ('draft', 'in_review', 'approved', 'changes_requested')`),
    numberCheck: check("factory_test_plans_number_check", sql`${table.nextTestCaseNumber} >= 1`),
  }),
);

export const factoryTestCases = pgTable(
  "factory_test_cases",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
    projectId: uuid("project_id").notNull(),
    number: integer("number").notNull(),
    key: text("key").notNull(),
    title: text("title").notNull(),
    type: text("type").$type<FactoryTestType>().notNull().default("integration"),
    requirementKeys: jsonb("requirement_keys").$type<string[]>().notNull().default([]),
    preconditions: text("preconditions").notNull().default(""),
    steps: jsonb("steps").$type<string[]>().notNull().default([]),
    expectedResult: text("expected_result").notNull().default(""),
    status: text("status").notNull().default("draft"),
    createdByUserId: text("created_by_user_id"),
    updatedByUserId: text("updated_by_user_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    projectNumberUq: uniqueIndex("factory_test_cases_project_number_uq").on(table.companyId, table.projectId, table.number),
    projectKeyUq: uniqueIndex("factory_test_cases_project_key_uq").on(table.companyId, table.projectId, table.key),
    projectFk: foreignKey({
      name: "factory_test_cases_project_fk",
      columns: [table.companyId, table.projectId],
      foreignColumns: [projects.companyId, projects.id],
    }).onDelete("cascade"),
    typeCheck: check("factory_test_cases_type_check", sql`${table.type} in ('unit', 'integration', 'e2e', 'manual', 'performance', 'security')`),
    statusCheck: check("factory_test_cases_status_check", sql`${table.status} in ('draft', 'approved')`),
    numberCheck: check("factory_test_cases_number_check", sql`${table.number} >= 1`),
  }),
);

/** Append-only test results, from people or from a delivery agent's task. */
export const factoryTestResults = pgTable(
  "factory_test_results",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
    projectId: uuid("project_id").notNull(),
    testCaseId: uuid("test_case_id").notNull().references(() => factoryTestCases.id, { onDelete: "cascade" }),
    outcome: text("outcome").$type<FactoryTestOutcome>().notNull(),
    evidence: text("evidence").notNull().default(""),
    sourceIssueId: uuid("source_issue_id").references(() => issues.id, { onDelete: "set null" }),
    /** issueId:revisionId:testCaseKey for agent reports; makes their import idempotent. */
    sourceKey: text("source_key"),
    reportedByAgentId: uuid("reported_by_agent_id").references(() => agents.id, { onDelete: "set null" }),
    reportedByUserId: text("reported_by_user_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    testCaseIdx: index("factory_test_results_test_case_idx").on(table.testCaseId, table.createdAt),
    projectIdx: index("factory_test_results_project_idx").on(table.companyId, table.projectId, table.createdAt),
    sourceKeyUq: uniqueIndex("factory_test_results_source_key_uq").on(table.companyId, table.sourceKey),
    projectFk: foreignKey({
      name: "factory_test_results_project_fk",
      columns: [table.companyId, table.projectId],
      foreignColumns: [projects.companyId, projects.id],
    }).onDelete("cascade"),
    outcomeCheck: check("factory_test_results_outcome_check", sql`${table.outcome} in ('passed', 'failed', 'blocked', 'skipped')`),
  }),
);
