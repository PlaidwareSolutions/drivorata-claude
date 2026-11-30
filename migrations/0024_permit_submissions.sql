CREATE TABLE "permit_submissions" (
	"id" serial PRIMARY KEY NOT NULL,
	"tenant_id" integer NOT NULL,
	"enrollment_id" integer NOT NULL,
	"sent_by_email" varchar NOT NULL,
	"issued_at" varchar(10) NOT NULL,
	"file_key" varchar(200) NOT NULL,
	"content_type" varchar(40) NOT NULL,
	"status" varchar(12) DEFAULT 'PENDING' NOT NULL,
	"review_note" varchar(300),
	"reviewed_by" varchar,
	"reviewed_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "permit_submissions" ADD CONSTRAINT "permit_submissions_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "permit_submissions" ADD CONSTRAINT "permit_submissions_enrollment_id_enrollments_id_fk" FOREIGN KEY ("enrollment_id") REFERENCES "public"."enrollments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "permit_submissions_enrollment" ON "permit_submissions" USING btree ("tenant_id","enrollment_id","status");