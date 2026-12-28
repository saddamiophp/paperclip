-- paperclip:migration-compat online_compatible: only widens the allowed values of factory_generation_jobs.kind, a table added by the unreleased Factory feature; the previous release never writes the new value and the check validates a handful of rows.
CREATE TABLE "factory_design_artifact_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"artifact_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"url" text NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"source_issue_id" uuid,
	"source_key" text,
	"created_by_agent_id" uuid,
	"created_by_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "factory_design_artifact_versions_version_check" CHECK ("factory_design_artifact_versions"."version" >= 1)
);
--> statement-breakpoint
CREATE TABLE "factory_design_artifacts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"key" text NOT NULL,
	"title" text NOT NULL,
	"identity" text NOT NULL,
	"kind" text DEFAULT 'mockup' NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"requirement_keys" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"latest_version" integer DEFAULT 0 NOT NULL,
	"approved_version" integer DEFAULT 0 NOT NULL,
	"created_by_user_id" text,
	"created_by_agent_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "factory_design_artifacts_kind_check" CHECK ("factory_design_artifacts"."kind" in ('wireframe', 'mockup', 'prototype', 'user_flow', 'style_guide', 'asset', 'other')),
	CONSTRAINT "factory_design_artifacts_number_check" CHECK ("factory_design_artifacts"."number" >= 1)
);
--> statement-breakpoint
CREATE TABLE "factory_design_briefs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"body" text DEFAULT '' NOT NULL,
	"version" integer DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"approval_id" uuid,
	"review_note" text,
	"submitted_artifact_versions" jsonb,
	"submitted_version" integer,
	"approved_version" integer DEFAULT 0 NOT NULL,
	"approved_body" text,
	"approved_at" timestamp with time zone,
	"next_artifact_number" integer DEFAULT 1 NOT NULL,
	"generated_by_job_id" uuid,
	"updated_by_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "factory_design_briefs_status_check" CHECK ("factory_design_briefs"."status" in ('draft', 'in_review', 'approved', 'changes_requested')),
	CONSTRAINT "factory_design_briefs_number_check" CHECK ("factory_design_briefs"."next_artifact_number" >= 1 and "factory_design_briefs"."version" >= 0)
);
--> statement-breakpoint
ALTER TABLE "factory_generation_jobs" DROP CONSTRAINT "factory_generation_jobs_kind_check";--> statement-breakpoint
ALTER TABLE "factory_design_artifact_versions" ADD CONSTRAINT "factory_design_artifact_versions_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "factory_design_artifact_versions" ADD CONSTRAINT "factory_design_artifact_versions_artifact_id_factory_design_artifacts_id_fk" FOREIGN KEY ("artifact_id") REFERENCES "public"."factory_design_artifacts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "factory_design_artifact_versions" ADD CONSTRAINT "factory_design_artifact_versions_source_issue_id_issues_id_fk" FOREIGN KEY ("source_issue_id") REFERENCES "public"."issues"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "factory_design_artifact_versions" ADD CONSTRAINT "factory_design_artifact_versions_created_by_agent_id_agents_id_fk" FOREIGN KEY ("created_by_agent_id") REFERENCES "public"."agents"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "factory_design_artifact_versions" ADD CONSTRAINT "factory_design_artifact_versions_project_fk" FOREIGN KEY ("company_id","project_id") REFERENCES "public"."projects"("company_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "factory_design_artifacts" ADD CONSTRAINT "factory_design_artifacts_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "factory_design_artifacts" ADD CONSTRAINT "factory_design_artifacts_created_by_agent_id_agents_id_fk" FOREIGN KEY ("created_by_agent_id") REFERENCES "public"."agents"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "factory_design_artifacts" ADD CONSTRAINT "factory_design_artifacts_project_fk" FOREIGN KEY ("company_id","project_id") REFERENCES "public"."projects"("company_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "factory_design_briefs" ADD CONSTRAINT "factory_design_briefs_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "factory_design_briefs" ADD CONSTRAINT "factory_design_briefs_approval_id_approvals_id_fk" FOREIGN KEY ("approval_id") REFERENCES "public"."approvals"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "factory_design_briefs" ADD CONSTRAINT "factory_design_briefs_generated_by_job_id_factory_generation_jobs_id_fk" FOREIGN KEY ("generated_by_job_id") REFERENCES "public"."factory_generation_jobs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "factory_design_briefs" ADD CONSTRAINT "factory_design_briefs_project_fk" FOREIGN KEY ("company_id","project_id") REFERENCES "public"."projects"("company_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "factory_design_artifact_versions_artifact_version_uq" ON "factory_design_artifact_versions" USING btree ("artifact_id","version");--> statement-breakpoint
CREATE UNIQUE INDEX "factory_design_artifact_versions_source_key_uq" ON "factory_design_artifact_versions" USING btree ("company_id","source_key");--> statement-breakpoint
CREATE INDEX "factory_design_artifact_versions_project_idx" ON "factory_design_artifact_versions" USING btree ("company_id","project_id");--> statement-breakpoint
CREATE UNIQUE INDEX "factory_design_artifacts_project_number_uq" ON "factory_design_artifacts" USING btree ("company_id","project_id","number");--> statement-breakpoint
CREATE UNIQUE INDEX "factory_design_artifacts_project_key_uq" ON "factory_design_artifacts" USING btree ("company_id","project_id","key");--> statement-breakpoint
CREATE UNIQUE INDEX "factory_design_artifacts_identity_uq" ON "factory_design_artifacts" USING btree ("company_id","project_id","identity");--> statement-breakpoint
CREATE UNIQUE INDEX "factory_design_briefs_project_uq" ON "factory_design_briefs" USING btree ("company_id","project_id");--> statement-breakpoint
CREATE INDEX "factory_design_briefs_approval_idx" ON "factory_design_briefs" USING btree ("approval_id");--> statement-breakpoint
ALTER TABLE "factory_generation_jobs" ADD CONSTRAINT "factory_generation_jobs_kind_check" CHECK ("factory_generation_jobs"."kind" in ('intake_spec', 'sdlc_docs', 'test_plan', 'decisions', 'security_review', 'design_brief'));