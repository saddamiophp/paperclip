import { sql } from "drizzle-orm";
import { check, foreignKey, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import type {
  FactoryDocumentKind,
  FactoryIdeaAnswers,
  FactoryIdeaQuestion,
  FactoryGenerationKind,
  FactoryIntakeAnswers,
  FactoryRequirementBaselineEntry,
  FactoryRequirementKind,
  FactoryRequirementPriority,
} from "@paperclipai/shared";
import { companies } from "./companies.js";
import { projects } from "./projects.js";
import { approvals } from "./approvals.js";
import { agents } from "./agents.js";
import { issues } from "./issues.js";

/** One intake questionnaire per project; answers follow the shared questionnaire version. */
export const factoryProjectIntakes = pgTable(
  "factory_project_intakes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
    projectId: uuid("project_id").notNull(),
    questionnaireVersion: integer("questionnaire_version").notNull(),
    answers: jsonb("answers").$type<FactoryIntakeAnswers>().notNull().default({}),
    /** Free-text project brief (the idea) the drafting agent works from. */
    brief: text("brief"),
    /** Idea path: the agent's clarifying questions; null until they are drafted. */
    questions: jsonb("questions").$type<FactoryIdeaQuestion[]>(),
    /** Idea path: answers to `questions`, by question id. */
    questionAnswers: jsonb("question_answers").$type<FactoryIdeaAnswers>().notNull().default({}),
    status: text("status").notNull().default("draft"),
    submittedAt: timestamp("submitted_at", { withTimezone: true }),
    submittedByUserId: text("submitted_by_user_id"),
    updatedByUserId: text("updated_by_user_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    projectUq: uniqueIndex("factory_project_intakes_project_uq").on(table.companyId, table.projectId),
    projectFk: foreignKey({
      name: "factory_project_intakes_project_fk",
      columns: [table.companyId, table.projectId],
      foreignColumns: [projects.companyId, projects.id],
    }).onDelete("cascade"),
    statusCheck: check("factory_project_intakes_status_check", sql`${table.status} in ('draft', 'submitted')`),
  }),
);

/** Specification state for a project: review status and the last approved baseline. */
export const factoryProjectSpecs = pgTable(
  "factory_project_specs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
    projectId: uuid("project_id").notNull(),
    status: text("status").notNull().default("draft"),
    /** Next requirement number; keys are never reused, even after a deletion. */
    nextRequirementNumber: integer("next_requirement_number").notNull().default(1),
    /** The approval for the latest submission, pending or decided. */
    approvalId: uuid("approval_id").references(() => approvals.id, { onDelete: "set null" }),
    reviewNote: text("review_note"),
    baselineVersion: integer("baseline_version").notNull().default(0),
    approvedBaseline: jsonb("approved_baseline").$type<FactoryRequirementBaselineEntry[]>(),
    approvedAt: timestamp("approved_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    projectUq: uniqueIndex("factory_project_specs_project_uq").on(table.companyId, table.projectId),
    approvalIdx: index("factory_project_specs_approval_idx").on(table.approvalId),
    projectFk: foreignKey({
      name: "factory_project_specs_project_fk",
      columns: [table.companyId, table.projectId],
      foreignColumns: [projects.companyId, projects.id],
    }).onDelete("cascade"),
    statusCheck: check("factory_project_specs_status_check", sql`${table.status} in ('draft', 'in_review', 'approved', 'changes_requested')`),
    numberCheck: check("factory_project_specs_number_check", sql`${table.nextRequirementNumber} >= 1`),
  }),
);

export const factoryRequirements = pgTable(
  "factory_requirements",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
    projectId: uuid("project_id").notNull(),
    number: integer("number").notNull(),
    key: text("key").notNull(),
    title: text("title").notNull(),
    description: text("description").notNull().default(""),
    kind: text("kind").$type<FactoryRequirementKind>().notNull().default("functional"),
    priority: text("priority").$type<FactoryRequirementPriority>().notNull().default("should"),
    acceptanceCriteria: jsonb("acceptance_criteria").$type<string[]>().notNull().default([]),
    status: text("status").notNull().default("draft"),
    createdByUserId: text("created_by_user_id"),
    updatedByUserId: text("updated_by_user_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    projectNumberUq: uniqueIndex("factory_requirements_project_number_uq").on(table.companyId, table.projectId, table.number),
    projectFk: foreignKey({
      name: "factory_requirements_project_fk",
      columns: [table.companyId, table.projectId],
      foreignColumns: [projects.companyId, projects.id],
    }).onDelete("cascade"),
    kindCheck: check("factory_requirements_kind_check", sql`${table.kind} in ('functional', 'non_functional', 'constraint')`),
    priorityCheck: check("factory_requirements_priority_check", sql`${table.priority} in ('must', 'should', 'could', 'wont')`),
    statusCheck: check("factory_requirements_status_check", sql`${table.status} in ('draft', 'approved')`),
    numberCheck: check("factory_requirements_number_check", sql`${table.number} >= 1`),
  }),
);

