CREATE TYPE "public"."theme_setting" AS ENUM('light', 'dark', 'system');--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "theme" "theme_setting" DEFAULT 'system' NOT NULL;