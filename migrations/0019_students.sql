CREATE TABLE "students" (
	"id" serial PRIMARY KEY NOT NULL,
	"tenant_id" integer NOT NULL,
	"user_id" varchar,
	"first_name" varchar NOT NULL,
	"last_name" varchar NOT NULL,
	"email" varchar,
	"phone" varchar,
	"date_of_birth" varchar,
	"permit_issued_at" varchar(10),
	"created_at" timestamp DEFAULT now(),
	"updated_at" timestamp DEFAULT now()
);
--> statement-breakpoint
ALTER TABLE "enrollments" ADD COLUMN "student_id" integer;--> statement-breakpoint
ALTER TABLE "students" ADD CONSTRAINT "students_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "students" ADD CONSTRAINT "students_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "student_tenant_email_unique" ON "students" USING btree ("tenant_id","email");--> statement-breakpoint
CREATE INDEX "student_tenant_user" ON "students" USING btree ("tenant_id","user_id");--> statement-breakpoint
ALTER TABLE "enrollments" ADD CONSTRAINT "enrollments_student_id_students_id_fk" FOREIGN KEY ("student_id") REFERENCES "public"."students"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "enrollment_student" ON "enrollments" USING btree ("student_id");--> statement-breakpoint
-- MOD-1 back-fill: one student per (school, lower-cased email), named from the
-- newest enrollment, linked to the newest account among that email's enrollments.
INSERT INTO "students" ("tenant_id", "user_id", "first_name", "last_name", "email", "phone", "date_of_birth", "permit_issued_at", "created_at", "updated_at")
SELECT DISTINCT ON (e."tenant_id", lower(trim(e."email")))
  e."tenant_id",
  (SELECT e2."user_id" FROM "enrollments" e2
    WHERE e2."tenant_id" = e."tenant_id" AND lower(trim(e2."email")) = lower(trim(e."email")) AND e2."user_id" IS NOT NULL
    ORDER BY e2."created_at" DESC NULLS LAST LIMIT 1),
  e."first_name", e."last_name", lower(trim(e."email")), e."phone", e."date_of_birth", e."permit_issued_at",
  (SELECT min(e3."created_at") FROM "enrollments" e3
    WHERE e3."tenant_id" = e."tenant_id" AND lower(trim(e3."email")) = lower(trim(e."email"))),
  now()
FROM "enrollments" e
WHERE e."email" IS NOT NULL AND trim(e."email") <> ''
ORDER BY e."tenant_id", lower(trim(e."email")), e."created_at" DESC NULLS LAST;--> statement-breakpoint
UPDATE "students" s SET "permit_issued_at" = m."permit_issued_at"
FROM "tenant_members" m
WHERE m."tenant_id" = s."tenant_id" AND m."user_id" = s."user_id" AND m."role" = 'student' AND m."permit_issued_at" IS NOT NULL;--> statement-breakpoint
UPDATE "enrollments" e SET "student_id" = s."id"
FROM "students" s
WHERE s."tenant_id" = e."tenant_id" AND s."email" = lower(trim(e."email"));
