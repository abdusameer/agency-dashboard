CREATE TABLE "features" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"title" text NOT NULL,
	"details" text DEFAULT '' NOT NULL,
	"kind" text DEFAULT 'feature' NOT NULL,
	"stage" text DEFAULT 'idea' NOT NULL,
	"priority" text DEFAULT 'medium' NOT NULL,
	"owner_id" text,
	"target_date" date,
	"shipped_at" timestamp with time zone,
	"idempotency_key" text,
	"version" integer DEFAULT 1 NOT NULL,
	"created_by" text,
	"updated_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "feature_title_chk" CHECK (char_length("features"."title") between 1 and 160),
	CONSTRAINT "feature_details_chk" CHECK (char_length("features"."details") <= 10000),
	CONSTRAINT "feature_kind_chk" CHECK ("features"."kind" in ('feature', 'improvement', 'bug')),
	CONSTRAINT "feature_stage_chk" CHECK ("features"."stage" in ('idea', 'planned', 'building', 'testing', 'shipped')),
	CONSTRAINT "feature_priority_chk" CHECK ("features"."priority" in ('low', 'medium', 'high')),
	CONSTRAINT "feature_shipped_chk" CHECK (("features"."stage" = 'shipped') = ("features"."shipped_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "feedback" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"body" text NOT NULL,
	"kind" text DEFAULT 'idea' NOT NULL,
	"status" text DEFAULT 'new' NOT NULL,
	"client_id" uuid,
	"feature_id" uuid,
	"idempotency_key" text,
	"version" integer DEFAULT 1 NOT NULL,
	"created_by" text,
	"updated_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "feedback_body_chk" CHECK (char_length("feedback"."body") between 1 and 4000),
	CONSTRAINT "feedback_kind_chk" CHECK ("feedback"."kind" in ('idea', 'problem', 'praise', 'question')),
	CONSTRAINT "feedback_status_chk" CHECK ("feedback"."status" in ('new', 'noted', 'done'))
);
--> statement-breakpoint
ALTER TABLE "deals" DROP CONSTRAINT "deal_service_chk";--> statement-breakpoint
ALTER TABLE "deals" DROP CONSTRAINT "deal_source_chk";--> statement-breakpoint
ALTER TABLE "organizations" ADD COLUMN "kind" text DEFAULT 'agency' NOT NULL;--> statement-breakpoint
ALTER TABLE "organizations" ADD COLUMN "about" text;--> statement-breakpoint
ALTER TABLE "features" ADD CONSTRAINT "features_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "features" ADD CONSTRAINT "features_owner_id_user_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "features" ADD CONSTRAINT "features_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "features" ADD CONSTRAINT "features_updated_by_user_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feedback" ADD CONSTRAINT "feedback_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feedback" ADD CONSTRAINT "feedback_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feedback" ADD CONSTRAINT "feedback_feature_id_features_id_fk" FOREIGN KEY ("feature_id") REFERENCES "public"."features"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feedback" ADD CONSTRAINT "feedback_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feedback" ADD CONSTRAINT "feedback_updated_by_user_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "feature_idempotency_uq" ON "features" USING btree ("org_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "feature_org_stage_idx" ON "features" USING btree ("org_id","stage");--> statement-breakpoint
CREATE UNIQUE INDEX "feedback_idempotency_uq" ON "feedback" USING btree ("org_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "feedback_org_idx" ON "feedback" USING btree ("org_id","created_at");--> statement-breakpoint
CREATE INDEX "feedback_feature_idx" ON "feedback" USING btree ("feature_id");--> statement-breakpoint
CREATE INDEX "feedback_client_idx" ON "feedback" USING btree ("client_id");--> statement-breakpoint
ALTER TABLE "deals" ADD CONSTRAINT "deal_service_chk" CHECK ("deals"."service" in ('website', 'receptionist', 'text_back', 'crm', 'follow_up', 'other', 'user', 'tester', 'creator', 'business', 'investor', 'partner'));--> statement-breakpoint
ALTER TABLE "deals" ADD CONSTRAINT "deal_source_chk" CHECK ("deals"."source" in ('website_audit', 'referral', 'outreach', 'other', 'social', 'in_person'));--> statement-breakpoint
ALTER TABLE "organizations" ADD CONSTRAINT "org_about_chk" CHECK ("organizations"."about" is null or char_length("organizations"."about") <= 300);--> statement-breakpoint
ALTER TABLE "organizations" ADD CONSTRAINT "org_kind_chk" CHECK ("organizations"."kind" in ('agency', 'app'));--> statement-breakpoint
-- Same lockdown as 0003: the API roles never reach these tables directly.
ALTER TABLE "features" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "feedback" ENABLE ROW LEVEL SECURITY;
