CREATE TYPE "public"."promotion_discount_type" AS ENUM('NONE', 'PERCENT', 'FIXED');--> statement-breakpoint
ALTER TABLE "cart_items" ADD COLUMN "promotion_id" integer;--> statement-breakpoint
ALTER TABLE "cart_items" ADD COLUMN "discount_cents" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "carts" ADD COLUMN "promo_code" varchar(40);--> statement-breakpoint
ALTER TABLE "enrollments" ADD COLUMN "promotion_id" integer;--> statement-breakpoint
ALTER TABLE "enrollments" ADD COLUMN "discount_cents" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "promotion_id" integer;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "discount_cents" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "promotions" ADD COLUMN "discount_type" "promotion_discount_type" DEFAULT 'NONE' NOT NULL;--> statement-breakpoint
ALTER TABLE "promotions" ADD COLUMN "discount_value" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "promotions" ADD COLUMN "code" varchar(40);--> statement-breakpoint
ALTER TABLE "promotions" ADD COLUMN "applies_to_package_ids" jsonb;--> statement-breakpoint
ALTER TABLE "promotions" ADD COLUMN "max_redemptions" integer;