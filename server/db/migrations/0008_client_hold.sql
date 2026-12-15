ALTER TABLE "clients" ADD COLUMN "on_hold_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "clients" ADD COLUMN "hold_reason" text;--> statement-breakpoint
ALTER TABLE "clients" ADD COLUMN "hold_until" date;--> statement-breakpoint
ALTER TABLE "clients" ADD COLUMN "hold_by" text;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "held_from_status" text;--> statement-breakpoint
ALTER TABLE "clients" ADD CONSTRAINT "clients_hold_by_user_id_fk" FOREIGN KEY ("hold_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "clients" ADD CONSTRAINT "client_hold_chk" CHECK ("clients"."on_hold_at" is not null or ("clients"."hold_reason" is null and "clients"."hold_until" is null and "clients"."hold_by" is null));--> statement-breakpoint
ALTER TABLE "clients" ADD CONSTRAINT "client_hold_reason_chk" CHECK ("clients"."hold_reason" is null or char_length("clients"."hold_reason") <= 300);--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "project_held_from_chk" CHECK ("projects"."held_from_status" is null or ("projects"."held_from_status" in ('planned', 'active') and "projects"."status" = 'on_hold'));