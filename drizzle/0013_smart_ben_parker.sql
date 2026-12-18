ALTER TYPE "public"."audit_action" ADD VALUE 'task.attach' BEFORE 'settings.update';--> statement-breakpoint
ALTER TYPE "public"."audit_action" ADD VALUE 'task.detach' BEFORE 'settings.update';--> statement-breakpoint
CREATE TABLE "task_assets" (
	"task_id" uuid NOT NULL,
	"link_id" uuid NOT NULL,
	CONSTRAINT "task_assets_task_id_link_id_pk" PRIMARY KEY("task_id","link_id")
);
--> statement-breakpoint
ALTER TABLE "notes" ADD COLUMN "task_id" uuid;--> statement-breakpoint
ALTER TABLE "task_assets" ADD CONSTRAINT "task_assets_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_assets" ADD CONSTRAINT "task_assets_link_id_project_assets_id_fk" FOREIGN KEY ("link_id") REFERENCES "public"."project_assets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "task_assets_link_idx" ON "task_assets" USING btree ("link_id");--> statement-breakpoint
ALTER TABLE "notes" ADD CONSTRAINT "notes_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "notes_task_idx" ON "notes" USING btree ("task_id");