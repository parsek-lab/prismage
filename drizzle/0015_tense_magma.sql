-- HAND-WRITTEN DATA MIGRATION: preserve when regenerating migrations during merge.
-- Properties intentionally become public within their projects; their shares are removed.
DELETE FROM "shares" WHERE "resource_type" = 'property';--> statement-breakpoint
ALTER TABLE "shares" DROP CONSTRAINT "shares_items_only";--> statement-breakpoint
ALTER TABLE "properties" DROP COLUMN "visibility";--> statement-breakpoint
ALTER TABLE "shares" ADD CONSTRAINT "shares_items_only" CHECK ("shares"."resource_type" = 'note');