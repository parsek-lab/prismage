CREATE TYPE "public"."grantee_type" AS ENUM('user', 'group');--> statement-breakpoint
CREATE TYPE "public"."item_visibility" AS ENUM('team', 'private');--> statement-breakpoint
CREATE TYPE "public"."resource_type" AS ENUM('project', 'property', 'note', 'task', 'asset_link');--> statement-breakpoint
CREATE TYPE "public"."share_permission" AS ENUM('read', 'write');--> statement-breakpoint
CREATE TABLE "shares" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"resource_type" "resource_type" NOT NULL,
	"resource_id" uuid NOT NULL,
	"grantee_type" "grantee_type" NOT NULL,
	"grantee_id" uuid NOT NULL,
	"permission" "share_permission" NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "shares_resource_grantee_unique" UNIQUE("resource_type","resource_id","grantee_type","grantee_id")
);
--> statement-breakpoint
ALTER TABLE "shares" ADD CONSTRAINT "shares_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "shares_grantee_idx" ON "shares" USING btree ("grantee_type","grantee_id");