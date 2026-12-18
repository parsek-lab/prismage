ALTER TABLE "tasks" ADD COLUMN "duration_minutes" integer;--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_duration_range" CHECK ("tasks"."duration_minutes" between 1 and 100000);