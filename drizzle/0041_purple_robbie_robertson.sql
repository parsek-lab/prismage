ALTER TABLE "assets" ADD COLUMN "project_id" uuid;--> statement-breakpoint
ALTER TABLE "project_assets" ADD COLUMN "inherited_creator_id" uuid;--> statement-breakpoint
ALTER TABLE "assets" ADD CONSTRAINT "assets_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_assets" ADD CONSTRAINT "project_assets_inherited_creator_id_users_id_fk" FOREIGN KEY ("inherited_creator_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "assets_project_idx" ON "assets" USING btree ("project_id");--> statement-breakpoint
ALTER TABLE "project_assets" ADD CONSTRAINT "project_assets_inherited_creator_project_only" CHECK ("project_assets"."inherited_creator_id" is null or "project_assets"."task_id" is null);