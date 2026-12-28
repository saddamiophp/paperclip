-- paperclip:migration-compat online_compatible: only widens the allowed values of factory_generation_jobs.kind, a table added by the unreleased Factory feature; the previous release never writes the new value and the check validates a handful of rows.
CREATE TABLE "factory_test_cases" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"key" text NOT NULL,
	"title" text NOT NULL,
	"type" text DEFAULT 'integration' NOT NULL,
	"requirement_keys" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"preconditions" text DEFAULT '' NOT NULL,
	"steps" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"expected_result" text DEFAULT '' NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"created_by_user_id" text,
	"updated_by_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "factory_test_cases_type_check" CHECK ("factory_test_cases"."type" in ('unit', 'integration', 'e2e', 'manual', 'performance', 'security')),
	CONSTRAINT "factory_test_cases_status_check" CHECK ("factory_test_cases"."status" in ('draft', 'approved')),
	CONSTRAINT "factory_test_cases_number_check" CHECK ("factory_test_cases"."number" >= 1)
);
--> statement-breakpoint
CREATE TABLE "factory_test_plans" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"next_test_case_number" integer DEFAULT 1 NOT NULL,
	"approval_id" uuid,
	"review_note" text,
	"baseline_version" integer DEFAULT 0 NOT NULL,
	"approved_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "factory_test_plans_status_check" CHECK ("factory_test_plans"."status" in ('draft', 'in_review', 'approved', 'changes_requested')),
	CONSTRAINT "factory_test_plans_number_check" CHECK ("factory_test_plans"."next_test_case_number" >= 1)
);
--> statement-breakpoint
CREATE TABLE "factory_test_results" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"test_case_id" uuid NOT NULL,
	"outcome" text NOT NULL,
	"evidence" text DEFAULT '' NOT NULL,
	"source_issue_id" uuid,
	"source_key" text,
	"reported_by_agent_id" uuid,
	"reported_by_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "factory_test_results_outcome_check" CHECK ("factory_test_results"."outcome" in ('passed', 'failed', 'blocked', 'skipped'))
);
--> statement-breakpoint
ALTER TABLE "factory_generation_jobs" DROP CONSTRAINT "factory_generation_jobs_kind_check";--> statement-breakpoint
ALTER TABLE "factory_test_cases" ADD CONSTRAINT "factory_test_cases_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "factory_test_cases" ADD CONSTRAINT "factory_test_cases_project_fk" FOREIGN KEY ("company_id","project_id") REFERENCES "public"."projects"("company_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "factory_test_plans" ADD CONSTRAINT "factory_test_plans_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "factory_test_plans" ADD CONSTRAINT "factory_test_plans_approval_id_approvals_id_fk" FOREIGN KEY ("approval_id") REFERENCES "public"."approvals"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "factory_test_plans" ADD CONSTRAINT "factory_test_plans_project_fk" FOREIGN KEY ("company_id","project_id") REFERENCES "public"."projects"("company_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "factory_test_results" ADD CONSTRAINT "factory_test_results_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "factory_test_results" ADD CONSTRAINT "factory_test_results_test_case_id_factory_test_cases_id_fk" FOREIGN KEY ("test_case_id") REFERENCES "public"."factory_test_cases"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "factory_test_results" ADD CONSTRAINT "factory_test_results_source_issue_id_issues_id_fk" FOREIGN KEY ("source_issue_id") REFERENCES "public"."issues"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "factory_test_results" ADD CONSTRAINT "factory_test_results_reported_by_agent_id_agents_id_fk" FOREIGN KEY ("reported_by_agent_id") REFERENCES "public"."agents"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "factory_test_results" ADD CONSTRAINT "factory_test_results_project_fk" FOREIGN KEY ("company_id","project_id") REFERENCES "public"."projects"("company_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "factory_test_cases_project_number_uq" ON "factory_test_cases" USING btree ("company_id","project_id","number");--> statement-breakpoint
CREATE UNIQUE INDEX "factory_test_cases_project_key_uq" ON "factory_test_cases" USING btree ("company_id","project_id","key");--> statement-breakpoint
CREATE UNIQUE INDEX "factory_test_plans_project_uq" ON "factory_test_plans" USING btree ("company_id","project_id");--> statement-breakpoint
CREATE INDEX "factory_test_plans_approval_idx" ON "factory_test_plans" USING btree ("approval_id");--> statement-breakpoint
CREATE INDEX "factory_test_results_test_case_idx" ON "factory_test_results" USING btree ("test_case_id","created_at");--> statement-breakpoint
CREATE INDEX "factory_test_results_project_idx" ON "factory_test_results" USING btree ("company_id","project_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "factory_test_results_source_key_uq" ON "factory_test_results" USING btree ("company_id","source_key");--> statement-breakpoint
ALTER TABLE "factory_generation_jobs" ADD CONSTRAINT "factory_generation_jobs_kind_check" CHECK ("factory_generation_jobs"."kind" in ('intake_spec', 'sdlc_docs', 'test_plan'));