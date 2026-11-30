CREATE TYPE "public"."enrollment_payment_state" AS ENUM('unpaid', 'partly_paid', 'paid', 'refunded', 'expired');--> statement-breakpoint
CREATE TYPE "public"."enrollment_stage" AS ENUM('applied', 'approved', 'in_progress', 'completed', 'cancelled');--> statement-breakpoint
ALTER TABLE "enrollments" ADD COLUMN "stage" "enrollment_stage" DEFAULT 'applied' NOT NULL;--> statement-breakpoint
ALTER TABLE "enrollments" ADD COLUMN "payment_state" "enrollment_payment_state" DEFAULT 'unpaid' NOT NULL;--> statement-breakpoint
CREATE INDEX "enrollment_tenant_stage" ON "enrollments" USING btree ("tenant_id","stage");--> statement-breakpoint
-- MOD-3: stage and payment_state follow status on every write. A plain cancel
-- keeps the payment state it had; other updates that leave status alone keep
-- both columns as they were, so nothing can set them out of step.
CREATE OR REPLACE FUNCTION "enrollments_derive_state"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW."status"::text IS NOT DISTINCT FROM OLD."status"::text THEN
    NEW."stage" := OLD."stage";
    NEW."payment_state" := OLD."payment_state";
    RETURN NEW;
  END IF;
  CASE NEW."status"::text
    WHEN 'pending', 'pending_payment' THEN NEW."stage" := 'applied'; NEW."payment_state" := 'unpaid';
    WHEN 'awaiting_approval' THEN NEW."stage" := 'applied'; NEW."payment_state" := 'paid';
    WHEN 'confirmed', 'active' THEN NEW."stage" := 'approved'; NEW."payment_state" := 'paid';
    WHEN 'in_progress' THEN NEW."stage" := 'in_progress'; NEW."payment_state" := 'paid';
    WHEN 'completed' THEN NEW."stage" := 'completed'; NEW."payment_state" := 'paid';
    WHEN 'refunded' THEN NEW."stage" := 'cancelled'; NEW."payment_state" := 'refunded';
    WHEN 'expired' THEN NEW."stage" := 'cancelled'; NEW."payment_state" := 'expired';
    WHEN 'cancelled' THEN
      NEW."stage" := 'cancelled';
      NEW."payment_state" := CASE WHEN TG_OP = 'UPDATE' THEN OLD."payment_state" ELSE 'unpaid' END;
  END CASE;
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER "enrollments_derive_state" BEFORE INSERT OR UPDATE ON "enrollments"
  FOR EACH ROW EXECUTE FUNCTION "enrollments_derive_state"();--> statement-breakpoint
-- Back-fill. Status is compared as text: on a fresh database an earlier
-- migration adds 'awaiting_approval' in the same transaction, and a new enum
-- value can't be used as a literal until it is committed. A cancelled enrollment counts as paid when a completed payment
-- is tied to it or to its cart.
ALTER TABLE "enrollments" DISABLE TRIGGER "enrollments_derive_state";--> statement-breakpoint
UPDATE "enrollments" e SET
  "stage" = (CASE e."status"::text
    WHEN 'pending' THEN 'applied' WHEN 'pending_payment' THEN 'applied' WHEN 'awaiting_approval' THEN 'applied'
    WHEN 'confirmed' THEN 'approved' WHEN 'active' THEN 'approved'
    WHEN 'in_progress' THEN 'in_progress' WHEN 'completed' THEN 'completed'
    ELSE 'cancelled' END)::"enrollment_stage",
  "payment_state" = (CASE e."status"::text
    WHEN 'pending' THEN 'unpaid' WHEN 'pending_payment' THEN 'unpaid'
    WHEN 'refunded' THEN 'refunded' WHEN 'expired' THEN 'expired'
    WHEN 'cancelled' THEN CASE WHEN EXISTS (
      SELECT 1 FROM "payments" p WHERE p."status" = 'COMPLETED'
        AND (p."enrollment_id" = e."id" OR (e."cart_id" IS NOT NULL AND p."cart_id" = e."cart_id"))
    ) THEN 'paid' ELSE 'unpaid' END
    ELSE 'paid' END)::"enrollment_payment_state";--> statement-breakpoint
ALTER TABLE "enrollments" ENABLE TRIGGER "enrollments_derive_state";
