CREATE TABLE "factory_project_intakes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"questionnaire_version" integer NOT NULL,
	"answers" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"submitted_at" timestamp with time zone,
	"submitted_by_user_id" text,
	"updated_by_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "factory_project_intakes_status_check" CHECK ("factory_project_intakes"."status" in ('draft', 'submitted'))
);
--> statement-breakpoint
CREATE TABLE "factory_project_specs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"next_requirement_number" integer DEFAULT 1 NOT NULL,
	"approval_id" uuid,
	"review_note" text,
	"baseline_version" integer DEFAULT 0 NOT NULL,
	"approved_baseline" jsonb,
	"approved_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "factory_project_specs_status_check" CHECK ("factory_project_specs"."status" in ('draft', 'in_review', 'approved', 'changes_requested')),
	CONSTRAINT "factory_project_specs_number_check" CHECK ("factory_project_specs"."next_requirement_number" >= 1)
);
--> statement-breakpoint
CREATE TABLE "factory_requirements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"key" text NOT NULL,
	"title" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"kind" text DEFAULT 'functional' NOT NULL,
	"priority" text DEFAULT 'should' NOT NULL,
	"acceptance_criteria" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"created_by_user_id" text,
	"updated_by_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "factory_requirements_kind_check" CHECK ("factory_requirements"."kind" in ('functional', 'non_functional', 'constraint')),
	CONSTRAINT "factory_requirements_priority_check" CHECK ("factory_requirements"."priority" in ('must', 'should', 'could', 'wont')),
	CONSTRAINT "factory_requirements_status_check" CHECK ("factory_requirements"."status" in ('draft', 'approved')),
	CONSTRAINT "factory_requirements_number_check" CHECK ("factory_requirements"."number" >= 1)
);
--> statement-breakpoint
ALTER TABLE "factory_project_intakes" ADD CONSTRAINT "factory_project_intakes_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "factory_project_intakes" ADD CONSTRAINT "factory_project_intakes_project_fk" FOREIGN KEY ("company_id","project_id") REFERENCES "public"."projects"("company_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "factory_project_specs" ADD CONSTRAINT "factory_project_specs_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "factory_project_specs" ADD CONSTRAINT "factory_project_specs_approval_id_approvals_id_fk" FOREIGN KEY ("approval_id") REFERENCES "public"."approvals"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "factory_project_specs" ADD CONSTRAINT "factory_project_specs_project_fk" FOREIGN KEY ("company_id","project_id") REFERENCES "public"."projects"("company_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "factory_requirements" ADD CONSTRAINT "factory_requirements_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "factory_requirements" ADD CONSTRAINT "factory_requirements_project_fk" FOREIGN KEY ("company_id","project_id") REFERENCES "public"."projects"("company_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "factory_project_intakes_project_uq" ON "factory_project_intakes" USING btree ("company_id","project_id");--> statement-breakpoint
CREATE UNIQUE INDEX "factory_project_specs_project_uq" ON "factory_project_specs" USING btree ("company_id","project_id");--> statement-breakpoint
CREATE INDEX "factory_project_specs_approval_idx" ON "factory_project_specs" USING btree ("approval_id");--> statement-breakpoint
CREATE UNIQUE INDEX "factory_requirements_project_number_uq" ON "factory_requirements" USING btree ("company_id","project_id","number");