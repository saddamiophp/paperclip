CREATE TABLE "factory_workflow_executions" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "company_id" uuid NOT NULL REFERENCES "companies"("id") ON DELETE CASCADE,
  "workflow_id" uuid NOT NULL,
  "workflow_version" integer NOT NULL,
  "definition" jsonb NOT NULL,
  "status" text DEFAULT 'queued' NOT NULL,
  "trigger_payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "current_node_id" text,
  "idempotency_key" text,
  "created_by_user_id" text,
  "started_at" timestamptz,
  "finished_at" timestamptz,
  "error" text,
  "created_at" timestamptz DEFAULT now() NOT NULL,
  "updated_at" timestamptz DEFAULT now() NOT NULL,
  CONSTRAINT "factory_workflow_executions_workflow_fk" FOREIGN KEY ("company_id", "workflow_id")
    REFERENCES "factory_workflows"("company_id", "id") ON DELETE CASCADE,
  CONSTRAINT "factory_workflow_executions_version_check" CHECK ("workflow_version" >= 1),
  CONSTRAINT "factory_workflow_executions_status_check" CHECK ("status" IN ('queued', 'running', 'waiting_approval', 'completed', 'failed', 'cancelled'))
);--> statement-breakpoint
CREATE INDEX "factory_workflow_executions_company_workflow_idx" ON "factory_workflow_executions" USING btree ("company_id", "workflow_id", "created_at");--> statement-breakpoint
CREATE INDEX "factory_workflow_executions_company_status_idx" ON "factory_workflow_executions" USING btree ("company_id", "status", "created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "factory_workflow_executions_company_id_uq" ON "factory_workflow_executions" USING btree ("company_id", "id");--> statement-breakpoint
CREATE UNIQUE INDEX "factory_workflow_executions_idempotency_uq" ON "factory_workflow_executions" USING btree ("company_id", "idempotency_key") WHERE "idempotency_key" IS NOT NULL;--> statement-breakpoint
CREATE TABLE "factory_workflow_node_executions" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "company_id" uuid NOT NULL REFERENCES "companies"("id") ON DELETE CASCADE,
  "execution_id" uuid NOT NULL,
  "node_id" text NOT NULL,
  "node_type" text NOT NULL,
  "status" text DEFAULT 'pending' NOT NULL,
  "attempt" integer DEFAULT 0 NOT NULL,
  "input" jsonb,
  "output" jsonb,
  "approval_id" uuid,
  "started_at" timestamptz,
  "finished_at" timestamptz,
  "error" text,
  "created_at" timestamptz DEFAULT now() NOT NULL,
  "updated_at" timestamptz DEFAULT now() NOT NULL,
  CONSTRAINT "factory_workflow_node_executions_execution_fk" FOREIGN KEY ("company_id", "execution_id")
    REFERENCES "factory_workflow_executions"("company_id", "id") ON DELETE CASCADE,
  CONSTRAINT "factory_workflow_node_executions_attempt_check" CHECK ("attempt" >= 0),
  CONSTRAINT "factory_workflow_node_executions_status_check" CHECK ("status" IN ('pending', 'ready', 'running', 'waiting_approval', 'succeeded', 'failed', 'skipped'))
);--> statement-breakpoint
CREATE UNIQUE INDEX "factory_workflow_node_executions_execution_node_uq" ON "factory_workflow_node_executions" USING btree ("execution_id", "node_id");--> statement-breakpoint
CREATE INDEX "factory_workflow_node_executions_company_execution_idx" ON "factory_workflow_node_executions" USING btree ("company_id", "execution_id");
