CREATE TYPE "public"."student_charge_status" AS ENUM('OWED', 'PAID', 'WAIVED');--> statement-breakpoint
CREATE TYPE "public"."student_charge_type" AS ENUM('NO_SHOW', 'LATE_CANCEL', 'LATE_RESCHEDULE', 'MANUAL');--> statement-breakpoint
CREATE TABLE "student_charges" (
	"id" serial PRIMARY KEY NOT NULL,
	"tenant_id" integer NOT NULL,
	"enrollment_id" integer NOT NULL,
	"booking_id" integer,
	"type" "student_charge_type" NOT NULL,
	"amount_cents" integer NOT NULL,
	"status" "student_charge_status" DEFAULT 'OWED' NOT NULL,
	"description" varchar(300),
	"note" text,
	"payment_id" integer,
	"paid_at" timestamp,
	"waived_at" timestamp,
	"waived_by" varchar,
	"created_by" varchar,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "no_show_fee_cents" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "late_change_fee_cents" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "late_change_window_hours" integer;--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "no_show_forfeits_hours" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "fees_block_booking" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "student_charges" ADD CONSTRAINT "student_charges_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "student_charges" ADD CONSTRAINT "student_charges_enrollment_id_enrollments_id_fk" FOREIGN KEY ("enrollment_id") REFERENCES "public"."enrollments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "student_charges" ADD CONSTRAINT "student_charges_booking_id_bookings_id_fk" FOREIGN KEY ("booking_id") REFERENCES "public"."bookings"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "student_charges" ADD CONSTRAINT "student_charges_payment_id_payments_id_fk" FOREIGN KEY ("payment_id") REFERENCES "public"."payments"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "student_charges_enrollment" ON "student_charges" USING btree ("tenant_id","enrollment_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "student_charges_booking_type" ON "student_charges" USING btree ("booking_id","type");