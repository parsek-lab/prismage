CREATE TABLE "properties" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"key" text NOT NULL,
	"value" text NOT NULL,
	"tags" text[] DEFAULT '{}'::text[] NOT NULL,
	"visibility" "item_visibility" DEFAULT 'team' NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "properties_key_length" CHECK (char_length("properties"."key") between 1 and 100),
	CONSTRAINT "properties_value_length" CHECK (char_length("properties"."value") between 1 and 4000),
	CONSTRAINT "properties_tags_count" CHECK (cardinality("properties"."tags") <= 20)
);
--> statement-breakpoint
ALTER TABLE "properties" ADD CONSTRAINT "properties_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "properties" ADD CONSTRAINT "properties_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "properties_project_key_idx" ON "properties" USING btree ("project_id","key");--> statement-breakpoint
CREATE INDEX "properties_tags_idx" ON "properties" USING gin ("tags");