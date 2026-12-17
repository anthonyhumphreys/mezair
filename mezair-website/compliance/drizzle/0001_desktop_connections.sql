CREATE TABLE "desktop_grants" (
	"digest" text PRIMARY KEY NOT NULL,
	"challenge" text NOT NULL,
	"project_id" uuid NOT NULL,
	"workos_user_id" text NOT NULL,
	"workspace_key" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "desktop_tokens" (
	"digest" text PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"workos_user_id" text NOT NULL,
	"workspace_key" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "request_windows" (
	"key" text PRIMARY KEY NOT NULL,
	"count" integer NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "exports" ALTER COLUMN "blob_url" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "desktop_grants" ADD CONSTRAINT "desktop_grants_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "desktop_tokens" ADD CONSTRAINT "desktop_tokens_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "desktop_grants_expiry" ON "desktop_grants" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "desktop_tokens_owner" ON "desktop_tokens" USING btree ("project_id","workos_user_id");--> statement-breakpoint
CREATE INDEX "request_windows_expiry" ON "request_windows" USING btree ("expires_at");