-- Private teams use a reserved stored name; the web shows a translated label.
UPDATE "teams" SET "name" = '__private__' WHERE "owner_id" IS NOT NULL;--> statement-breakpoint
CREATE OR REPLACE FUNCTION "create_private_team"() RETURNS trigger AS $$
DECLARE
  team_id uuid;
BEGIN
  INSERT INTO "teams" ("name", "owner_id") VALUES ('__private__', NEW."id") RETURNING "id" INTO team_id;
  INSERT INTO "team_members" ("team_id", "user_id") VALUES (team_id, NEW."id");
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
