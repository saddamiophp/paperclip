-- paperclip:migration-compat online_compatible: only widens the allowed values of factory_generation_jobs.kind, a table added by the unreleased Factory feature; the previous release never writes the new value and the check validates a handful of rows.
CREATE TABLE "factory_security_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"finding_id" uuid NOT NULL,
	"type" text NOT NULL,
	"from_status" text,
	"to_status" text,
	"note" text DEFAULT '' NOT NULL,
	"url" text,
	"source_issue_id" uuid,
	"source_key" text,
	"actor_agent_id" uuid,
	"actor_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "factory_security_events_type_check" CHECK ("factory_security_events"."type" in ('reported', 'reported_again', 'status_changed', 'evidence', 'updated'))
);
--> statement-breakpoint
CREATE TABLE "factory_security_findings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"key" text NOT NULL,
	"title" text NOT NULL,
	"severity" text NOT NULL,
	"category" text DEFAULT 'other' NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"location" text DEFAULT '' NOT NULL,
	"recommendation" text DEFAULT '' NOT NULL,
	"requirement_keys" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"fingerprint" text NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"status_before_review" text,
	"approval_id" uuid,
	"risk_rationale" text,
	"source_issue_id" uuid,
	"reported_by_agent_id" uuid,
	"reported_by_user_id" text,
	"resolved_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "factory_security_findings_severity_check" CHECK ("factory_security_findings"."severity" in ('critical', 'high', 'medium', 'low', 'info')),
	CONSTRAINT "factory_security_findings_category_check" CHECK ("factory_security_findings"."category" in ('injection', 'authentication', 'access_control', 'cryptography', 'data_exposure', 'dependency', 'configuration', 'logging', 'other')),
	CONSTRAINT "factory_security_findings_status_check" CHECK ("factory_security_findings"."status" in ('open', 'in_progress', 'fixed', 'verified', 'risk_review', 'accepted_risk', 'false_positive')),
	CONSTRAINT "factory_security_findings_number_check" CHECK ("factory_security_findings"."number" >= 1)
);
--> statement-breakpoint
CREATE TABLE "factory_security_registers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"next_finding_number" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "factory_security_registers_number_check" CHECK ("factory_security_registers"."next_finding_number" >= 1)
);
--> statement-breakpoint
ALTER TABLE "factory_generation_jobs" DROP CONSTRAINT "factory_generation_jobs_kind_check";--> statement-breakpoint
ALTER TABLE "factory_security_events" ADD CONSTRAINT "factory_security_events_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "factory_security_events" ADD CONSTRAINT "factory_security_events_finding_id_factory_security_findings_id_fk" FOREIGN KEY ("finding_id") REFERENCES "public"."factory_security_findings"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "factory_security_events" ADD CONSTRAINT "factory_security_events_source_issue_id_issues_id_fk" FOREIGN KEY ("source_issue_id") REFERENCES "public"."issues"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "factory_security_events" ADD CONSTRAINT "factory_security_events_actor_agent_id_agents_id_fk" FOREIGN KEY ("actor_agent_id") REFERENCES "public"."agents"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "factory_security_events" ADD CONSTRAINT "factory_security_events_project_fk" FOREIGN KEY ("company_id","project_id") REFERENCES "public"."projects"("company_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "factory_security_findings" ADD CONSTRAINT "factory_security_findings_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "factory_security_findings" ADD CONSTRAINT "factory_security_findings_approval_id_approvals_id_fk" FOREIGN KEY ("approval_id") REFERENCES "public"."approvals"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "factory_security_findings" ADD CONSTRAINT "factory_security_findings_source_issue_id_issues_id_fk" FOREIGN KEY ("source_issue_id") REFERENCES "public"."issues"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "factory_security_findings" ADD CONSTRAINT "factory_security_findings_reported_by_agent_id_agents_id_fk" FOREIGN KEY ("reported_by_agent_id") REFERENCES "public"."agents"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "factory_security_findings" ADD CONSTRAINT "factory_security_findings_project_fk" FOREIGN KEY ("company_id","project_id") REFERENCES "public"."projects"("company_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "factory_security_registers" ADD CONSTRAINT "factory_security_registers_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "factory_security_registers" ADD CONSTRAINT "factory_security_registers_project_fk" FOREIGN KEY ("company_id","project_id") REFERENCES "public"."projects"("company_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "factory_security_events_finding_idx" ON "factory_security_events" USING btree ("finding_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "factory_security_events_source_key_uq" ON "factory_security_events" USING btree ("company_id","source_key");--> statement-breakpoint
CREATE UNIQUE INDEX "factory_security_findings_project_number_uq" ON "factory_security_findings" USING btree ("company_id","project_id","number");--> statement-breakpoint
CREATE UNIQUE INDEX "factory_security_findings_project_key_uq" ON "factory_security_findings" USING btree ("company_id","project_id","key");--> statement-breakpoint
CREATE UNIQUE INDEX "factory_security_findings_fingerprint_uq" ON "factory_security_findings" USING btree ("company_id","project_id","fingerprint");--> statement-breakpoint
CREATE INDEX "factory_security_findings_approval_idx" ON "factory_security_findings" USING btree ("approval_id");--> statement-breakpoint
CREATE INDEX "factory_security_findings_status_idx" ON "factory_security_findings" USING btree ("company_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "factory_security_registers_project_uq" ON "factory_security_registers" USING btree ("company_id","project_id");--> statement-breakpoint
ALTER TABLE "factory_generation_jobs" ADD CONSTRAINT "factory_generation_jobs_kind_check" CHECK ("factory_generation_jobs"."kind" in ('intake_spec', 'sdlc_docs', 'test_plan', 'decisions', 'security_review'));