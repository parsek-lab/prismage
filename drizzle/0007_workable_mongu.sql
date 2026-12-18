CREATE TYPE "public"."asset_kind" AS ENUM('file', 'link');--> statement-breakpoint
CREATE TYPE "public"."asset_status" AS ENUM('pending', 'ready');--> statement-breakpoint
CREATE TABLE "assets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" "asset_kind" NOT NULL,
	"status" "asset_status" NOT NULL,
	"name" text NOT NULL,
	"blob_pathname" text,
	"url" text,
	"content_type" text,
	"size_bytes" bigint,
	"uploaded_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "assets_blob_pathname_unique" UNIQUE("blob_pathname"),
	CONSTRAINT "assets_name_length" CHECK (char_length("assets"."name") between 1 and 255),
	CONSTRAINT "assets_url_length" CHECK (char_length("assets"."url") <= 2048),
	CONSTRAINT "assets_kind_fields" CHECK (("assets"."kind" = 'file' and "assets"."blob_pathname" is not null and "assets"."url" is null) or ("assets"."kind" = 'link' and "assets"."url" is not null and "assets"."blob_pathname" is null and "assets"."status" = 'ready')),
	CONSTRAINT "assets_size_nonnegative" CHECK ("assets"."size_bytes" >= 0)
);
--> statement-breakpoint
CREATE TABLE "project_assets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"asset_id" uuid NOT NULL,
	"visibility" "item_visibility" DEFAULT 'team' NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "settings" (
	"key" text PRIMARY KEY NOT NULL,
	"value" jsonb NOT NULL
);
--> statement-breakpoint
ALTER TABLE "assets" ADD CONSTRAINT "assets_uploaded_by_users_id_fk" FOREIGN KEY ("uploaded_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_assets" ADD CONSTRAINT "project_assets_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_assets" ADD CONSTRAINT "project_assets_asset_id_assets_id_fk" FOREIGN KEY ("asset_id") REFERENCES "public"."assets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_assets" ADD CONSTRAINT "project_assets_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "assets_uploaded_by_idx" ON "assets" USING btree ("uploaded_by");--> statement-breakpoint
CREATE UNIQUE INDEX "project_assets_project_asset_unique" ON "project_assets" USING btree ("project_id","asset_id");--> statement-breakpoint
CREATE INDEX "project_assets_asset_idx" ON "project_assets" USING btree ("asset_id");--> statement-breakpoint
INSERT INTO "settings" ("key", "value") VALUES ('upload', '{"maxBytes":104857600,"allowedTypes":["application/pdf","image/png","image/jpeg","image/gif","image/webp","image/svg+xml","text/markdown","application/zip","video/mp4"]}'::jsonb);