/**
 * One AI drafting run: a Paperclip task assigned to an agent, whose result
 * document is imported as a reviewable draft when the task is done.
 */
export const factoryGenerationJobs = pgTable(
  "factory_generation_jobs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
    projectId: uuid("project_id").notNull(),
    kind: text("kind").$type<FactoryGenerationKind>().notNull(),
    status: text("status").notNull().default("running"),
    issueId: uuid("issue_id").references(() => issues.id, { onDelete: "set null" }),
    agentId: uuid("agent_id").references(() => agents.id, { onDelete: "set null" }),
    feedback: text("feedback"),
    error: text("error"),
    warnings: jsonb("warnings").$type<string[]>().notNull().default([]),
    result: jsonb("result").$type<Record<string, unknown>>(),
    createdByUserId: text("created_by_user_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (table) => ({
    projectIdx: index("factory_generation_jobs_project_idx").on(table.companyId, table.projectId, table.createdAt),
    runningUq: uniqueIndex("factory_generation_jobs_running_uq")
      .on(table.companyId, table.projectId, table.kind)
      .where(sql`${table.status} = 'running'`),
    issueIdx: index("factory_generation_jobs_issue_idx").on(table.issueId),
    projectFk: foreignKey({
      name: "factory_generation_jobs_project_fk",
      columns: [table.companyId, table.projectId],
      foreignColumns: [projects.companyId, projects.id],
    }).onDelete("cascade"),
    kindCheck: check("factory_generation_jobs_kind_check", sql`${table.kind} in ('intake_spec', 'sdlc_docs', 'test_plan', 'decisions', 'security_review', 'design_brief', 'idea_questions', 'idea_srd', 'handover')`),
    statusCheck: check("factory_generation_jobs_status_check", sql`${table.status} in ('running', 'imported', 'failed', 'cancelled')`),
  }),
);

/** SRD and SLD for a project: editable draft, approval state and the last approved text. */
export const factoryProjectDocuments = pgTable(
  "factory_project_documents",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
    projectId: uuid("project_id").notNull(),
    kind: text("kind").$type<FactoryDocumentKind>().notNull(),
    body: text("body").notNull().default(""),
    status: text("status").notNull().default("draft"),
    /** Increments on every change to the body; guards concurrent edits. */
    version: integer("version").notNull().default(0),
    approvalId: uuid("approval_id").references(() => approvals.id, { onDelete: "set null" }),
    reviewNote: text("review_note"),
    approvedVersion: integer("approved_version").notNull().default(0),
    approvedBody: text("approved_body"),
    approvedAt: timestamp("approved_at", { withTimezone: true }),
    generatedByJobId: uuid("generated_by_job_id").references(() => factoryGenerationJobs.id, { onDelete: "set null" }),
    updatedByUserId: text("updated_by_user_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    projectKindUq: uniqueIndex("factory_project_documents_project_kind_uq").on(table.companyId, table.projectId, table.kind),
    approvalIdx: index("factory_project_documents_approval_idx").on(table.approvalId),
    projectFk: foreignKey({
      name: "factory_project_documents_project_fk",
      columns: [table.companyId, table.projectId],
      foreignColumns: [projects.companyId, projects.id],
    }).onDelete("cascade"),
    kindCheck: check("factory_project_documents_kind_check", sql`${table.kind} in ('srd', 'sld')`),
    statusCheck: check("factory_project_documents_status_check", sql`${table.status} in ('draft', 'in_review', 'approved', 'changes_requested')`),
    versionCheck: check("factory_project_documents_version_check", sql`${table.version} >= 0 and ${table.approvedVersion} >= 0`),
  }),
);
