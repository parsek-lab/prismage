CREATE TYPE "public"."team_level" AS ENUM('read', 'write');--> statement-breakpoint
CREATE TABLE "item_teams" (
	"resource_type" "resource_type" NOT NULL,
	"resource_id" uuid NOT NULL,
	"team_id" uuid NOT NULL,
	"level" "team_level" NOT NULL,
	CONSTRAINT "item_teams_resource_type_resource_id_team_id_pk" PRIMARY KEY("resource_type","resource_id","team_id"),
	CONSTRAINT "item_teams_items_only" CHECK ("item_teams"."resource_type" <> 'project')
);
--> statement-breakpoint
CREATE TABLE "project_teams" (
	"project_id" uuid NOT NULL,
	"team_id" uuid NOT NULL,
	"level" "team_level" NOT NULL,
	CONSTRAINT "project_teams_project_id_team_id_pk" PRIMARY KEY("project_id","team_id")
);
--> statement-breakpoint
CREATE TABLE "team_members" (
	"team_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	CONSTRAINT "team_members_team_id_user_id_pk" PRIMARY KEY("team_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "teams" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "teams_name_length" CHECK (char_length("teams"."name") between 1 and 100)
);
--> statement-breakpoint
DROP TABLE "project_members" CASCADE;--> statement-breakpoint
DROP TABLE "shares" CASCADE;--> statement-breakpoint
ALTER TABLE "audit_log" ALTER COLUMN "action" SET DATA TYPE text;--> statement-breakpoint
DROP TYPE "public"."audit_action";--> statement-breakpoint
CREATE TYPE "public"."audit_action" AS ENUM('auth.login', 'auth.logout', 'auth.token_create', 'auth.token_revoke', 'auth.device_approve', 'user.invite', 'user.update', 'user.admin_change', 'user.disable', 'user.enable', 'project.create', 'project.update', 'project.delete', 'project.teams', 'project.admin_list', 'item.teams', 'team.create', 'team.update', 'team.delete', 'team.members', 'asset.upload', 'asset.link', 'asset.unlink', 'asset.delete', 'asset.update', 'task.attach', 'task.detach', 'task.subscribe', 'task.unsubscribe', 'settings.update', 'user.role_change', 'project.members', 'share.update', 'group.create', 'group.update', 'group.delete', 'group.members');--> statement-breakpoint
ALTER TABLE "audit_log" ALTER COLUMN "action" SET DATA TYPE "public"."audit_action" USING "action"::"public"."audit_action";--> statement-breakpoint
ALTER TABLE "project_assets" ADD COLUMN "team_override" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "properties" ADD COLUMN "team_override" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "notes" ADD COLUMN "team_override" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "team_override" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "item_teams" ADD CONSTRAINT "item_teams_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_teams" ADD CONSTRAINT "project_teams_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_teams" ADD CONSTRAINT "project_teams_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_members" ADD CONSTRAINT "team_members_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_members" ADD CONSTRAINT "team_members_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "item_teams_team_idx" ON "item_teams" USING btree ("team_id");--> statement-breakpoint
CREATE INDEX "project_teams_team_idx" ON "project_teams" USING btree ("team_id");--> statement-breakpoint
CREATE INDEX "team_members_user_idx" ON "team_members" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "teams_name_unique" ON "teams" USING btree (lower("name"));--> statement-breakpoint
ALTER TABLE "notes" DROP COLUMN "visibility";--> statement-breakpoint
DROP TYPE "public"."item_visibility";--> statement-breakpoint
DROP TYPE "public"."project_member_level";--> statement-breakpoint
DROP TYPE "public"."share_permission";--> statement-breakpoint
-- HAND-WRITTEN (docs/specs/16-teams.md, Migration): keep this block when regenerating.
INSERT INTO "teams" ("name") VALUES ('Terotero'), ('Robots');--> statement-breakpoint
-- HAND-WRITTEN: every person joins Terotero, every agent joins Robots.
INSERT INTO "team_members" ("team_id", "user_id")
SELECT t."id", u."id"
FROM "users" u
INNER JOIN "teams" t ON t."name" = CASE WHEN u."is_agent" THEN 'Robots' ELSE 'Terotero' END;--> statement-breakpoint
-- HAND-WRITTEN: Terotero gets write on every project, including projects with no members.
INSERT INTO "project_teams" ("project_id", "team_id", "level")
SELECT p."id", t."id", 'write'
FROM "projects" p
INNER JOIN "teams" t ON t."name" = 'Terotero';
