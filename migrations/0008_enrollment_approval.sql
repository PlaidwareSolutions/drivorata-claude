ALTER TYPE "public"."enrollment_status" ADD VALUE 'awaiting_approval';--> statement-breakpoint
ALTER TABLE "enrollments" ADD COLUMN "approved_at" timestamp;--> statement-breakpoint
ALTER TABLE "enrollments" ADD COLUMN "approved_by_user_id" varchar;--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "require_enrollment_approval" boolean DEFAULT false NOT NULL;