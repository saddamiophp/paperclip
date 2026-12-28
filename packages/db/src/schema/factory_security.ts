import { sql } from "drizzle-orm";
import { check, foreignKey, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import type {
  FactorySecurityCategory,
  FactorySecurityEventType,
  FactorySecuritySeverity,
  FactorySecurityStatus,
} from "@paperclipai/shared";
import { companies } from "./companies.js";
import { projects } from "./projects.js";
import { approvals } from "./approvals.js";
import { agents } from "./agents.js";
import { issues } from "./issues.js";

/** Per-project counter so finding keys are never reused. */
export const factorySecurityRegisters = pgTable(
  "factory_security_registers",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
    projectId: uuid("project_id").notNull(),
    nextFindingNumber: integer("next_finding_number").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    projectUq: uniqueIndex("factory_security_registers_project_uq").on(table.companyId, table.projectId),
    projectFk: foreignKey({
      name: "factory_security_registers_project_fk",
      columns: [table.companyId, table.projectId],
      foreignColumns: [projects.companyId, projects.id],
    }).onDelete("cascade"),
    numberCheck: check("factory_security_registers_number_check", sql`${table.nextFindingNumber} >= 1`),
  }),
);

export const factorySecurityFindings = pgTable(
  "factory_security_findings",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
    projectId: uuid("project_id").notNull(),
    number: integer("number").notNull(),
    key: text("key").notNull(),
    title: text("title").notNull(),
    severity: text("severity").$type<FactorySecuritySeverity>().notNull(),
    category: text("category").$type<FactorySecurityCategory>().notNull().default("other"),
    description: text("description").notNull().default(""),
    location: text("location").notNull().default(""),
    recommendation: text("recommendation").notNull().default(""),
    requirementKeys: jsonb("requirement_keys").$type<string[]>().notNull().default([]),
    /** Identity across repeated scans; a re-report of the same fingerprint is evidence, not a new finding. */
    fingerprint: text("fingerprint").notNull(),
    status: text("status").$type<FactorySecurityStatus>().notNull().default("open"),
    /** Status to return to when a risk acceptance is rejected. */
    statusBeforeReview: text("status_before_review").$type<FactorySecurityStatus>(),
    approvalId: uuid("approval_id").references(() => approvals.id, { onDelete: "set null" }),
    riskRationale: text("risk_rationale"),
    sourceIssueId: uuid("source_issue_id").references(() => issues.id, { onDelete: "set null" }),
    reportedByAgentId: uuid("reported_by_agent_id").references(() => agents.id, { onDelete: "set null" }),
    reportedByUserId: text("reported_by_user_id"),
    /** The agent task that fixes this finding, if one was sent. */
    fixIssueId: uuid("fix_issue_id").references(() => issues.id, { onDelete: "set null" }),
    /** The agent task that re-checks the latest fix. */
    checkIssueId: uuid("check_issue_id").references(() => issues.id, { onDelete: "set null" }),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    projectNumberUq: uniqueIndex("factory_security_findings_project_number_uq").on(table.companyId, table.projectId, table.number),
    projectKeyUq: uniqueIndex("factory_security_findings_project_key_uq").on(table.companyId, table.projectId, table.key),
    fingerprintUq: uniqueIndex("factory_security_findings_fingerprint_uq").on(table.companyId, table.projectId, table.fingerprint),
    approvalIdx: index("factory_security_findings_approval_idx").on(table.approvalId),
    statusIdx: index("factory_security_findings_status_idx").on(table.companyId, table.status),
    projectFk: foreignKey({
      name: "factory_security_findings_project_fk",
      columns: [table.companyId, table.projectId],
      foreignColumns: [projects.companyId, projects.id],
    }).onDelete("cascade"),
    severityCheck: check("factory_security_findings_severity_check", sql`${table.severity} in ('critical', 'high', 'medium', 'low', 'info')`),
    categoryCheck: check("factory_security_findings_category_check", sql`${table.category} in ('injection', 'authentication', 'access_control', 'cryptography', 'data_exposure', 'dependency', 'configuration', 'logging', 'other')`),
    statusCheck: check("factory_security_findings_status_check", sql`${table.status} in ('open', 'in_progress', 'fixed', 'verified', 'risk_review', 'accepted_risk', 'false_positive')`),
    numberCheck: check("factory_security_findings_number_check", sql`${table.number} >= 1`),
  }),
);

/** Append-only evidence trail: reports, status changes and evidence for every finding. */
export const factorySecurityEvents = pgTable(
  "factory_security_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
    projectId: uuid("project_id").notNull(),
    findingId: uuid("finding_id").notNull().references(() => factorySecurityFindings.id, { onDelete: "cascade" }),
    type: text("type").$type<FactorySecurityEventType>().notNull(),
    fromStatus: text("from_status").$type<FactorySecurityStatus>(),
    toStatus: text("to_status").$type<FactorySecurityStatus>(),
    note: text("note").notNull().default(""),
    url: text("url"),
    sourceIssueId: uuid("source_issue_id").references(() => issues.id, { onDelete: "set null" }),
    /** issueId:revisionId:entryIndex for agent reports; makes their import idempotent. */
    sourceKey: text("source_key"),
    actorAgentId: uuid("actor_agent_id").references(() => agents.id, { onDelete: "set null" }),
    actorUserId: text("actor_user_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    findingIdx: index("factory_security_events_finding_idx").on(table.findingId, table.createdAt),
    sourceKeyUq: uniqueIndex("factory_security_events_source_key_uq").on(table.companyId, table.sourceKey),
    projectFk: foreignKey({
      name: "factory_security_events_project_fk",
      columns: [table.companyId, table.projectId],
      foreignColumns: [projects.companyId, projects.id],
    }).onDelete("cascade"),
    typeCheck: check("factory_security_events_type_check", sql`${table.type} in ('reported', 'reported_again', 'status_changed', 'evidence', 'updated')`),
  }),
);
