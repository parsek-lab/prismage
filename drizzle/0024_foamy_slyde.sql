ALTER TABLE "notes" DROP CONSTRAINT "notes_task_id_tasks_id_fk";
--> statement-breakpoint
ALTER TABLE "notes" ALTER COLUMN "project_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "notes" ADD CONSTRAINT "notes_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
UPDATE "notes" SET "project_id" = NULL WHERE "task_id" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "notes" ADD CONSTRAINT "notes_one_owner" CHECK (num_nonnulls("notes"."project_id", "notes"."task_id") = 1);