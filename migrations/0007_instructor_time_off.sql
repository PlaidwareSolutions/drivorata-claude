CREATE TYPE "public"."availability_status" AS ENUM('ACTIVE', 'PENDING');--> statement-breakpoint
CREATE TABLE "instructor_time_off" (
	"id" serial PRIMARY KEY NOT NULL,
	"tenant_id" integer NOT NULL,
	"instructor_id" varchar NOT NULL,
	"start_at" timestamp NOT NULL,
	"end_at" timestamp NOT NULL,
	"reason" text,
	"status" "availability_status" DEFAULT 'ACTIVE' NOT NULL,
	"created_by_user_id" varchar,
	"created_at" timestamp DEFAULT now()
);
--> statement-breakpoint
ALTER TABLE "instructor_availability" ADD COLUMN "status" "availability_status" DEFAULT 'ACTIVE' NOT NULL;--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "instructor_changes_need_approval" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "instructor_time_off" ADD CONSTRAINT "instructor_time_off_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "instructor_time_off" ADD CONSTRAINT "instructor_time_off_instructor_id_users_id_fk" FOREIGN KEY ("instructor_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "time_off_instructor_start" ON "instructor_time_off" USING btree ("tenant_id","instructor_id","start_at");