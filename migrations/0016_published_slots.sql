CREATE TABLE "published_slots" (
	"id" serial PRIMARY KEY NOT NULL,
	"tenant_id" integer NOT NULL,
	"location_id" integer NOT NULL,
	"instructor_id" varchar NOT NULL,
	"component_type" varchar(20) NOT NULL,
	"start_at" timestamp NOT NULL,
	"end_at" timestamp NOT NULL,
	"status" varchar(12) DEFAULT 'OPEN' NOT NULL,
	"session_id" integer,
	"created_by" varchar NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "student_portal_tokens" (
	"id" serial PRIMARY KEY NOT NULL,
	"tenant_id" integer NOT NULL,
	"email" varchar NOT NULL,
	"code_hash" varchar(64) NOT NULL,
	"code_expires_at" timestamp NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"token_hash" varchar(64),
	"token_expires_at" timestamp,
	"revoked_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "student_book_ahead_days" integer DEFAULT 14 NOT NULL;--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "student_min_notice_hours" integer DEFAULT 24 NOT NULL;--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "student_max_future_bookings" integer DEFAULT 3 NOT NULL;--> statement-breakpoint
ALTER TABLE "published_slots" ADD CONSTRAINT "published_slots_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "student_portal_tokens" ADD CONSTRAINT "student_portal_tokens_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "published_slots_tenant_start" ON "published_slots" USING btree ("tenant_id","start_at");--> statement-breakpoint
CREATE INDEX "published_slots_session" ON "published_slots" USING btree ("session_id");--> statement-breakpoint
CREATE INDEX "student_portal_tokens_email" ON "student_portal_tokens" USING btree ("tenant_id","email");--> statement-breakpoint
CREATE UNIQUE INDEX "student_portal_tokens_token" ON "student_portal_tokens" USING btree ("token_hash");