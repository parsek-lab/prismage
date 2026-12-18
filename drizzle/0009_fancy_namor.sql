ALTER TABLE "projects" DROP CONSTRAINT "projects_owner_id_users_id_fk";
--> statement-breakpoint
DROP INDEX "projects_owner_idx";--> statement-breakpoint
ALTER TABLE "projects" DROP COLUMN "owner_id";