CREATE TABLE "notification_preferences" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"push_enabled" boolean DEFAULT false NOT NULL,
	"enabled_since" timestamp with time zone,
	"generation" uuid DEFAULT gen_random_uuid() NOT NULL,
	"revision" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "notification_preferences_revision_range" CHECK ("notification_preferences"."revision" >= 0),
	CONSTRAINT "notification_preferences_enabled_since_matches_switch" CHECK ("notification_preferences"."push_enabled" = ("notification_preferences"."enabled_since" is not null))
);
--> statement-breakpoint
CREATE TABLE "notification_type_preferences" (
	"user_id" uuid NOT NULL,
	"type" "notification_type" NOT NULL,
	"enabled" boolean NOT NULL,
	"enabled_since" timestamp with time zone,
	"generation" uuid DEFAULT gen_random_uuid() NOT NULL,
	CONSTRAINT "notification_type_preferences_user_id_type_pk" PRIMARY KEY("user_id","type"),
	CONSTRAINT "notification_type_preferences_enabled_since_matches_switch" CHECK ("notification_type_preferences"."enabled" = ("notification_type_preferences"."enabled_since" is not null))
);
--> statement-breakpoint
CREATE TABLE "push_deliveries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"notification_id" uuid NOT NULL,
	"subscription_id" uuid NOT NULL,
	"origin" text NOT NULL,
	"channel_generation" uuid NOT NULL,
	"type_generation" uuid NOT NULL,
	"binding_id" uuid NOT NULL,
	"state" text DEFAULT 'pending' NOT NULL,
	"attempts" smallint DEFAULT 0 NOT NULL,
	"next_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"lease_token" uuid,
	"lease_until" timestamp with time zone,
	"accepted_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"outcome" text,
	CONSTRAINT "push_deliveries_notification_binding_unique" UNIQUE("notification_id","subscription_id","binding_id"),
	CONSTRAINT "push_deliveries_state_allowed" CHECK ("push_deliveries"."state" in ('pending', 'leased', 'accepted', 'cancelled', 'expired', 'failed')),
	CONSTRAINT "push_deliveries_outcome_allowed" CHECK ("push_deliveries"."outcome" is null or "push_deliveries"."outcome" in ('accepted', 'disabled', 'unreadable', 'read', 'revoked', 'expired', 'provider_gone', 'rate_limited', 'provider_error', 'network', 'invalid_payload', 'credentials')),
	CONSTRAINT "push_deliveries_attempts_range" CHECK ("push_deliveries"."attempts" between 0 and 5),
	CONSTRAINT "push_deliveries_lease_matches_state" CHECK (num_nonnulls("push_deliveries"."lease_token", "push_deliveries"."lease_until") in (0, 2) and ("push_deliveries"."state" = 'leased') = ("push_deliveries"."lease_token" is not null)),
	CONSTRAINT "push_deliveries_origin_length" CHECK (char_length("push_deliveries"."origin") between 1 and 2048)
);
--> statement-breakpoint
CREATE TABLE "push_subscriptions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"origin" text NOT NULL,
	"session_id" text,
	"endpoint_hash" text NOT NULL,
	"endpoint" text,
	"p256dh" text,
	"auth" text,
	"key_id" text NOT NULL,
	"binding_id" uuid NOT NULL,
	"label" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"enabled_since" timestamp with time zone DEFAULT now() NOT NULL,
	"last_confirmed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "push_subscriptions_id_user_id_origin_unique" UNIQUE("id","user_id","origin"),
	CONSTRAINT "push_subscriptions_endpoint_hash_format" CHECK ("push_subscriptions"."endpoint_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "push_subscriptions_origin_length" CHECK (char_length("push_subscriptions"."origin") between 1 and 2048),
	CONSTRAINT "push_subscriptions_label_length" CHECK ("push_subscriptions"."label" is null or char_length("push_subscriptions"."label") between 1 and 80),
	CONSTRAINT "push_subscriptions_live_material_required" CHECK ("push_subscriptions"."revoked_at" is not null or ("push_subscriptions"."endpoint" is not null and "push_subscriptions"."p256dh" is not null and "push_subscriptions"."auth" is not null))
);
--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_id_user_id_unique" UNIQUE("id","user_id");--> statement-breakpoint
ALTER TABLE "notification_preferences" ADD CONSTRAINT "notification_preferences_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_type_preferences" ADD CONSTRAINT "notification_type_preferences_user_fk" FOREIGN KEY ("user_id") REFERENCES "public"."notification_preferences"("user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "push_deliveries" ADD CONSTRAINT "push_deliveries_notification_owner_fk" FOREIGN KEY ("notification_id","user_id") REFERENCES "public"."notifications"("id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "push_deliveries" ADD CONSTRAINT "push_deliveries_subscription_owner_fk" FOREIGN KEY ("subscription_id","user_id","origin") REFERENCES "public"."push_subscriptions"("id","user_id","origin") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "push_subscriptions" ADD CONSTRAINT "push_subscriptions_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "push_subscriptions" ADD CONSTRAINT "push_subscriptions_user_fk" FOREIGN KEY ("user_id") REFERENCES "public"."notification_preferences"("user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "push_deliveries_pending_idx" ON "push_deliveries" USING btree ("next_at","id") WHERE "push_deliveries"."state" = 'pending';--> statement-breakpoint
CREATE INDEX "push_deliveries_leased_idx" ON "push_deliveries" USING btree ("lease_until","id") WHERE "push_deliveries"."state" = 'leased';--> statement-breakpoint
CREATE INDEX "push_deliveries_user_notification_idx" ON "push_deliveries" USING btree ("user_id","notification_id");--> statement-breakpoint
CREATE UNIQUE INDEX "push_subscriptions_endpoint_hash_unique" ON "push_subscriptions" USING btree ("endpoint_hash");--> statement-breakpoint
CREATE INDEX "push_subscriptions_user_session_idx" ON "push_subscriptions" USING btree ("user_id","session_id");--> statement-breakpoint
