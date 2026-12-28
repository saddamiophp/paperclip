CREATE TABLE "factory_releases" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"version" text NOT NULL,
	"notes" text DEFAULT '' NOT NULL,
	"status" text DEFAULT 'in_review' NOT NULL,
	"approval_id" uuid,
	"readiness" jsonb NOT NULL,
	"ready" boolean NOT NULL,
	"override_reason" text,
	"decision_note" text,
	"decided_by_user_id" text,
	"decided_at" timestamp with time zone,
	"requested_by_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "factory_releases_status_check" CHECK ("factory_releases"."status" in ('in_review', 'approved', 'rejected', 'cancelled'))
);
--> statement-breakpoint
ALTER TABLE "factory_releases" ADD CONSTRAINT "factory_releases_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "factory_releases" ADD CONSTRAINT "factory_releases_approval_id_approvals_id_fk" FOREIGN KEY ("approval_id") REFERENCES "public"."approvals"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "factory_releases" ADD CONSTRAINT "factory_releases_project_fk" FOREIGN KEY ("company_id","project_id") REFERENCES "public"."projects"("company_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "factory_releases_project_idx" ON "factory_releases" USING btree ("company_id","project_id","created_at");--> statement-breakpoint
CREATE INDEX "factory_releases_approval_idx" ON "factory_releases" USING btree ("approval_id");--> statement-breakpoint
CREATE UNIQUE INDEX "factory_releases_version_uq" ON "factory_releases" USING btree ("company_id","project_id","version") WHERE "factory_releases"."status" in ('in_review', 'approved');--> statement-breakpoint
CREATE UNIQUE INDEX "factory_releases_in_review_uq" ON "factory_releases" USING btree ("company_id","project_id") WHERE "factory_releases"."status" = 'in_review';