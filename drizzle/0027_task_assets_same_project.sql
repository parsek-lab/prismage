-- A task can only link assets of its own project; the assets themselves stay.
DELETE FROM "task_assets"
USING "tasks", "project_assets"
WHERE "tasks"."id" = "task_assets"."task_id"
  AND "project_assets"."id" = "task_assets"."link_id"
  AND "project_assets"."project_id" <> "tasks"."project_id";
