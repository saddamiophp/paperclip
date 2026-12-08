CREATE TABLE "factory_workflows" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "company_id" uuid NOT NULL REFERENCES "companies"("id") ON DELETE CASCADE,
  "name" text NOT NULL,
  "description" text,
  "status" text DEFAULT 'draft' NOT NULL,
  "current_version" integer DEFAULT 1 NOT NULL,
  "created_by_user_id" text,
  "updated_by_user_id" text,
  "created_at" timestamptz DEFAULT now() NOT NULL,
  "updated_at" timestamptz DEFAULT now() NOT NULL,
  CONSTRAINT "factory_workflows_status_check" CHECK ("factory_workflows"."status" in ('draft', 'active', 'archived')),
  CONSTRAINT "factory_workflows_version_check" CHECK ("factory_workflows"."current_version" >= 1)
);--> statement-breakpoint
CREATE UNIQUE INDEX "factory_workflows_company_id_uq" ON "factory_workflows" USING btree ("company_id", "id");--> statement-breakpoint
CREATE INDEX "factory_workflows_company_idx" ON "factory_workflows" USING btree ("company_id", "updated_at");--> statement-breakpoint
CREATE TABLE "factory_workflow_versions" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "company_id" uuid NOT NULL REFERENCES "companies"("id") ON DELETE CASCADE,
  "workflow_id" uuid NOT NULL,
  "version" integer NOT NULL,
  "schema_version" integer NOT NULL,
  "definition" jsonb NOT NULL,
  "created_by_user_id" text,
  "created_at" timestamptz DEFAULT now() NOT NULL,
  CONSTRAINT "factory_workflow_versions_version_check" CHECK ("factory_workflow_versions"."version" >= 1),
  CONSTRAINT "factory_workflow_versions_schema_version_check" CHECK ("factory_workflow_versions"."schema_version" >= 1),
  CONSTRAINT "factory_workflow_versions_workflow_fk" FOREIGN KEY ("company_id", "workflow_id")
    REFERENCES "factory_workflows"("company_id", "id") ON DELETE CASCADE
);--> statement-breakpoint
CREATE UNIQUE INDEX "factory_workflow_versions_workflow_version_uq" ON "factory_workflow_versions" USING btree ("workflow_id", "version");--> statement-breakpoint
CREATE INDEX "factory_workflow_versions_company_workflow_idx" ON "factory_workflow_versions" USING btree ("company_id", "workflow_id", "version");
