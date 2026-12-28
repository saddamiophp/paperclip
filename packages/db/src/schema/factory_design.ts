import { sql } from "drizzle-orm";
import { check, foreignKey, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import type { FactoryDesignArtifactKind } from "@paperclipai/shared";
import { companies } from "./companies.js";
import { projects } from "./projects.js";
import { approvals } from "./approvals.js";
import { agents } from "./agents.js";
import { issues } from "./issues.js";
import { factoryGenerationJobs } from "./factory_projects.js";

/**
 * The project's design brief and the review state of its design package
 * (the brief plus the artifact versions current at submission).
 */
export const factoryDesignBriefs = pgTable(
  "factory_design_briefs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
    projectId: uuid("project_id").notNull(),
    body: text("body").notNull().default(""),
    /** Increments on every edit or AI import; 0 means never written. */
    version: integer("version").notNull().default(0),
    status: text("status").notNull().default("draft"),
    approvalId: uuid("approval_id").references(() => approvals.id, { onDelete: "set null" }),
    reviewNote: text("review_note"),
    /** Artifact versions submitted with the package: { [artifactId]: version }. */
    submittedArtifactVersions: jsonb("submitted_artifact_versions").$type<Record<string, number>>(),
    submittedVersion: integer("submitted_version"),
    approvedVersion: integer("approved_version").notNull().default(0),
    approvedBody: text("approved_body"),
    approvedAt: timestamp("approved_at", { withTimezone: true }),
    nextArtifactNumber: integer("next_artifact_number").notNull().default(1),
    generatedByJobId: uuid("generated_by_job_id").references(() => factoryGenerationJobs.id, { onDelete: "set null" }),
    updatedByUserId: text("updated_by_user_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    projectUq: uniqueIndex("factory_design_briefs_project_uq").on(table.companyId, table.projectId),
    approvalIdx: index("factory_design_briefs_approval_idx").on(table.approvalId),
    projectFk: foreignKey({
      name: "factory_design_briefs_project_fk",
      columns: [table.companyId, table.projectId],
      foreignColumns: [projects.companyId, projects.id],
    }).onDelete("cascade"),
    statusCheck: check("factory_design_briefs_status_check", sql`${table.status} in ('draft', 'in_review', 'approved', 'changes_requested')`),
    numberCheck: check("factory_design_briefs_number_check", sql`${table.nextArtifactNumber} >= 1 and ${table.version} >= 0`),
  }),
);

export const factoryDesignArtifacts = pgTable(
  "factory_design_artifacts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
    projectId: uuid("project_id").notNull(),
    number: integer("number").notNull(),
    key: text("key").notNull(),
    title: text("title").notNull(),
    /** Normalized title; a re-report of the same title adds a version. */
    identity: text("identity").notNull(),
    kind: text("kind").$type<FactoryDesignArtifactKind>().notNull().default("mockup"),
    description: text("description").notNull().default(""),
    requirementKeys: jsonb("requirement_keys").$type<string[]>().notNull().default([]),
    latestVersion: integer("latest_version").notNull().default(0),
    approvedVersion: integer("approved_version").notNull().default(0),
    createdByUserId: text("created_by_user_id"),
    createdByAgentId: uuid("created_by_agent_id").references(() => agents.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    projectNumberUq: uniqueIndex("factory_design_artifacts_project_number_uq").on(table.companyId, table.projectId, table.number),
    projectKeyUq: uniqueIndex("factory_design_artifacts_project_key_uq").on(table.companyId, table.projectId, table.key),
    identityUq: uniqueIndex("factory_design_artifacts_identity_uq").on(table.companyId, table.projectId, table.identity),
    projectFk: foreignKey({
      name: "factory_design_artifacts_project_fk",
      columns: [table.companyId, table.projectId],
      foreignColumns: [projects.companyId, projects.id],
    }).onDelete("cascade"),
    kindCheck: check("factory_design_artifacts_kind_check", sql`${table.kind} in ('wireframe', 'mockup', 'prototype', 'user_flow', 'style_guide', 'asset', 'other')`),
    numberCheck: check("factory_design_artifacts_number_check", sql`${table.number} >= 1`),
  }),
);

/** Append-only artifact versions. */
export const factoryDesignArtifactVersions = pgTable(
  "factory_design_artifact_versions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
    projectId: uuid("project_id").notNull(),
    artifactId: uuid("artifact_id").notNull().references(() => factoryDesignArtifacts.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    url: text("url").notNull(),
    note: text("note").notNull().default(""),
    sourceIssueId: uuid("source_issue_id").references(() => issues.id, { onDelete: "set null" }),
    /** issueId:revisionId:entryIndex for agent reports; makes their import idempotent. */
    sourceKey: text("source_key"),
    createdByAgentId: uuid("created_by_agent_id").references(() => agents.id, { onDelete: "set null" }),
    createdByUserId: text("created_by_user_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    artifactVersionUq: uniqueIndex("factory_design_artifact_versions_artifact_version_uq").on(table.artifactId, table.version),
    sourceKeyUq: uniqueIndex("factory_design_artifact_versions_source_key_uq").on(table.companyId, table.sourceKey),
    projectIdx: index("factory_design_artifact_versions_project_idx").on(table.companyId, table.projectId),
    projectFk: foreignKey({
      name: "factory_design_artifact_versions_project_fk",
      columns: [table.companyId, table.projectId],
      foreignColumns: [projects.companyId, projects.id],
    }).onDelete("cascade"),
    versionCheck: check("factory_design_artifact_versions_version_check", sql`${table.version} >= 1`),
  }),
);
