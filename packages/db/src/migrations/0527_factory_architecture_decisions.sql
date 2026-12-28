-- paperclip:migration-compat online_compatible: only widens the allowed values of factory_generation_jobs.kind, a table added by the unreleased Factory feature; the previous release never writes the new value and the check validates a handful of rows.
CREATE TABLE "factory_decision_logs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"next_decision_number" integer DEFAULT 1 NOT NULL,
	"approval_id" uuid,
	"review_note" text,
	"baseline_version" integer DEFAULT 0 NOT NULL,
	"approved_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "factory_decision_logs_status_check" CHECK ("factory_decision_logs"."status" in ('draft', 'in_review', 'approved', 'changes_requested')),
	CONSTRAINT "factory_decision_logs_number_check" CHECK ("factory_decision_logs"."next_decision_number" >= 1)
);
--> statement-breakpoint
CREATE TABLE "factory_decisions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"key" text NOT NULL,
	"title" text NOT NULL,
	"context" text DEFAULT '' NOT NULL,
	"decision" text NOT NULL,
	"consequences" text DEFAULT '' NOT NULL,
	"alternatives" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"requirement_keys" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"supersedes_key" text,
	"superseded_by_key" text,
	"status" text DEFAULT 'draft' NOT NULL,
	"approved_at" timestamp with time zone,
	"created_by_user_id" text,
	"updated_by_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "factory_decisions_status_check" CHECK ("factory_decisions"."status" in ('draft', 'approved', 'superseded')),
	CONSTRAINT "factory_decisions_number_check" CHECK ("factory_decisions"."number" >= 1)
);
--> statement-breakpoint
ALTER TABLE "factory_generation_jobs" DROP CONSTRAINT "factory_generation_jobs_kind_check";--> statement-breakpoint
ALTER TABLE "factory_decision_logs" ADD CONSTRAINT "factory_decision_logs_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "factory_decision_logs" ADD CONSTRAINT "factory_decision_logs_approval_id_approvals_id_fk" FOREIGN KEY ("approval_id") REFERENCES "public"."approvals"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "factory_decision_logs" ADD CONSTRAINT "factory_decision_logs_project_fk" FOREIGN KEY ("company_id","project_id") REFERENCES "public"."projects"("company_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "factory_decisions" ADD CONSTRAINT "factory_decisions_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "factory_decisions" ADD CONSTRAINT "factory_decisions_project_fk" FOREIGN KEY ("company_id","project_id") REFERENCES "public"."projects"("company_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "factory_decision_logs_project_uq" ON "factory_decision_logs" USING btree ("company_id","project_id");--> statement-breakpoint
CREATE INDEX "factory_decision_logs_approval_idx" ON "factory_decision_logs" USING btree ("approval_id");--> statement-breakpoint
CREATE UNIQUE INDEX "factory_decisions_project_number_uq" ON "factory_decisions" USING btree ("company_id","project_id","number");--> statement-breakpoint
CREATE UNIQUE INDEX "factory_decisions_project_key_uq" ON "factory_decisions" USING btree ("company_id","project_id","key");--> statement-breakpoint
ALTER TABLE "factory_generation_jobs" ADD CONSTRAINT "factory_generation_jobs_kind_check" CHECK ("factory_generation_jobs"."kind" in ('intake_spec', 'sdlc_docs', 'test_plan', 'decisions'));