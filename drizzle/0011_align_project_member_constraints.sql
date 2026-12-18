-- Align the inline foreign key names from 0010 with Drizzle's generated metadata.
-- Keep the already-applied migration immutable; this changes no grants or data.
ALTER TABLE project_members RENAME CONSTRAINT project_members_project_id_fkey TO project_members_project_id_projects_id_fk;
--> statement-breakpoint
ALTER TABLE project_members RENAME CONSTRAINT project_members_user_id_fkey TO project_members_user_id_users_id_fk;
