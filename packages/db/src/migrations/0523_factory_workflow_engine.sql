ALTER TABLE "factory_workflow_executions" ADD COLUMN "outcome" text;--> statement-breakpoint
ALTER TABLE "factory_workflow_executions" ADD CONSTRAINT "factory_workflow_executions_outcome_check" CHECK ("factory_workflow_executions"."outcome" IS NULL OR "factory_workflow_executions"."outcome" IN ('completed', 'rejected', 'failed')) NOT VALID;--> statement-breakpoint
ALTER TABLE "factory_workflow_node_executions" ADD COLUMN "issue_id" uuid;--> statement-breakpoint
ALTER TABLE "factory_workflow_node_executions" ADD COLUMN "next_attempt_at" timestamp with time zone;
