ALTER TABLE "tenants" ADD COLUMN "simple_mode" boolean DEFAULT true NOT NULL;--> statement-breakpoint
-- A6: schools that already exist keep every feature showing.
UPDATE "tenants" SET "simple_mode" = false;
