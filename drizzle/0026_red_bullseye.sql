ALTER TYPE "public"."audit_action" ADD VALUE 'task.move' BEFORE 'task.attach';--> statement-breakpoint
ALTER TYPE "public"."audit_action" ADD VALUE 'note.move' BEFORE 'task.attach';--> statement-breakpoint
ALTER TYPE "public"."audit_action" ADD VALUE 'property.move' BEFORE 'task.attach';--> statement-breakpoint
ALTER TYPE "public"."audit_action" ADD VALUE 'asset.move' BEFORE 'task.attach';