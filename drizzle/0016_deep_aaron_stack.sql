ALTER TYPE "public"."audit_action" ADD VALUE 'asset.update' BEFORE 'task.attach';--> statement-breakpoint
ALTER TABLE "project_assets" ADD COLUMN "tags" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
CREATE INDEX "project_assets_tags_idx" ON "project_assets" USING gin ("tags");--> statement-breakpoint
ALTER TABLE "project_assets" ADD CONSTRAINT "project_assets_tags_count" CHECK (cardinality("project_assets"."tags") <= 20);