-- An asset belongs to a project or to a task. Attaching a project asset to a task no longer exists.
ALTER TABLE "project_assets" ALTER COLUMN "project_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "project_assets" ADD COLUMN "task_id" uuid;--> statement-breakpoint
ALTER TABLE "project_assets" ADD CONSTRAINT "project_assets_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
-- The task sheet added an asset in two requests, so the audit log is the only record of that origin:
-- an attachment within 60 seconds of the link's creation, by the same user, means "added from the
-- task". Links on several tasks and project covers stay on their project; every other attachment is
-- dropped with the table.
UPDATE "project_assets" AS "link"
SET "task_id" = "owner"."task_id", "project_id" = NULL
FROM (
  SELECT "link_id", min("task_id"::text)::uuid AS "task_id"
  FROM "task_assets"
  GROUP BY "link_id"
  HAVING count(*) = 1
) AS "owner"
WHERE "link"."id" = "owner"."link_id"
  AND NOT EXISTS (SELECT 1 FROM "projects" WHERE "projects"."cover_link_id" = "link"."id")
  AND EXISTS (
    SELECT 1
    FROM "audit_log" AS "added"
    JOIN "audit_log" AS "attached"
      ON "attached"."actor_id" = "added"."actor_id"
      AND "attached"."action" = 'task.attach'
      AND "attached"."resource_id" = "owner"."task_id"
      AND "attached"."meta"->'ids' @> jsonb_build_array("link"."id"::text)
      AND "attached"."created_at" BETWEEN "added"."created_at" AND "added"."created_at" + interval '60 seconds'
    WHERE "added"."action" = 'asset.link' AND "added"."resource_id" = "link"."id"
  );--> statement-breakpoint
DROP TABLE "task_assets" CASCADE;--> statement-breakpoint
CREATE UNIQUE INDEX "project_assets_task_asset_unique" ON "project_assets" USING btree ("task_id","asset_id");--> statement-breakpoint
ALTER TABLE "project_assets" ADD CONSTRAINT "project_assets_one_owner" CHECK (num_nonnulls("project_assets"."project_id", "project_assets"."task_id") = 1);
