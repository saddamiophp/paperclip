import { sql } from "drizzle-orm";
import { check, foreignKey, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import type { FactoryDecisionStatus } from "@paperclipai/shared";
import { companies } from "./companies.js";
import { projects } from "./projects.js";
import { approvals } from "./approvals.js";

/** Decision log state for a project: review status and the last approved baseline. */
export const factoryDecisionLogs = pgTable(
  "factory_decision_logs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
    projectId: uuid("project_id").notNull(),
    status: text("status").notNull().default("draft"),
    /** Next decision number; keys are never reused, even after a deletion. */
    nextDecisionNumber: integer("next_decision_number").notNull().default(1),
    approvalId: uuid("approval_id").references(() => approvals.id, { onDelete: "set null" }),
    reviewNote: text("review_note"),
    baselineVersion: integer("baseline_version").notNull().default(0),
    approvedAt: timestamp("approved_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    projectUq: uniqueIndex("factory_decision_logs_project_uq").on(table.companyId, table.projectId),
    approvalIdx: index("factory_decision_logs_approval_idx").on(table.approvalId),
    projectFk: foreignKey({
      name: "factory_decision_logs_project_fk",
      columns: [table.companyId, table.projectId],
      foreignColumns: [projects.companyId, projects.id],
    }).onDelete("cascade"),
    statusCheck: check("factory_decision_logs_status_check", sql`${table.status} in ('draft', 'in_review', 'approved', 'changes_requested')`),
    numberCheck: check("factory_decision_logs_number_check", sql`${table.nextDecisionNumber} >= 1`),
  }),
);

/** Architecture decision records. Approved rows are immutable; a later decision supersedes them. */
export const factoryDecisions = pgTable(
  "factory_decisions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
    projectId: uuid("project_id").notNull(),
    number: integer("number").notNull(),
    key: text("key").notNull(),
    title: text("title").notNull(),
    context: text("context").notNull().default(""),
    decision: text("decision").notNull(),
    consequences: text("consequences").notNull().default(""),
    alternatives: jsonb("alternatives").$type<string[]>().notNull().default([]),
    requirementKeys: jsonb("requirement_keys").$type<string[]>().notNull().default([]),
    supersedesKey: text("supersedes_key"),
    supersededByKey: text("superseded_by_key"),
    status: text("status").$type<FactoryDecisionStatus>().notNull().default("draft"),
    approvedAt: timestamp("approved_at", { withTimezone: true }),
    createdByUserId: text("created_by_user_id"),
    updatedByUserId: text("updated_by_user_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    projectNumberUq: uniqueIndex("factory_decisions_project_number_uq").on(table.companyId, table.projectId, table.number),
    projectKeyUq: uniqueIndex("factory_decisions_project_key_uq").on(table.companyId, table.projectId, table.key),
    projectFk: foreignKey({
      name: "factory_decisions_project_fk",
      columns: [table.companyId, table.projectId],
      foreignColumns: [projects.companyId, projects.id],
    }).onDelete("cascade"),
    statusCheck: check("factory_decisions_status_check", sql`${table.status} in ('draft', 'approved', 'superseded')`),
    numberCheck: check("factory_decisions_number_check", sql`${table.number} >= 1`),
  }),
);
