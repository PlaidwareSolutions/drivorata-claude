ALTER TABLE "enrollments" ADD COLUMN "permit_issued_at" varchar(10);--> statement-breakpoint
ALTER TABLE "tenant_members" ADD COLUMN "permit_issued_at" varchar(10);--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "road_test_rules" jsonb;