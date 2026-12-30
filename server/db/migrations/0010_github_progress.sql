CREATE TABLE "feature_pulls" (
	"org_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"feature_id" uuid NOT NULL,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "feature_pulls_org_id_number_pk" PRIMARY KEY("org_id","number"),
	CONSTRAINT "feature_pull_number_chk" CHECK ("feature_pulls"."number" > 0)
);
--> statement-breakpoint
ALTER TABLE "organizations" ADD COLUMN "github_repo" text;--> statement-breakpoint
ALTER TABLE "feature_pulls" ADD CONSTRAINT "feature_pulls_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feature_pulls" ADD CONSTRAINT "feature_pulls_feature_id_features_id_fk" FOREIGN KEY ("feature_id") REFERENCES "public"."features"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feature_pulls" ADD CONSTRAINT "feature_pulls_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "feature_pull_feature_idx" ON "feature_pulls" USING btree ("feature_id");--> statement-breakpoint
-- Same lockdown as 0003: the API roles never reach this table directly.
ALTER TABLE "feature_pulls" ENABLE ROW LEVEL SECURITY;
