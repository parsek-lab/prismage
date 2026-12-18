-- Preserve historical audit rows verbatim; legacy group labels are read-only.
ALTER TYPE "public"."audit_action" ADD VALUE 'project.members';
--> statement-breakpoint
CREATE TYPE "public"."project_member_level" AS ENUM('read', 'write', 'manage');
--> statement-breakpoint
CREATE TABLE "project_members" (
  "project_id" uuid NOT NULL REFERENCES "projects"("id") ON DELETE CASCADE,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE RESTRICT,
  "level" "project_member_level" NOT NULL,
  "created_at" timestamptz DEFAULT now() NOT NULL,
  CONSTRAINT "project_members_project_id_user_id_pk" PRIMARY KEY ("project_id", "user_id")
);
--> statement-breakpoint
-- Merge every old grant before removing groups or project shares. Higher wins.
INSERT INTO "project_members" ("project_id", "user_id", "level")
SELECT grants.project_id, grants.user_id,
  (CASE max(CASE WHEN u.role = 'guest' THEN least(grants.rank, 2) ELSE grants.rank END)
    WHEN 3 THEN 'manage' WHEN 2 THEN 'write' ELSE 'read' END)::project_member_level
FROM (
  SELECT p.id AS project_id, gm.user_id,
    CASE WHEN u.role = 'guest' THEN 1 ELSE 3 END AS rank
  FROM projects p JOIN group_members gm ON gm.group_id = p.team_group_id
    JOIN users u ON u.id = gm.user_id
  UNION ALL
  SELECT s.resource_id, s.grantee_id, CASE WHEN s.permission = 'write' THEN 2 ELSE 1 END
  FROM shares s WHERE s.resource_type = 'project' AND s.grantee_type = 'user'
  UNION ALL
  SELECT s.resource_id, gm.user_id, CASE WHEN s.permission = 'write' THEN 2 ELSE 1 END
  FROM shares s JOIN group_members gm ON gm.group_id = s.grantee_id
  WHERE s.resource_type = 'project' AND s.grantee_type = 'group'
) grants
JOIN users u ON u.id = grants.user_id
JOIN projects p ON p.id = grants.project_id
GROUP BY grants.project_id, grants.user_id;
--> statement-breakpoint
-- Expand item group shares. An overlapping user grant keeps the stronger permission.
INSERT INTO shares (resource_type, resource_id, grantee_type, grantee_id, permission, created_by, created_at)
SELECT DISTINCT ON (s.resource_type, s.resource_id, gm.user_id)
  s.resource_type, s.resource_id, 'user'::grantee_type, gm.user_id,
  s.permission, s.created_by, s.created_at
FROM shares s JOIN group_members gm ON gm.group_id = s.grantee_id
WHERE s.resource_type <> 'project' AND s.grantee_type = 'group'
ORDER BY s.resource_type, s.resource_id, gm.user_id, s.permission DESC, s.created_at, s.id
ON CONFLICT (resource_type, resource_id, grantee_type, grantee_id)
DO UPDATE SET permission = CASE
  WHEN shares.permission = 'write' OR EXCLUDED.permission = 'write' THEN 'write'::share_permission
  ELSE 'read'::share_permission END;
--> statement-breakpoint
DELETE FROM shares WHERE resource_type = 'project' OR grantee_type = 'group';
--> statement-breakpoint
ALTER TABLE shares DROP CONSTRAINT shares_resource_grantee_unique;
--> statement-breakpoint
DROP INDEX shares_grantee_idx;
--> statement-breakpoint
ALTER TABLE shares DROP COLUMN grantee_type;
--> statement-breakpoint
ALTER TABLE shares ADD CONSTRAINT shares_resource_grantee_unique UNIQUE(resource_type, resource_id, grantee_id);
--> statement-breakpoint
ALTER TABLE shares ADD CONSTRAINT shares_grantee_id_users_id_fk FOREIGN KEY (grantee_id) REFERENCES users(id) ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE shares ADD CONSTRAINT shares_items_only CHECK (resource_type <> 'project');
--> statement-breakpoint
CREATE INDEX shares_grantee_idx ON shares(grantee_id);
--> statement-breakpoint
ALTER TABLE projects DROP COLUMN team_group_id;
--> statement-breakpoint
DROP TABLE group_members;
--> statement-breakpoint
DROP TABLE groups;
--> statement-breakpoint
DROP TYPE grantee_type;
