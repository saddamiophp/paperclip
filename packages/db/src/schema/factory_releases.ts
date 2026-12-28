import { sql } from "drizzle-orm";
import { boolean, check, foreignKey, index, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import type { FactoryReleaseReadiness } from "@paperclipai/shared";
import { companies } from "./companies.js";
import { projects } from "./projects.js";
import { approvals } from "./approvals.js";

/**
 * Release sign-offs of a Factory project. The readiness report is frozen at
 * submission; the board approval decides the release.
 */
export const factoryReleases = pgTable(
  "factory_releases",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
    projectId: uuid("project_id").notNull(),
    version: text("version").notNull(),
    notes: text("notes").notNull().default(""),
    status: text("status").notNull().default("in_review"),
    approvalId: uuid("approval_id").references(() => approvals.id, { onDelete: "set null" }),
    /** Readiness report at submission. */
    readiness: jsonb("readiness").$type<FactoryReleaseReadiness>().notNull(),
    ready: boolean("ready").notNull(),
    /** Why a release with failing required checks was submitted anyway. */
    overrideReason: text("override_reason"),
    decisionNote: text("decision_note"),
    decidedByUserId: text("decided_by_user_id"),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    requestedByUserId: text("requested_by_user_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    projectIdx: index("factory_releases_project_idx").on(table.companyId, table.projectId, table.createdAt),
    approvalIdx: index("factory_releases_approval_idx").on(table.approvalId),
    // One live release per version (a rejected or cancelled one can be submitted again), and one review at a time.
    versionUq: uniqueIndex("factory_releases_version_uq").on(table.companyId, table.projectId, table.version)
      .where(sql`${table.status} in ('in_review', 'approved')`),
    inReviewUq: uniqueIndex("factory_releases_in_review_uq").on(table.companyId, table.projectId)
      .where(sql`${table.status} = 'in_review'`),
    projectFk: foreignKey({
      name: "factory_releases_project_fk",
      columns: [table.companyId, table.projectId],
      foreignColumns: [projects.companyId, projects.id],
    }).onDelete("cascade"),
    statusCheck: check("factory_releases_status_check", sql`${table.status} in ('in_review', 'approved', 'rejected', 'cancelled')`),
  }),
);
