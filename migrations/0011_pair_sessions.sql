ALTER TYPE "public"."session_activity_action" ADD VALUE 'pair_booked';--> statement-breakpoint
ALTER TYPE "public"."session_activity_action" ADD VALUE 'pair_made_solo';--> statement-breakpoint
ALTER TYPE "public"."session_type" ADD VALUE 'BTW_PAIR';--> statement-breakpoint
ALTER TABLE "bookings" ADD COLUMN "practice_minutes" integer;--> statement-breakpoint
ALTER TABLE "bookings" ADD COLUMN "observation_minutes" integer;--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "pair_lesson_minutes" integer DEFAULT 120 NOT NULL;