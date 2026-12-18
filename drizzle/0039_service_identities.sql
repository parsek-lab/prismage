ALTER TABLE "users" ADD COLUMN "identity_kind" text DEFAULT 'person' NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_identity_kind" CHECK ("users"."identity_kind" in ('person', 'service'));--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_service_identity" CHECK ("users"."identity_kind" = 'person' or (not "users"."is_admin" and "users"."password_hash" is null and "users"."google_sub" is null and "users"."last_login_at" is null and "users"."status" <> 'invited' and "users"."email" ~ '^service-[0-9a-f-]{36}@agents\.invalid$'));--> statement-breakpoint
-- Hand-written below. These guards bind every writer that shares the database, including builds
-- that predate service identities: they must stay through any supported downgrade.
CREATE OR REPLACE FUNCTION "create_private_team"() RETURNS trigger AS $$
DECLARE
  team_id uuid;
BEGIN
  IF NEW."identity_kind" = 'service' THEN
    RETURN NULL;
  END IF;
  INSERT INTO "teams" ("name", "owner_id") VALUES ('__private__', NEW."id") RETURNING "id" INTO team_id;
  INSERT INTO "team_members" ("team_id", "user_id") VALUES (team_id, NEW."id");
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE FUNCTION "users_identity_guard"() RETURNS trigger AS $$
BEGIN
  IF NEW."identity_kind" IS DISTINCT FROM OLD."identity_kind" THEN
    RAISE EXCEPTION 'users.identity_kind is immutable' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD."identity_kind" = 'service' THEN
    IF NEW."email" IS DISTINCT FROM OLD."email" THEN
      RAISE EXCEPTION 'service identity email is immutable' USING ERRCODE = 'check_violation';
    END IF;
    -- Reactivation must never bring back a credential issued before the deactivation.
    IF OLD."status" = 'disabled' AND NEW."status" <> 'disabled' AND EXISTS (
      SELECT 1 FROM "api_tokens"
      WHERE "user_id" = OLD."id" AND "revoked_at" IS NULL AND "expires_at" > now()
    ) THEN
      RAISE EXCEPTION 'revoke service identity tokens before reactivation' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER "users_identity_guard" BEFORE UPDATE ON "users"
  FOR EACH ROW EXECUTE FUNCTION "users_identity_guard"();--> statement-breakpoint
-- TG_ARGV[0] names the owner column; a service identity never owns a session, push
-- subscription, device approval or private team.
CREATE FUNCTION "reject_service_owner"() RETURNS trigger AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM "users"
    WHERE "id" = (to_jsonb(NEW) ->> TG_ARGV[0])::uuid AND "identity_kind" = 'service'
  ) THEN
    RAISE EXCEPTION 'service identities cannot own %', TG_TABLE_NAME USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER "sessions_reject_service" BEFORE INSERT OR UPDATE OF "user_id" ON "sessions"
  FOR EACH ROW EXECUTE FUNCTION "reject_service_owner"('user_id');--> statement-breakpoint
CREATE TRIGGER "push_subscriptions_reject_service" BEFORE INSERT OR UPDATE OF "user_id" ON "push_subscriptions"
  FOR EACH ROW EXECUTE FUNCTION "reject_service_owner"('user_id');--> statement-breakpoint
CREATE TRIGGER "cli_device_requests_reject_service" BEFORE INSERT OR UPDATE OF "user_id" ON "cli_device_requests"
  FOR EACH ROW EXECUTE FUNCTION "reject_service_owner"('user_id');--> statement-breakpoint
CREATE TRIGGER "teams_reject_service" BEFORE INSERT OR UPDATE OF "owner_id" ON "teams"
  FOR EACH ROW EXECUTE FUNCTION "reject_service_owner"('owner_id');--> statement-breakpoint
CREATE FUNCTION "api_tokens_service_guard"() RETURNS trigger AS $$
DECLARE
  owner_status text;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW."user_id" IS DISTINCT FROM OLD."user_id" THEN
    RAISE EXCEPTION 'api_tokens.user_id is immutable' USING ERRCODE = 'check_violation';
  END IF;
  -- On insert, FOR SHARE waits for a concurrent disable to commit, then sees its status. Updates
  -- skip the lock: they already hold the token row, which a disable may be waiting for.
  IF TG_OP = 'INSERT' THEN
    SELECT "status"::text INTO owner_status FROM "users"
      WHERE "id" = NEW."user_id" AND "identity_kind" = 'service' FOR SHARE;
  ELSE
    SELECT "status"::text INTO owner_status FROM "users"
      WHERE "id" = NEW."user_id" AND "identity_kind" = 'service';
  END IF;
  IF NOT FOUND THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND OLD."revoked_at" IS NOT NULL AND NEW."revoked_at" IS NULL THEN
    RAISE EXCEPTION 'revoked tokens stay revoked' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."expires_at" > now() + interval '366 days' THEN
    RAISE EXCEPTION 'service tokens expire within 365 days' USING ERRCODE = 'check_violation';
  END IF;
  IF owner_status <> 'active' AND NEW."revoked_at" IS NULL THEN
    RAISE EXCEPTION 'service identity is not active' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER "api_tokens_service_guard" BEFORE INSERT OR UPDATE ON "api_tokens"
  FOR EACH ROW EXECUTE FUNCTION "api_tokens_service_guard"();
