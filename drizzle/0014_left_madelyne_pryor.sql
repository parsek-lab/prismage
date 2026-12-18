-- HAND-WRITTEN DATA MIGRATION: preserve when regenerating migrations during merge.
-- Tasks and project asset links intentionally become public within their projects.
DELETE FROM "shares" WHERE "resource_type" IN ('task', 'asset_link');
--> statement-breakpoint
ALTER TYPE "public"."audit_action" ADD VALUE 'task.subscribe' BEFORE 'settings.update';--> statement-breakpoint
ALTER TYPE "public"."audit_action" ADD VALUE 'task.unsubscribe' BEFORE 'settings.update';--> statement-breakpoint
ALTER TYPE "public"."notification_type" ADD VALUE 'task_status_changed';--> statement-breakpoint
CREATE TABLE "task_subscribers" (
	"task_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "task_subscribers_task_id_user_id_pk" PRIMARY KEY("task_id","user_id")
);
--> statement-breakpoint
ALTER TABLE "shares" DROP CONSTRAINT "shares_items_only";--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "payload" jsonb;--> statement-breakpoint
ALTER TABLE "task_subscribers" ADD CONSTRAINT "task_subscribers_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_subscribers" ADD CONSTRAINT "task_subscribers_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_assets" DROP COLUMN "visibility";--> statement-breakpoint
ALTER TABLE "tasks" DROP COLUMN "visibility";--> statement-breakpoint
ALTER TABLE "shares" ADD CONSTRAINT "shares_items_only" CHECK ("shares"."resource_type" in ('property', 'note'));
--> statement-breakpoint
-- HAND-WRITTEN DATA MIGRATION: preserve creator and current-assignee subscriptions for existing tasks.
INSERT INTO "task_subscribers" ("task_id", "user_id")
SELECT "id", "created_by" FROM "tasks"
UNION
SELECT "id", "assignee_id" FROM "tasks" WHERE "assignee_id" IS NOT NULL
ON CONFLICT DO NOTHING;