DROP INDEX "teams_name_unique";--> statement-breakpoint
ALTER TABLE "teams" ADD COLUMN "owner_id" uuid;--> statement-breakpoint
ALTER TABLE "teams" ADD CONSTRAINT "teams_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "teams_name_unique" ON "teams" USING btree (lower("name")) WHERE "teams"."owner_id" is null;--> statement-breakpoint
ALTER TABLE "teams" ADD CONSTRAINT "teams_owner_id_unique" UNIQUE("owner_id");--> statement-breakpoint
-- Every user owns one private team with only themselves in it. A trigger covers every insert path.
CREATE FUNCTION "create_private_team"() RETURNS trigger AS $$
DECLARE
  team_id uuid;
BEGIN
  INSERT INTO "teams" ("name", "owner_id") VALUES ('Private team', NEW."id") RETURNING "id" INTO team_id;
  INSERT INTO "team_members" ("team_id", "user_id") VALUES (team_id, NEW."id");
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER "users_create_private_team" AFTER INSERT ON "users"
FOR EACH ROW EXECUTE FUNCTION "create_private_team"();--> statement-breakpoint
-- Backfill existing users, disabled ones included.
WITH created AS (
  INSERT INTO "teams" ("name", "owner_id") SELECT 'Private team', "id" FROM "users" RETURNING "id", "owner_id"
)
INSERT INTO "team_members" ("team_id", "user_id") SELECT "id", "owner_id" FROM created;
