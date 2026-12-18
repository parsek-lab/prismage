CREATE TABLE "task_ranks" (
	"user_id" uuid NOT NULL,
	"task_id" uuid NOT NULL,
	"rank" integer NOT NULL,
	CONSTRAINT "task_ranks_user_id_task_id_pk" PRIMARY KEY("user_id","task_id")
);
--> statement-breakpoint
ALTER TABLE "task_ranks" ADD CONSTRAINT "task_ranks_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_ranks" ADD CONSTRAINT "task_ranks_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "task_ranks_task_idx" ON "task_ranks" USING btree ("task_id");