CREATE TABLE "enrollment_add_ons" (
	"id" serial PRIMARY KEY NOT NULL,
	"tenant_id" integer NOT NULL,
	"enrollment_id" integer NOT NULL,
	"package_id" integer NOT NULL,
	"package_name" varchar NOT NULL,
	"components" jsonb NOT NULL,
	"credit_drive" integer DEFAULT 0 NOT NULL,
	"credit_classroom" integer DEFAULT 0 NOT NULL,
	"amount_cents" integer NOT NULL,
	"status" varchar(12) DEFAULT 'PENDING' NOT NULL,
	"payment_id" integer,
	"created_by" varchar NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"applied_at" timestamp
);
--> statement-breakpoint
ALTER TABLE "enrollment_add_ons" ADD CONSTRAINT "enrollment_add_ons_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "enrollment_add_ons" ADD CONSTRAINT "enrollment_add_ons_enrollment_id_enrollments_id_fk" FOREIGN KEY ("enrollment_id") REFERENCES "public"."enrollments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "enrollment_add_ons_enrollment" ON "enrollment_add_ons" USING btree ("tenant_id","enrollment_id");