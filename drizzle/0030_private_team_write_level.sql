-- A private team has one member and is always editable: lift existing read grants to write.
UPDATE "project_teams" SET "level" = 'write'
WHERE "level" = 'read' AND "team_id" IN (SELECT "id" FROM "teams" WHERE "owner_id" IS NOT NULL);--> statement-breakpoint
UPDATE "item_teams" SET "level" = 'write'
WHERE "level" = 'read' AND "team_id" IN (SELECT "id" FROM "teams" WHERE "owner_id" IS NOT NULL);
