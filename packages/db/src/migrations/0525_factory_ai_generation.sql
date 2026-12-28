-- paperclip:migration-compat online_compatible: factory_workflows is a small table added by the unreleased Factory feature; the new column is nullable and the previous release never reads it, so the FK scan and index build take milliseconds.
CREATE TABLE "factory_generation_jobs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"status" text DEFAULT 'running' NOT NULL,
	"issue_id" uuid,
	"agent_id" uuid,
	"feedback" text,
	"error" text,
	"warnings" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"result" jsonb,
	"created_by_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	CONSTRAINT "factory_generation_jobs_kind_check" CHECK ("factory_generation_jobs"."kind" in ('intake_spec', 'sdlc_docs')),
	CONSTRAINT "factory_generation_jobs_status_check" CHECK ("factory_generation_jobs"."status" in ('running', 'imported', 'failed', 'cancelled'))
);
--> statement-breakpoint
CREATE TABLE "factory_project_documents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"body" text DEFAULT '' NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"version" integer DEFAULT 0 NOT NULL,
	"approval_id" uuid,
	"review_note" text,
	"approved_version" integer DEFAULT 0 NOT NULL,
	"approved_body" text,
	"approved_at" timestamp with time zone,
	"generated_by_job_id" uuid,
	"updated_by_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "factory_project_documents_kind_check" CHECK ("factory_project_documents"."kind" in ('srd', 'sld')),
	CONSTRAINT "factory_project_documents_status_check" CHECK ("factory_project_documents"."status" in ('draft', 'in_review', 'approved', 'changes_requested')),
	CONSTRAINT "factory_project_documents_version_check" CHECK ("factory_project_documents"."version" >= 0 and "factory_project_documents"."approved_version" >= 0)
);
--> statement-breakpoint
ALTER TABLE "factory_project_intakes" ADD COLUMN "brief" text;--> statement-breakpoint
ALTER TABLE "factory_workflows" ADD COLUMN "project_id" uuid;--> statement-breakpoint
ALTER TABLE "factory_generation_jobs" ADD CONSTRAINT "factory_generation_jobs_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "factory_generation_jobs" ADD CONSTRAINT "factory_generation_jobs_issue_id_issues_id_fk" FOREIGN KEY ("issue_id") REFERENCES "public"."issues"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "factory_generation_jobs" ADD CONSTRAINT "factory_generation_jobs_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agents"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "factory_generation_jobs" ADD CONSTRAINT "factory_generation_jobs_project_fk" FOREIGN KEY ("company_id","project_id") REFERENCES "public"."projects"("company_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "factory_project_documents" ADD CONSTRAINT "factory_project_documents_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "factory_project_documents" ADD CONSTRAINT "factory_project_documents_approval_id_approvals_id_fk" FOREIGN KEY ("approval_id") REFERENCES "public"."approvals"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "factory_project_documents" ADD CONSTRAINT "factory_project_documents_generated_by_job_id_factory_generation_jobs_id_fk" FOREIGN KEY ("generated_by_job_id") REFERENCES "public"."factory_generation_jobs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "factory_project_documents" ADD CONSTRAINT "factory_project_documents_project_fk" FOREIGN KEY ("company_id","project_id") REFERENCES "public"."projects"("company_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "factory_generation_jobs_project_idx" ON "factory_generation_jobs" USING btree ("company_id","project_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "factory_generation_jobs_running_uq" ON "factory_generation_jobs" USING btree ("company_id","project_id","kind") WHERE "factory_generation_jobs"."status" = 'running';--> statement-breakpoint
CREATE INDEX "factory_generation_jobs_issue_idx" ON "factory_generation_jobs" USING btree ("issue_id");--> statement-breakpoint
CREATE UNIQUE INDEX "factory_project_documents_project_kind_uq" ON "factory_project_documents" USING btree ("company_id","project_id","kind");--> statement-breakpoint
CREATE INDEX "factory_project_documents_approval_idx" ON "factory_project_documents" USING btree ("approval_id");--> statement-breakpoint
ALTER TABLE "factory_workflows" ADD CONSTRAINT "factory_workflows_project_fk" FOREIGN KEY ("company_id","project_id") REFERENCES "public"."projects"("company_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "factory_workflows_project_idx" ON "factory_workflows" USING btree ("company_id","project_id");