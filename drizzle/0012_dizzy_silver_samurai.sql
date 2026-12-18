-- Preserve existing admin flags before removing the legacy role column.
ALTER TABLE "users" ADD COLUMN "is_admin" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
UPDATE "users" SET "is_admin" = ("role" = 'admin');
--> statement-breakpoint
ALTER TABLE "users" DROP COLUMN "role";
--> statement-breakpoint
DROP TYPE "public"."user_role";
--> statement-breakpoint
-- Keep every membership and its timestamps; management becomes write access.
ALTER TABLE "project_members" ALTER COLUMN "level" SET DATA TYPE text;
--> statement-breakpoint
UPDATE "project_members" SET "level" = 'write' WHERE "level" = 'manage';
--> statement-breakpoint
DROP TYPE "public"."project_member_level";
--> statement-breakpoint
CREATE TYPE "public"."project_member_level" AS ENUM('read', 'write');
--> statement-breakpoint
ALTER TABLE "project_members" ALTER COLUMN "level" SET DATA TYPE "public"."project_member_level" USING "level"::"public"."project_member_level";
--> statement-breakpoint
-- Historical role/group actions remain valid and unchanged, but are read-only in code.
ALTER TYPE "public"."audit_action" ADD VALUE 'user.admin_change';
--> statement-breakpoint
ALTER TYPE "public"."audit_action" ADD VALUE 'project.admin_list';
