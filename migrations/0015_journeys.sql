ALTER TABLE "enrollments" ADD COLUMN "journey_overrides" jsonb;--> statement-breakpoint
ALTER TABLE "enrollments" ADD COLUMN "journey_steps_done" jsonb;--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "journey_config" jsonb;--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "journey_emails" boolean DEFAULT false NOT NULL;