CREATE TABLE "guardians" (
	"id" serial PRIMARY KEY NOT NULL,
	"tenant_id" integer NOT NULL,
	"user_id" varchar,
	"name" varchar NOT NULL,
	"email" varchar,
	"phone" varchar,
	"created_at" timestamp DEFAULT now(),
	"updated_at" timestamp DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE "student_guardians" (
	"student_id" integer NOT NULL,
	"guardian_id" integer NOT NULL,
	"relationship" varchar(40) DEFAULT 'parent' NOT NULL,
	"created_at" timestamp DEFAULT now()
);
--> statement-breakpoint
ALTER TABLE "guardians" ADD CONSTRAINT "guardians_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "guardians" ADD CONSTRAINT "guardians_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "student_guardians" ADD CONSTRAINT "student_guardians_student_id_students_id_fk" FOREIGN KEY ("student_id") REFERENCES "public"."students"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "student_guardians" ADD CONSTRAINT "student_guardians_guardian_id_guardians_id_fk" FOREIGN KEY ("guardian_id") REFERENCES "public"."guardians"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "guardian_tenant_email_unique" ON "guardians" USING btree ("tenant_id","email");--> statement-breakpoint
CREATE INDEX "guardian_tenant_user" ON "guardians" USING btree ("tenant_id","user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "student_guardian_pair_unique" ON "student_guardians" USING btree ("student_id","guardian_id");--> statement-breakpoint
CREATE INDEX "student_guardian_guardian" ON "student_guardians" USING btree ("guardian_id");--> statement-breakpoint
-- MOD-2 back-fill: one guardian per (school, lower-cased parent email), named
-- from the newest enrollment, linked to that email's account when it holds
-- the school's parent role.
INSERT INTO "guardians" ("tenant_id", "user_id", "name", "email", "phone", "created_at", "updated_at")
SELECT DISTINCT ON (e."tenant_id", lower(trim(e."parent_email")))
  e."tenant_id",
  (SELECT u."id" FROM "users" u
    JOIN "tenant_members" m ON m."user_id" = u."id" AND m."tenant_id" = e."tenant_id" AND m."role" = 'parent'
    WHERE lower(u."email") = lower(trim(e."parent_email")) LIMIT 1),
  COALESCE(NULLIF(trim(e."parent_name"), ''), lower(trim(e."parent_email"))),
  lower(trim(e."parent_email")),
  e."parent_phone",
  now(), now()
FROM "enrollments" e
WHERE e."parent_email" IS NOT NULL AND trim(e."parent_email") <> ''
ORDER BY e."tenant_id", lower(trim(e."parent_email")), e."created_at" DESC NULLS LAST;--> statement-breakpoint
INSERT INTO "student_guardians" ("student_id", "guardian_id", "relationship")
SELECT DISTINCT e."student_id", g."id", 'parent'
FROM "enrollments" e
JOIN "guardians" g ON g."tenant_id" = e."tenant_id" AND g."email" = lower(trim(e."parent_email"))
WHERE e."student_id" IS NOT NULL
ON CONFLICT DO NOTHING;
